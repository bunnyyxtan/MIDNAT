// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice The clearing-house surface the fund needs to enforce seniority:
///         junior bad debt is only ever repaired once every senior deferred
///         trader claim is settled.
interface IMidnatClaimSeniority {
    /// @return Settled trader payouts (E6) the vault still owes but had no cash
    ///         to fund. Senior to LP equity and to bad-debt repair.
    function totalUnpaidClaimE6() external view returns (uint256);
}

/// @title Midnat Insurance Fund
/// @notice Ring-fenced, NON-UPGRADEABLE reserve that holds the protocol's
///         canonical collateral token, covers vault shortfalls at winning
///         settlement, underwater close and liquidation BEFORE any bad debt or
///         deferred senior claim is booked, and OWNS the realized bad-debt
///         counter plus its two permissionless repair paths.
///
///         Trust model:
///           - Funding is permissionless: anyone can add reserve. Deposits are
///             credited at the ACTUAL received amount (balance diff), so a
///             fee-on-transfer token cannot desync the accounting.
///           - The clearing house and the vault are each wired once by the
///             owner. The clearing house is the ONLY address that can draw
///             (`cover` / `coverShortfall`).
///           - There is NO discretionary withdrawal path. After wiring, the
///             owner cannot pull funds out; reserve can leave only through a
///             `cover` into a live shortfall or a repair into the vault. This
///             is the ring fence.
///
///         Bad debt (E6) is loss the vault has already absorbed (its balance is
///         short by exactly that many tokens). It is a pure accounting counter
///         that is NOT re-subtracted from NAV (that would double-count a loss
///         already reflected in the balance) and can only be paid down by
///         moving NEW tokens INTO the vault - from this reserve
///         (`applyInsuranceToBadDebt`) or from a donor (`recapitalizeBadDebt`).
///         Both reduce the counter by the EXACT E6 tokens that actually reach
///         the vault, never more, and neither may run while a senior claim is
///         outstanding.
contract MidnatInsuranceFund is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------
    error ZeroAddress();
    error ZeroAmount();
    error AlreadyWired();
    error NotWired();
    error NotClearingHouse();
    error UnsupportedDecimals();
    error NoBadDebt();
    error BadParam();
    error DustAmount();
    error SeniorClaimsOutstanding();
    error NoVaultCash();

    // ------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------
    /// @notice Reserve added. `creditedTokens` is the ACTUAL amount received.
    event Funded(address indexed from, uint256 creditedTokens);
    /// @notice One-shot wiring of the clearing house.
    event ClearingHouseWired(address indexed clearingHouse);
    /// @notice One-shot wiring of the vault (bad-debt repair destination).
    event VaultWired(address indexed vault);
    /// @notice A shortfall was covered. `requestedTokens` is what the clearing
    ///         house asked for; `paidTokens` is what the fund could actually
    ///         pay (capped to balance).
    event Covered(address indexed receiver, uint256 requestedTokens, uint256 paidTokens);
    /// @notice Underwater shortfall remainder recorded as vault bad debt (E6).
    event BadDebtRecorded(uint256 amountE6);
    /// @notice Bad debt paid down from this reserve into the vault (E6).
    event BadDebtCoveredByInsurance(uint256 amountE6);
    /// @notice Bad debt paid down by a donor transfer into the vault (E6).
    event BadDebtRecapitalized(address indexed from, uint256 amountE6);

    // ------------------------------------------------------------------
    // Immutable / state
    // ------------------------------------------------------------------
    IERC20 public immutable collateralToken;
    /// @dev 10^(tokenDecimals - 6): token units per E6 unit.
    uint256 public immutable assetScaleE6;

    /// @notice The only address allowed to draw. Write-once (deploy-time
    ///         circularity: the clearing house takes the fund address in its
    ///         constructor).
    address public clearingHouse;
    /// @notice Destination for bad-debt repair. Write-once.
    address public vault;

    /// @notice Realized vault bad debt (E6): underwater shortfall that neither
    ///         the losing estate nor this reserve covered at settlement.
    uint256 public totalBadDebtE6;

    constructor(IERC20 collateralToken_) Ownable(msg.sender) {
        if (address(collateralToken_) == address(0)) revert ZeroAddress();
        uint8 dec = IERC20Metadata(address(collateralToken_)).decimals();
        if (dec < 6 || dec > 30) revert UnsupportedDecimals();
        collateralToken = collateralToken_;
        assetScaleE6 = 10 ** (dec - 6);
    }

    // ------------------------------------------------------------------
    // One-shot wiring
    // ------------------------------------------------------------------

    /// @notice One-shot wiring of the clearing house. After this, only the
    ///         clearing house can move reserve out, and only via cover paths.
    function wireClearingHouse(address clearingHouse_) external onlyOwner {
        if (clearingHouse != address(0)) revert AlreadyWired();
        if (clearingHouse_ == address(0)) revert ZeroAddress();
        clearingHouse = clearingHouse_;
        emit ClearingHouseWired(clearingHouse_);
    }

    /// @notice One-shot wiring of the vault (the sole bad-debt repair sink).
    function wireVault(address vault_) external onlyOwner {
        if (vault != address(0)) revert AlreadyWired();
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultWired(vault_);
    }

    // ------------------------------------------------------------------
    // Funding
    // ------------------------------------------------------------------

    /// @notice Permissionless: add reserve. Credited at the actual received
    ///         amount so non-standard tokens cannot desync accounting.
    function fund(uint256 amountTokens) external nonReentrant {
        if (amountTokens == 0) revert ZeroAmount();
        uint256 balBefore = collateralToken.balanceOf(address(this));
        collateralToken.safeTransferFrom(msg.sender, address(this), amountTokens);
        uint256 credited = collateralToken.balanceOf(address(this)) - balBefore;
        if (credited == 0) revert ZeroAmount();
        emit Funded(msg.sender, credited);
    }

    // ------------------------------------------------------------------
    // Clearing-house-only cover paths
    // ------------------------------------------------------------------

    /// @notice Draw up to `amountTokens` to `receiver`. Clearing house only.
    ///         Capped to the fund's actual balance; returns the actual paid.
    ///         Never reverts on insufficiency, so a settlement can always make
    ///         forward progress. Used for winning-settlement and deferred-claim
    ///         servicing where the receiver is the clearing house.
    function cover(address receiver, uint256 amountTokens)
        external
        nonReentrant
        returns (uint256 paidTokens)
    {
        if (msg.sender != clearingHouse) revert NotClearingHouse();
        if (receiver == address(0)) revert ZeroAddress();
        paidTokens = _pay(receiver, amountTokens);
        emit Covered(receiver, amountTokens, paidTokens);
    }

    /// @notice Draw up to `amountE6` (whole micro units) into the clearing
    ///         house to cover a payout shortfall - winning settlement or a
    ///         deferred senior claim. Clearing house only. Draws only whole
    ///         micro units so no sub-micro token dust is ever stranded, and
    ///         returns the exact E6 covered. Never reverts on insufficiency.
    function coverToClearingHouse(uint256 amountE6) external nonReentrant returns (uint256 coveredE6) {
        address ch = clearingHouse;
        if (msg.sender != ch) revert NotClearingHouse();
        uint256 micro = collateralToken.balanceOf(address(this)) / assetScaleE6;
        uint256 drawE6 = amountE6 < micro ? amountE6 : micro;
        if (drawE6 == 0) return 0;
        uint256 tokens = drawE6 * assetScaleE6;
        uint256 paid = _pay(ch, tokens);
        coveredE6 = paid / assetScaleE6;
        emit Covered(ch, tokens, paid);
    }

    /// @notice Cover an underwater shortfall of `shortfallE6` (whole micro
    ///         units) into the wired vault, and record the uncovered remainder
    ///         as vault bad debt. Clearing house only. Returns the E6 covered.
    function coverShortfall(uint256 shortfallE6) external nonReentrant returns (uint256 coveredE6) {
        if (msg.sender != clearingHouse) revert NotClearingHouse();
        address v = vault;
        if (v == address(0)) revert NotWired();
        uint256 paid = _pay(v, shortfallE6 * assetScaleE6);
        coveredE6 = paid / assetScaleE6;
        emit Covered(v, shortfallE6 * assetScaleE6, paid);
        uint256 badDebtE6 = shortfallE6 - coveredE6;
        if (badDebtE6 > 0) {
            totalBadDebtE6 += badDebtE6;
            emit BadDebtRecorded(badDebtE6);
        }
    }

    // ------------------------------------------------------------------
    // Bad-debt repair (permissionless, junior to senior claims)
    //
    // Bad debt can only be paid down by moving NEW tokens into the vault, and
    // the counter falls by the EXACT E6 tokens that actually reached it.
    // ------------------------------------------------------------------

    /// @notice Permissionless: draw this reserve into the vault to pay down
    ///         recorded bad debt, up to `maxE6` (0 = the whole debt). Refused
    ///         while any senior deferred claim is outstanding.
    /// @return appliedE6 the exact bad debt reduced (== tokens moved / scale).
    function applyInsuranceToBadDebt(uint256 maxE6) external nonReentrant returns (uint256 appliedE6) {
        _requireNoSeniorClaims();
        uint256 debt = totalBadDebtE6;
        if (debt == 0) revert NoBadDebt();
        uint256 wantE6 = maxE6 == 0 || maxE6 > debt ? debt : maxE6;
        // Draw whole micro units only into the vault; reduce debt by exactly
        // what arrived.
        uint256 paid = _pay(vault, wantE6 * assetScaleE6);
        appliedE6 = paid / assetScaleE6;
        if (appliedE6 == 0) revert NoVaultCash();
        totalBadDebtE6 = debt - appliedE6;
        emit BadDebtCoveredByInsurance(appliedE6);
    }

    /// @notice Permissionless: transfer collateral from the caller into the
    ///         vault to pay down recorded bad debt. Bad debt falls only by the
    ///         ACTUAL exact-E6 tokens received; a caller cannot over-repay.
    /// @param amountTokens tokens to contribute; a whole micro amount that must
    ///        not exceed the outstanding bad debt.
    function recapitalizeBadDebt(uint256 amountTokens) external nonReentrant returns (uint256 appliedE6) {
        if (amountTokens == 0) revert ZeroAmount();
        _requireNoSeniorClaims();
        uint256 debt = totalBadDebtE6;
        if (debt == 0) revert NoBadDebt();
        // Exact-E6 or refused: no sub-micro dust, no rounding of the debt.
        uint256 amountE6 = _toE6(amountTokens);
        if (amountE6 == 0) revert ZeroAmount();
        // Refuse excess: bad debt is a fixed number and must not be overpaid.
        if (amountE6 > debt) revert BadParam();
        address v = vault;
        if (v == address(0)) revert NotWired();
        uint256 balBefore = collateralToken.balanceOf(v);
        collateralToken.safeTransferFrom(msg.sender, v, amountTokens);
        uint256 receivedTokens = collateralToken.balanceOf(v) - balBefore;
        appliedE6 = receivedTokens / assetScaleE6;
        if (appliedE6 == 0) revert ZeroAmount();
        if (appliedE6 > debt) appliedE6 = debt; // defensive; cannot exceed
        totalBadDebtE6 = debt - appliedE6;
        emit BadDebtRecapitalized(msg.sender, appliedE6);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// @notice Current reserve in token units.
    function balance() external view returns (uint256) {
        return collateralToken.balanceOf(address(this));
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    /// @dev Pay min(amountTokens, balance) to `receiver`; never reverts on
    ///      insufficiency. Returns the actual amount paid.
    function _pay(address receiver, uint256 amountTokens) private returns (uint256 paidTokens) {
        uint256 bal = collateralToken.balanceOf(address(this));
        paidTokens = amountTokens < bal ? amountTokens : bal;
        if (paidTokens > 0) collateralToken.safeTransfer(receiver, paidTokens);
    }

    function _requireNoSeniorClaims() private view {
        address ch = clearingHouse;
        if (ch == address(0)) revert NotWired();
        if (IMidnatClaimSeniority(ch).totalUnpaidClaimE6() != 0) revert SeniorClaimsOutstanding();
    }

    function _toE6(uint256 amountTokens) private view returns (uint256) {
        if (assetScaleE6 == 1) return amountTokens;
        if (amountTokens % assetScaleE6 != 0) revert DustAmount();
        return amountTokens / assetScaleE6;
    }
}
