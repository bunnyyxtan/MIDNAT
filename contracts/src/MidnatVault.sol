// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IMidnatClearingHouseNav} from "./interfaces/IMidnat.sol";

/// @title Midnat LP Vault
/// @notice ERC-4626 vault holding the protocol's canonical collateral
///         (USD\u20AE0 on X Layer Testnet). LPs deposit collateral and receive
///         mLP shares. The vault is the counterparty of last resort for every
///         trader position held by the Midnat clearing house.
///
///         NAV law (MIDNAT-ECONOMIC-MODEL \u00a78):
///           totalAssets = vault token balance - netTraderPnlMinusFunding
///         where the liability term is the clearing house's aggregate of
///         open-position (pnl - fundingOwed). Trader profit is an LP
///         liability; trader loss is LP equity, realized into the vault
///         balance at position settlement.
///
///         Withdrawal safety: LP withdrawals are capped so remaining NAV
///         never drops below the capital required to back open interest,
///         and never exceed the tokens actually held (unrealized trader
///         losses are not payable until settled).
///
///         Share math uses OZ virtual-share offset 10^6: first-depositor
///         inflation attacks cost the attacker ~10^6 times the theft.
///         Immutable: no upgrade path, no governance hooks, no pause of
///         redemptions beyond the OI-backing rule above.
contract MidnatVault is ERC4626, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------
    error AlreadyWired();
    error NotWired();
    error NotClearingHouse();
    error VaultInsolvent();
    error InsufficientFreeLiquidity();
    error LaunchLocked();
    error ZeroAddress();
    error UnsupportedDecimals();

    // ------------------------------------------------------------------
    // Events (MIDNAT-ECONOMIC-MODEL \u00a79.1)
    // ------------------------------------------------------------------
    event VaultDeposited(address indexed sender, address indexed owner, uint256 assets, uint256 shares);
    event VaultWithdrawn(
        address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares
    );
    event ClearingHouseWired(address indexed clearingHouse);
    event PaidToClearingHouse(uint256 amountTokens);

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    /// @notice Clearing house address. Write-once (deploy-time circularity:
    ///         the clearing house needs the vault address in its constructor).
    IMidnatClearingHouseNav public clearingHouse;

    /// @dev 10^(assetDecimals - 6): converts internal E6 money to token units.
    uint256 public immutable assetScaleE6;

    constructor(IERC20 asset_)
        ERC4626(asset_)
        ERC20("Midnat LP", "mLP")
        Ownable(msg.sender)
    {
        uint8 dec = IERC20Metadata(address(asset_)).decimals();
        if (dec < 6 || dec > 30) revert UnsupportedDecimals();
        assetScaleE6 = 10 ** (dec - 6);
    }

    /// @notice One-shot wiring of the clearing house.
    function wireClearingHouse(address clearingHouse_) external onlyOwner {
        if (address(clearingHouse) != address(0)) revert AlreadyWired();
        if (clearingHouse_ == address(0)) revert ZeroAddress();
        clearingHouse = IMidnatClearingHouseNav(clearingHouse_);
        emit ClearingHouseWired(clearingHouse_);
    }

    // ------------------------------------------------------------------
    // NAV
    // ------------------------------------------------------------------

    /// @notice NAV in token units: held tokens minus net trader liability.
    ///         Clamped at zero; a vault with supply > 0 and NAV == 0 is
    ///         insolvent and refuses new deposits (see maxDeposit).
    /// @dev Reverts with the clearing house's StalePrice error if any symbol
    ///      with open interest lacks a fresh anchored price: LP flows are
    ///      refused rather than mispriced (model \u00a72.3). With no open
    ///      interest the liability term is zero and no oracle is consulted.
    function totalAssets() public view override returns (uint256) {
        uint256 bal = IERC20(asset()).balanceOf(address(this));
        if (address(clearingHouse) == address(0)) return bal;
        // Deferred payouts are a realized debt of the vault to traders and
        // rank ahead of LP equity: they leave NAV the moment they are booked,
        // not when they are collected.
        int256 claimTokens = int256(clearingHouse.totalUnpaidClaimE6() * assetScaleE6);
        int256 liabilityTokens = clearingHouse.netTraderPnlMinusFundingE6() * int256(assetScaleE6);
        int256 nav = int256(bal) - liabilityTokens - claimTokens;
        return nav > 0 ? uint256(nav) : 0;
    }

    /// @notice Tokens available for LP withdrawal right now: NAV beyond the
    ///         capital required to back open interest, and no more than the
    ///         unreserved tokens physically held. Cash owed to deferred trader
    ///         claims is reserved out of the cap, so an LP can never redeem
    ///         money a settled trader is already owed.
    function freeLiquidity() public view returns (uint256) {
        uint256 bal = IERC20(asset()).balanceOf(address(this));
        if (address(clearingHouse) == address(0)) return bal;
        uint256 claimTokens = clearingHouse.totalUnpaidClaimE6() * assetScaleE6;
        uint256 cash = bal > claimTokens ? bal - claimTokens : 0;
        uint256 requiredTokens = clearingHouse.requiredBackingE6() * assetScaleE6;
        uint256 nav = totalAssets();
        uint256 free = nav > requiredTokens ? nav - requiredTokens : 0;
        return free < cash ? free : cash;
    }

    function isInsolvent() public view returns (bool) {
        return totalSupply() > 0 && totalAssets() == 0;
    }

    // ------------------------------------------------------------------
    // ERC-4626 limit overrides
    // ------------------------------------------------------------------

    function maxDeposit(address) public view override returns (uint256) {
        return !_acceptingDeposits() || isInsolvent() ? 0 : type(uint256).max;
    }

    function maxMint(address) public view override returns (uint256) {
        return !_acceptingDeposits() || isInsolvent() ? 0 : type(uint256).max;
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return Math.min(super.maxWithdraw(owner), freeLiquidity());
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        uint256 base = super.maxRedeem(owner);
        uint256 free = freeLiquidity();
        // Only cap when the liquidity constraint actually binds. When free
        // liquidity covers all economic assets, the full share balance is
        // redeemable: flooring the share conversion here would otherwise
        // strand dust shares an LP could never exit (violates the full-
        // redemption law). The _withdraw guard still enforces the token-level
        // constraint on every path.
        if (free >= totalAssets()) return base;
        return Math.min(base, _convertToShares(free, Math.Rounding.Floor));
    }

    /// @dev Virtual share offset: shares carry 6 more decimals than assets.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    // ------------------------------------------------------------------
    // Deposit / withdraw hooks
    // ------------------------------------------------------------------

    function deposit(uint256 assets, address receiver) public override nonReentrant returns (uint256) {
        return super.deposit(assets, receiver);
    }

    function mint(uint256 shares, address receiver) public override nonReentrant returns (uint256) {
        return super.mint(shares, receiver);
    }

    function withdraw(uint256 assets, address receiver, address owner)
        public
        override
        nonReentrant
        returns (uint256)
    {
        return super.withdraw(assets, receiver, owner);
    }

    function redeem(uint256 shares, address receiver, address owner) public override nonReentrant returns (uint256) {
        return super.redeem(shares, receiver, owner);
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (!_acceptingDeposits()) revert LaunchLocked();
        if (isInsolvent()) revert VaultInsolvent();
        super._deposit(caller, receiver, assets, shares);
        emit VaultDeposited(caller, receiver, assets, shares);
    }

    function _acceptingDeposits() private view returns (bool) {
        return address(clearingHouse) != address(0) && clearingHouse.launchEnabled();
    }

    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
    {
        // Belt-and-braces: public withdraw/redeem already check the
        // overridden maxWithdraw/maxRedeem, but every internal path must
        // respect the OI-backing rule too.
        if (assets > freeLiquidity()) revert InsufficientFreeLiquidity();
        super._withdraw(caller, receiver, owner, assets, shares);
        emit VaultWithdrawn(caller, receiver, owner, assets, shares);
    }

    // ------------------------------------------------------------------
    // Settlement channel (clearing house only)
    // ------------------------------------------------------------------

    /// @notice Pays tokens to the clearing house when a position settles with
    ///         payout above its posted collateral (trader profit / funding
    ///         receivable). NAV is unchanged by construction: the paid tokens
    ///         and the extinguished trader liability move in lockstep.
    function settleToClearingHouse(uint256 amountTokens) external nonReentrant {
        if (address(clearingHouse) == address(0)) revert NotWired();
        if (msg.sender != address(clearingHouse)) revert NotClearingHouse();
        IERC20(asset()).safeTransfer(msg.sender, amountTokens);
        emit PaidToClearingHouse(amountTokens);
    }
}
