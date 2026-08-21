// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {
    IMidnatOracleAnchor,
    IMidnatVaultSettlement,
    IMidnatInsuranceCover,
    IMidnatReviewGate
} from "./interfaces/IMidnat.sol";
import {MidnatReviewGate} from "./MidnatReviewGate.sol";

/// @title Midnat Clearing House
/// @notice Custodies trader collateral, owns every open position, settles
///         PnL / funding / fees against the Midnat LP vault, and liquidates
///         under one canonical maintenance-margin law. Prices come solely
///         from the MidnatOracleAnchor; a stale or missing anchor refuses
///         opens AND liquidations (MIDNAT-ECONOMIC-MODEL \u00a72.3) - never a
///         fallback price.
///
/// Units (model \u00a73):
///   - money: E6 (micro collateral units; collateral token converted exactly
///     once at the custody boundary)
///   - prices: E8
///   - rates: bps / 1e4; funding rates in milli-bps per hour
///   - integer division truncates; where truncation would favour the trader
///     against the vault, rounding goes against the trader by one unit.
///
/// One PnL law (model \u00a74): a position fixes unitsE6 at open
///   (LONG: floor(size*1e8/exec), SHORT: ceil(size*1e8/exec))
/// and settles pnl = dir * (units*price/1e8 - size), with the price-term
/// floored for longs and ceiled for shorts. Per-symbol aggregates reproduce
/// the same quantity in O(symbols) for NAV, conservatively for the vault.
///
/// Funding (model \u00a75): one cumulative per-symbol index (milli-bps-seconds,
/// per-hour rate basis). Longs pay positive rates, shorts receive the same
/// per-notional rate; the vault is the counterparty of last resort for any
/// long/short imbalance, settled position-by-position at close/liquidation.
/// The rate is posted by the funding keeper (computed off-chain per the
/// model's carry+skew+divergence formula) and clamped on-chain to the
/// model's hard bound of \u00b10.0125%/h. Accrual is anchored per symbol and
/// advances permissionlessly via poke; keeper downtime never blocks closes.
///
/// Liquidation (model \u00a76): equity <= maintenanceMargin with
/// maintenanceMargin = ceil(size * maintenanceMarginBps / 1e4); settles at
/// the anchored mark (no spread); permissionless caller is paid the configured
/// fee with a one-cent E6 floor from posted collateral; the displayed
/// liquidation price (liquidationPriceE8) derives from the identical
/// condition, funding included.
contract MidnatClearingHouse is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------
    uint256 private constant BPS = 1e4;
    uint256 private constant PRICE_SCALE = 1e8;
    /// @dev owed = size * deltaCum / FUNDING_DIVISOR, deltaCum in
    ///      milli-bps-seconds on a per-hour rate basis: 3600 * 1e4 * 1e3.
    uint256 private constant FUNDING_DIVISOR = 36_000_000_000;
    /// @dev Model \u00a75.2 hard clamp: 0.0125%/h = 1.25 bps/h = 1250 milli-bps/h.
    int64 public constant MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR = 1250;
    /// @dev Anchored report timestamps may run ahead of chain time by at most
    ///      this many seconds (signer clock skew) before being refused.
    uint256 private constant MAX_FUTURE_SKEW = 60;
    /// @dev A permissionless liquidation that cannot repay its gas is not
    ///      permissionless in practice. Positive position equity pays up to a
    ///      one-cent floor or the larger percentage fee. An underwater estate
    ///      pays zero: keeper incentives must never create additional bad debt.
    uint256 public constant MIN_LIQUIDATOR_REWARD_E6 = 10_000;

    uint8 public constant MODE_NORMAL = 0;
    uint8 public constant MODE_CLOSE_ONLY = 1;
    uint8 public constant MODE_HALTED = 2;

    uint8 public constant STATUS_OPEN = 1;
    uint8 public constant STATUS_CLOSED = 2;
    uint8 public constant STATUS_LIQUIDATED = 3;

    uint8 public constant ORDER_RESTING = 1;
    uint8 public constant ORDER_FILLED = 2;
    uint8 public constant ORDER_CANCELLED = 3;
    uint8 public constant ORDER_EXPIRED = 4;

    // ------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------
    error ZeroAddress();
    error ZeroAmount();
    error DustAmount();
    error UnsupportedDecimals();
    error NotListed();
    error AlreadyListed();
    error BadSymbol();
    error BadParam();
    error NotAuthorized();
    error Expired();
    error OpenNotAllowed();
    error Halted();
    error NothingToClaim();
    error NoVaultCash();
    error ZeroPrice();
    error StalePrice();
    error BadConfidence();
    error BelowMinCollateral();
    error BelowMinSize();
    error LeverageTooLow();
    error LeverageTooHigh();
    /// @param kind 0 = global OI cap, 1 = market OI cap, 2 = side OI cap,
    ///        3 = stress-adjusted required backing exceeds NAV
    error CapacityExceeded(uint8 kind);
    error SlippageExceeded();
    error ZeroUnits();
    error InsufficientAvailable();
    error NotPositionOwner();
    error PositionNotOpen();
    error NotLiquidatable();
    error OrderNotResting();
    error NotOrderOwner();
    error OrderIsExpired();
    error OrderNotExpired();
    error BadExpiry();
    /// @dev The execution price has not reached the order's limit yet.
    error LimitNotReached();
    /// @dev The market's open fee rose above what the order reserved for it,
    ///      so filling would cost the owner more than they committed.
    error OpenFeeIncreased();
    error LaunchLocked();
    error LaunchAlreadyEnabled();
    error LaunchAuthorityMustOwn();
    error ReviewAuthorityNotIndependent();
    error ReviewNotApproved();
    error RiskKeeperCanOnlyRestrict();
    error InsuranceTokenMismatch();

    // ------------------------------------------------------------------
    // Events (MIDNAT-ECONOMIC-MODEL \u00a79.1)
    // ------------------------------------------------------------------
    event Deposited(address indexed trader, uint256 amountE6, uint256 amountTokens);
    event Withdrawn(address indexed trader, uint256 amountE6, uint256 amountTokens);
    event PositionOpened(
        uint256 indexed id,
        address indexed trader,
        bytes32 indexed symbolKey,
        string symbol,
        bool isLong,
        uint256 sizeE6,
        uint256 collateralE6,
        uint256 markPriceE8,
        uint256 execPriceE8,
        uint256 unitsE6,
        uint256 openFeeE6
    );
    event PositionClosed(
        uint256 indexed id,
        address indexed trader,
        bytes32 indexed symbolKey,
        uint256 markPriceE8,
        uint256 execPriceE8,
        int256 pnlE6,
        int256 fundingE6,
        uint256 closeFeeE6,
        uint256 payoutE6
    );
    event PositionLiquidated(
        uint256 indexed id,
        address indexed trader,
        bytes32 indexed symbolKey,
        address keeper,
        uint256 markPriceE8,
        int256 pnlE6,
        int256 fundingE6,
        uint256 liqFeeE6,
        uint256 payoutE6
    );
    /// @notice Positive fundingE6 = trader paid funding; negative = received.
    event FundingSettled(uint256 indexed id, bytes32 indexed symbolKey, int256 fundingE6);
    /// @notice Vault absorbed a loss beyond the position's collateral.
    event ShortfallAbsorbed(uint256 indexed id, uint256 amountE6);
    /// @notice Net settlement flow for one position: positive = clearing
    ///         house paid the vault, negative = vault paid the clearing house.
    event VaultSettlement(uint256 indexed id, int256 toVaultE6);
    /// @notice The vault had no cash to fund `unpaidE6` of this settlement.
    ///         The amount became a senior claim of the trader against the
    ///         vault, NOT a loss: PositionClosed/PositionLiquidated still
    ///         report the full economic payout, and the trader's free balance
    ///         rose by (payout - unpaid). Indexers must apply both events.
    event PayoutDeferred(uint256 indexed id, address indexed trader, uint256 unpaidE6);
    /// @notice A deferred claim was collected once the vault held cash again.
    event PayoutClaimed(address indexed trader, uint256 amountE6);
    /// @notice A resting limit order was created. `reservedE6` is the trader
    ///         balance locked for it: collateral plus the open fee quoted at
    ///         placement. `expiry` 0 means good-till-cancelled.
    event LimitOrderPlaced(
        uint256 indexed orderId,
        address indexed owner,
        bytes32 indexed symbolKey,
        string symbol,
        bool isLong,
        uint256 collateralE6,
        uint256 sizeE6,
        uint256 limitPriceE8,
        uint256 reservedE6,
        uint64 expiry
    );
    /// @notice The owner cancelled a resting order; `releasedE6` returned to
    ///         their free balance.
    event LimitOrderCancelled(uint256 indexed orderId, address indexed owner, uint256 releasedE6);
    /// @notice A resting order was executed into a position. `execPriceE8` is
    ///         the price the contract itself derived, never one supplied by
    ///         the caller, and is never worse than the order's limit.
    ///         `refundE6` is reservation returned unspent (open fee fell).
    event LimitOrderFilled(
        uint256 indexed orderId,
        address indexed owner,
        uint256 indexed positionId,
        address executor,
        uint256 execPriceE8,
        uint256 refundE6
    );
    /// @notice A resting order passed its expiry and was retired.
    event LimitOrderExpired(uint256 indexed orderId, address indexed owner, uint256 releasedE6);
    event FundingRateUpdated(bytes32 indexed symbolKey, int64 milliBpsPerHour, int256 cumFundingMilliBpsSec);
    event MarketListed(bytes32 indexed symbolKey, string symbol);
    event MarketParamsSet(bytes32 indexed symbolKey);
    event MarketModeSet(bytes32 indexed symbolKey, uint8 mode);
    event GlobalModeSet(uint8 mode);
    event GlobalRiskParamsSet(uint16 globalOiFactorBps, uint256 minCollateralE6, uint256 minSizeE6);
    event RiskKeeperSet(address indexed keeper);
    event FundingKeeperSet(address indexed keeper);
    /// @notice Irreversible activation bound to the independently reviewed
    ///         release digest. Activation leaves the protocol CLOSE_ONLY; the
    ///         timelocked owner must separately move it to NORMAL.
    event LaunchEnabled(bytes32 indexed reviewDigest, address indexed authority);

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------
    struct MarketParams {
        uint16 maxLeverageX;
        uint16 maintenanceMarginBps;
        uint16 openFeeBps;
        uint16 closeFeeBps;
        uint16 liqFeeBps;
        uint16 baseSpreadBps;
        uint16 impactScaleBps;
        uint16 impactMaxBps;
        uint16 marketOiFactorBps;
        uint16 sideOiFactorBps;
        uint16 maxConfidenceBps;
        uint32 maxPriceAgeSec;
        /// @dev Adverse price-move stress applied to the market's larger OI
        ///      side when sizing required backing (model \u00a78.5 stress).
        ///      Range 100..50000 bps (1%..500%).
        uint16 stressMoveBps;
        /// @dev Funding-drain stress applied to the market's TWO-sided OI when
        ///      sizing required backing. Max 10000 bps (100%).
        uint16 stressFundingBps;
    }

    struct Market {
        bool listed;
        uint8 mode;
        MarketParams params;
        string symbol;
    }

    struct SymbolAgg {
        uint256 longOiE6;
        uint256 shortOiE6;
        uint256 longUnitsE6;
        uint256 shortUnitsE6;
        /// @dev Sum over open positions of dir * size * entryFundingIndex.
        int256 sumDirSizeEntryFundE6;
        int64 fundingRateMilliBpsPerHour;
        uint64 lastFundingAccrualAt;
        int256 cumFundingMilliBpsSec;
    }

    struct Position {
        address owner;
        uint8 status;
        bool isLong;
        uint64 openedAt;
        bytes32 symbolKey;
        uint256 sizeE6;
        uint256 collateralE6;
        uint256 entryPriceE8;
        uint256 unitsE6;
        int256 entryFundingMilliBpsSec;
    }

    /// @notice A resting limit order. It holds only what protocol semantics
    ///         need to reconstruct the eventual open: nothing here duplicates
    ///         state the position itself will carry.
    struct LimitOrder {
        address owner;
        uint8 status;
        bool isLong;
        uint64 createdAt;
        /// @dev 0 = good-till-cancelled. Otherwise the last second at which
        ///      the order may still fill.
        uint64 expiry;
        bytes32 symbolKey;
        uint256 collateralE6;
        uint256 sizeE6;
        uint256 limitPriceE8;
        /// @dev Balance locked at placement: collateral + open fee quoted then.
        uint256 reservedE6;
    }

    /// @dev One open request, shared by the market path and the limit path so
    ///      both obey a single set of listing, risk, capacity, pricing and
    ///      accounting laws. A second copy of this logic for limit fills would
    ///      be a second economic model.
    struct OpenRequest {
        address trader;
        bytes32 symbolKey;
        bool isLong;
        uint256 collateralE6;
        uint256 sizeE6;
        /// @dev Worst acceptable execution price: slippage bound on the market
        ///      path, the limit price on the limit path.
        uint256 priceBoundE8;
        /// @dev True when funding comes from an existing reservation.
        bool fromReservation;
        /// @dev Reservation to consume when `fromReservation`.
        uint256 reservedE6;
    }

    // ------------------------------------------------------------------
    // Immutable wiring
    // ------------------------------------------------------------------
    IERC20 public immutable collateralToken;
    IMidnatOracleAnchor public immutable anchor;
    IMidnatVaultSettlement public immutable vault;
    /// @notice Ring-fenced insurance reserve, drawn to cover vault shortfalls
    ///         before any deferred senior claim or bad debt is booked.
    IMidnatInsuranceCover public immutable insuranceFund;
    /// @notice Separate independent authority that must approve the exact
    ///         release digest before launch governance can activate it.
    IMidnatReviewGate public immutable reviewGate;
    /// @notice Separate from the setup owner: only this address can perform the
    ///         one-way launch activation. A mainnet deployment points this at
    ///         protected governance, never the deployer key.
    address public immutable launchAuthority;
    /// @dev 10^(tokenDecimals - 6): token units per E6 unit.
    uint256 public immutable assetScaleE6;

    // ------------------------------------------------------------------
    // Storage
    // ------------------------------------------------------------------
    uint8 public globalMode;
    bool public launchEnabled;
    bytes32 public launchReviewDigest;
    uint16 public globalOiFactorBps;
    uint256 public minCollateralE6;
    uint256 public minSizeE6;
    address public riskKeeper;
    address public fundingKeeper;

    uint256 public nextPositionId = 1;
    uint256 public nextOrderId = 1;
    uint256 public totalOiE6;
    uint256 public totalTraderAvailableE6;
    uint256 public totalPositionCollateralE6;

    /// @notice Collateral locked behind resting limit orders. It is custodied
    ///         exactly like free balance (the tokens never move at placement)
    ///         but it is not spendable: it cannot be withdrawn, cannot open a
    ///         position directly, and cannot back a second order.
    mapping(address => uint256) public reservedE6;
    uint256 public totalTraderReservedE6;

    /// @notice Settled payout a trader is owed but the vault had no cash to
    ///         fund (model \u00a713.9). A realized debt of the vault, senior to
    ///         LP equity and to any later settlement, collectable with
    ///         claimDeferredPayout() once cash returns to the vault.
    mapping(address => uint256) public unpaidClaimE6;
    uint256 public totalUnpaidClaimE6;

    /// @notice One deferred payout, in creation order. Ordering is the whole
    ///         point: aggregate reservation alone would let a later claimant
    ///         race an earlier one for the same micro units.
    /// @dev The amount is a full uint256 rather than a packed uint96. Packing
    ///      would save a slot on an exceptional path but would need a bound
    ///      check, and a bound check that reverts inside settlement would
    ///      freeze the very position this whole mechanism exists to release.
    ///      No storage optimisation is worth reintroducing that failure mode.
    struct DeferredClaim {
        address trader;
        uint256 amountE6;
    }

    DeferredClaim[] internal _claimQueue;

    /// @notice Index of the oldest unpaid entry; everything before it is settled.
    uint256 public claimQueueHead;

    /// @notice Gas bound on how many queue entries one call may service.
    uint256 private constant MAX_CLAIM_ENTRIES_PER_CALL = 32;

    bytes32[] private _symbolKeys;
    mapping(bytes32 => Market) private _markets;
    mapping(bytes32 => SymbolAgg) private _aggs;
    mapping(uint256 => Position) private _positions;
    mapping(uint256 => LimitOrder) private _orders;
    mapping(address => uint256) public availableE6;
    mapping(address => uint256[]) private _ownerPositionIds;
    mapping(address => uint256[]) private _ownerOrderIds;

    constructor(
        IERC20 collateralToken_,
        IMidnatOracleAnchor anchor_,
        IMidnatVaultSettlement vault_,
        IMidnatInsuranceCover insuranceFund_,
        address reviewAuthority_,
        address riskKeeper_,
        address fundingKeeper_,
        uint16 globalOiFactorBps_,
        uint256 minCollateralE6_,
        uint256 minSizeE6_,
        address launchAuthority_
    ) Ownable(msg.sender) {
        if (
            address(collateralToken_) == address(0) || address(anchor_) == address(0)
                || address(vault_) == address(0) || address(insuranceFund_) == address(0)
                || reviewAuthority_ == address(0)
                || riskKeeper_ == address(0) || fundingKeeper_ == address(0)
                || launchAuthority_ == address(0)
        ) revert ZeroAddress();
        if (
            reviewAuthority_ == msg.sender || reviewAuthority_ == launchAuthority_
                || reviewAuthority_ == riskKeeper_ || reviewAuthority_ == fundingKeeper_
        ) revert ReviewAuthorityNotIndependent();
        if (insuranceFund_.collateralToken() != address(collateralToken_)) {
            revert InsuranceTokenMismatch();
        }
        uint8 dec = IERC20Metadata(address(collateralToken_)).decimals();
        if (dec < 6 || dec > 30) revert UnsupportedDecimals();
        if (globalOiFactorBps_ < 100 || globalOiFactorBps_ > BPS) revert BadParam();
        if (minCollateralE6_ < 100_000) revert BadParam(); // >= 0.1 units: dust-position floor
        if (minSizeE6_ < minCollateralE6_) revert BadParam();
        collateralToken = collateralToken_;
        anchor = anchor_;
        vault = vault_;
        insuranceFund = insuranceFund_;
        reviewGate = IMidnatReviewGate(address(new MidnatReviewGate(reviewAuthority_)));
        assetScaleE6 = 10 ** (dec - 6);
        riskKeeper = riskKeeper_;
        fundingKeeper = fundingKeeper_;
        globalOiFactorBps = globalOiFactorBps_;
        minCollateralE6 = minCollateralE6_;
        minSizeE6 = minSizeE6_;
        launchAuthority = launchAuthority_;
        globalMode = MODE_CLOSE_ONLY;
    }

    // ==================================================================
    // Trader custody (model \u00a72.1: real ERC-20 custody, no ledger money)
    // ==================================================================

    /// @notice Deposit collateral tokens; credited at actual received amount,
    ///         converted exactly once to E6. Non-E6-representable dust is
    ///         refused for tokens with more than 6 decimals.
    function deposit(uint256 amountTokens) external nonReentrant {
        if (amountTokens == 0) revert ZeroAmount();
        if (!launchEnabled) revert LaunchLocked();
        if (globalMode == MODE_HALTED) revert Halted();
        uint256 balBefore = collateralToken.balanceOf(address(this));
        collateralToken.safeTransferFrom(msg.sender, address(this), amountTokens);
        uint256 received = collateralToken.balanceOf(address(this)) - balBefore;
        uint256 amountE6 = _toE6(received);
        if (amountE6 == 0) revert ZeroAmount();
        availableE6[msg.sender] += amountE6;
        totalTraderAvailableE6 += amountE6;
        emit Deposited(msg.sender, amountE6, received);
    }

    /// @notice Withdraw free (non-position) balance. Emergency controls must
    ///         never trap collateral that is not backing risk.
    function withdraw(uint256 amountE6) external nonReentrant {
        if (amountE6 == 0) revert ZeroAmount();
        uint256 avail = availableE6[msg.sender];
        if (avail < amountE6) revert InsufficientAvailable();
        availableE6[msg.sender] = avail - amountE6;
        totalTraderAvailableE6 -= amountE6;
        uint256 amountTokens = _toTokens(amountE6);
        collateralToken.safeTransfer(msg.sender, amountTokens);
        emit Withdrawn(msg.sender, amountE6, amountTokens);
    }

    /// @notice Collect a payout the vault had no cash for when the position
    ///         settled (model \u00a713.9). Services the claim queue in creation
    ///         order from whatever cash the vault holds now.
    /// @dev The caller does NOT get priority: older claims are paid first, so
    ///      calling this may credit other traders and leave the caller with
    ///      nothing this round (return value 0, not a revert - reverting would
    ///      undo payments legitimately owed to the seniors). It only reverts
    ///      when the caller is owed nothing at all, or when the queue could
    ///      pay nobody.
    /// @return paidE6 amount moved into the CALLER's free balance.
    function claimDeferredPayout() external nonReentrant returns (uint256 paidE6) {
        if (unpaidClaimE6[msg.sender] == 0) revert NothingToClaim();
        uint256 paidTotalE6;
        (paidTotalE6, paidE6) = _processClaims(MAX_CLAIM_ENTRIES_PER_CALL, msg.sender);
        if (paidTotalE6 == 0) revert NoVaultCash();
    }

    /// @notice Permissionless: pay down the oldest deferred claims from vault
    ///         cash. A keeper (or anyone) can clear the queue so an inactive
    ///         senior creditor never blocks the traders behind them.
    /// @param maxEntries queue entries to service; 0 or oversized means the
    ///        MAX_CLAIM_ENTRIES_PER_CALL gas bound.
    function processDeferredClaims(uint256 maxEntries) external nonReentrant returns (uint256 paidTotalE6) {
        if (claimQueueHead >= _claimQueue.length) revert NothingToClaim();
        (paidTotalE6,) = _processClaims(maxEntries, address(0));
        if (paidTotalE6 == 0) revert NoVaultCash();
    }

    /// @notice Total entries ever deferred (paid entries stay for auditability).
    function claimQueueLength() external view returns (uint256) {
        return _claimQueue.length;
    }

    /// @notice One queue entry; entries at or after `claimQueueHead` are unpaid
    ///         (paid entries stay for auditability).
    function claimQueueAt(uint256 i) external view returns (DeferredClaim memory) {
        return _claimQueue[i];
    }

    /// @dev Pays the oldest claims first from vault cash, then from insurance.
    ///      Ledgers are written before either external call and free balances
    ///      are credited only after the tokens arrive, so a reentrant token can
    ///      neither double-pay a claim nor book unbacked balance. Insurance is
    ///      never applied to junior bad debt while a senior claim remains.
    /// @param forWhom address whose share of the payment is reported back
    ///        (address(0) when the caller only cares about the total).
    function _processClaims(uint256 maxEntries, address forWhom)
        private
        returns (uint256 paidTotalE6, uint256 paidForWhomE6)
    {
        if (maxEntries == 0 || maxEntries > MAX_CLAIM_ENTRIES_PER_CALL) maxEntries = MAX_CLAIM_ENTRIES_PER_CALL;

        uint256 payCapacityE6 =
            collateralToken.balanceOf(address(vault)) / assetScaleE6 + insuranceFund.balance() / assetScaleE6;
        if (payCapacityE6 == 0) return (0, 0);

        address[] memory paidWho = new address[](maxEntries);
        uint256[] memory paidAmt = new uint256[](maxEntries);
        uint256 filled;

        uint256 i = claimQueueHead;
        while (i < _claimQueue.length && filled < maxEntries && payCapacityE6 > 0) {
            DeferredClaim storage c = _claimQueue[i];
            uint256 owed = c.amountE6;
            uint256 pay = owed < payCapacityE6 ? owed : payCapacityE6;

            c.amountE6 = owed - pay;
            unpaidClaimE6[c.trader] -= pay;
            payCapacityE6 -= pay;
            paidTotalE6 += pay;
            if (c.trader == forWhom) paidForWhomE6 += pay;

            paidWho[filled] = c.trader;
            paidAmt[filled] = pay;
            filled++;

            if (owed == pay) i++; // fully settled: the queue moves on
        }
        claimQueueHead = i;
        if (paidTotalE6 == 0) return (0, 0);

        _settleClaimBatch(paidTotalE6, paidWho, paidAmt, filled);
    }

    /// @dev Fund and credit one settled batch. Pulls `paidTotalE6` (whole
    ///      micro) into the clearing house - vault cash first, insurance for
    ///      the rest - then credits each trader. The capacity snapshot capped
    ///      the pull to whole-micro balances, so a short insurance payment
    ///      means the fund/token broke its cover contract; revert to restore
    ///      every claim ledger write.
    function _settleClaimBatch(
        uint256 paidTotalE6,
        address[] memory paidWho,
        uint256[] memory paidAmt,
        uint256 filled
    ) private {
        totalUnpaidClaimE6 -= paidTotalE6;
        uint256 vaultCashE6 = collateralToken.balanceOf(address(vault)) / assetScaleE6;
        uint256 vaultPaidE6 = paidTotalE6 < vaultCashE6 ? paidTotalE6 : vaultCashE6;
        if (vaultPaidE6 > 0) vault.settleToClearingHouse(_toTokens(vaultPaidE6));
        uint256 insuranceNeedE6 = paidTotalE6 - vaultPaidE6;
        if (insuranceNeedE6 > 0 && insuranceFund.coverToClearingHouse(insuranceNeedE6) != insuranceNeedE6) {
            revert InsuranceTokenMismatch();
        }
        for (uint256 j = 0; j < filled; j++) {
            availableE6[paidWho[j]] += paidAmt[j];
            emit PayoutClaimed(paidWho[j], paidAmt[j]);
        }
        totalTraderAvailableE6 += paidTotalE6;
    }

    // ==================================================================
    // Positions
    // ==================================================================

    /// @notice Open a position against the anchored mark.
    /// @param priceBoundE8 worst acceptable execution price (upper bound for
    ///        longs, lower bound for shorts) - the trader's slippage defense.
    /// @param deadline unix seconds after which the request is void.
    function openPosition(
        bytes32 symbolKey,
        bool isLong,
        uint256 collateralE6,
        uint256 sizeE6,
        uint256 priceBoundE8,
        uint256 deadline
    ) external nonReentrant returns (uint256 id) {
        if (block.timestamp > deadline) revert Expired();
        (id,,) = _open(
            OpenRequest({
                trader: msg.sender,
                symbolKey: symbolKey,
                isLong: isLong,
                collateralE6: collateralE6,
                sizeE6: sizeE6,
                priceBoundE8: priceBoundE8,
                fromReservation: false,
                reservedE6: 0
            })
        );
    }

    /// @dev The one open law. Both the market path and the limit-fill path
    ///      come through here, so listing, mode, size, leverage, capacity,
    ///      pricing, unit fixing, fee and aggregate accounting are identical
    ///      by construction rather than by review.
    /// @return id new position id.
    /// @return execE8 the execution price the contract derived.
    /// @return refundE6 reservation returned unspent (limit path only).
    function _open(OpenRequest memory r) private returns (uint256 id, uint256 execE8, uint256 refundE6) {
        if (!launchEnabled) revert LaunchLocked();
        Market storage m = _markets[r.symbolKey];
        if (!m.listed) revert NotListed();
        // A halt is reported as a halt everywhere (deposit/withdraw/open/
        // close/liquidate all revert Halted), so the refusal reason is
        // unambiguous off-chain; CLOSE_ONLY refuses opens only.
        if (globalMode == MODE_HALTED || m.mode == MODE_HALTED) revert Halted();
        if (globalMode != MODE_NORMAL || m.mode != MODE_NORMAL) revert OpenNotAllowed();
        if (r.collateralE6 < minCollateralE6) revert BelowMinCollateral();
        if (r.sizeE6 < minSizeE6) revert BelowMinSize();
        if (r.sizeE6 < r.collateralE6) revert LeverageTooLow();
        if (r.sizeE6 > r.collateralE6 * m.params.maxLeverageX) revert LeverageTooHigh();

        _accrueFunding(r.symbolKey);
        SymbolAgg storage a = _aggs[r.symbolKey];

        // Capacity is derived from live vault NAV (model \u00a78.3): zero NAV
        // means zero capacity, and every cap is checked pre-mutation.
        (bool ok, uint8 kind, uint256 marketCapE6) = _capacityKind(r.symbolKey, m, a, r.isLong, r.sizeE6);
        if (!ok) revert CapacityExceeded(kind);

        uint256 markE8;
        (markE8, execE8) = _execPrice(m, r.isLong, true, r.sizeE6, marketCapE6);
        if (r.isLong ? execE8 > r.priceBoundE8 : execE8 < r.priceBoundE8) {
            // Same arithmetic, two different promises: a market order was
            // quoted a price and refuses a worse one; a resting order simply
            // has not been reached yet and must stay alive.
            if (r.fromReservation) revert LimitNotReached();
            revert SlippageExceeded();
        }

        uint256 unitsE6 = _unitsFor(r.isLong, r.sizeE6, execE8);
        uint256 openFeeE6 = Math.ceilDiv(r.sizeE6 * m.params.openFeeBps, BPS);

        refundE6 = _fundOpen(r, r.collateralE6 + openFeeE6);

        id = nextPositionId++;
        _positions[id] = Position({
            owner: r.trader,
            status: STATUS_OPEN,
            isLong: r.isLong,
            openedAt: uint64(block.timestamp),
            symbolKey: r.symbolKey,
            sizeE6: r.sizeE6,
            collateralE6: r.collateralE6,
            entryPriceE8: execE8,
            unitsE6: unitsE6,
            entryFundingMilliBpsSec: a.cumFundingMilliBpsSec
        });
        _ownerPositionIds[r.trader].push(id);

        if (r.isLong) {
            a.longOiE6 += r.sizeE6;
            a.longUnitsE6 += unitsE6;
        } else {
            a.shortOiE6 += r.sizeE6;
            a.shortUnitsE6 += unitsE6;
        }
        a.sumDirSizeEntryFundE6 += _dir(r.isLong) * int256(r.sizeE6) * a.cumFundingMilliBpsSec;
        totalOiE6 += r.sizeE6;
        totalPositionCollateralE6 += r.collateralE6;

        // Fee settles to the vault immediately (fee destination law: all
        // protocol fees are LP revenue).
        if (openFeeE6 > 0) collateralToken.safeTransfer(address(vault), _toTokens(openFeeE6));

        emit PositionOpened(
            id, r.trader, r.symbolKey, m.symbol, r.isLong, r.sizeE6, r.collateralE6, markE8, execE8, unitsE6, openFeeE6
        );
    }

    /// @dev Move `debitE6` out of the trader's spendable money into the
    ///      position. A market open spends free balance; a limit fill spends
    ///      the reservation taken at placement and returns any unspent part.
    function _fundOpen(OpenRequest memory r, uint256 debitE6) private returns (uint256 refundE6) {
        if (!r.fromReservation) {
            uint256 avail = availableE6[r.trader];
            if (avail < debitE6) revert InsufficientAvailable();
            availableE6[r.trader] = avail - debitE6;
            totalTraderAvailableE6 -= debitE6;
            return 0;
        }
        // The reservation was sized with the open fee quoted at placement.
        // A fee cut refunds; a fee rise is refused, because filling would
        // charge the owner more than the order they signed committed to.
        if (debitE6 > r.reservedE6) revert OpenFeeIncreased();
        reservedE6[r.trader] -= r.reservedE6;
        totalTraderReservedE6 -= r.reservedE6;
        refundE6 = r.reservedE6 - debitE6;
        if (refundE6 > 0) {
            availableE6[r.trader] += refundE6;
            totalTraderAvailableE6 += refundE6;
        }
    }

    /// @notice Close an open position at the anchored mark with close-side
    ///         spread and impact. Allowed in CLOSE_ONLY; blocked when halted.
    function closePosition(uint256 id, uint256 priceBoundE8, uint256 deadline) external nonReentrant {
        if (block.timestamp > deadline) revert Expired();
        Position storage p = _positions[id];
        if (p.status != STATUS_OPEN) revert PositionNotOpen();
        if (p.owner != msg.sender) revert NotPositionOwner();
        Market storage m = _markets[p.symbolKey];
        if (globalMode == MODE_HALTED || m.mode == MODE_HALTED) revert Halted();

        _accrueFunding(p.symbolKey);
        SymbolAgg storage a = _aggs[p.symbolKey];

        // Close impact denominates against current market OI (own size
        // included) rather than NAV: closing must never depend on other
        // symbols' oracle freshness, and the ratio is bounded at 1.
        (uint256 markE8, uint256 execE8) = _execPrice(m, p.isLong, false, p.sizeE6, a.longOiE6 + a.shortOiE6);
        if (p.isLong ? execE8 < priceBoundE8 : execE8 > priceBoundE8) revert SlippageExceeded();

        int256 pnlE6 = _pnlOf(p.isLong, p.unitsE6, p.sizeE6, execE8);
        int256 fundingE6 = _fundingOwed(p.isLong, p.sizeE6, a.cumFundingMilliBpsSec - p.entryFundingMilliBpsSec);
        uint256 closeFeeE6 = Math.ceilDiv(p.sizeE6 * m.params.closeFeeBps, BPS);

        int256 equity = int256(p.collateralE6) + pnlE6 - fundingE6 - int256(closeFeeE6);
        uint256 payoutE6 = equity > 0 ? uint256(equity) : 0;
        uint256 shortfallE6 = equity < 0 ? uint256(-equity) : 0;

        p.status = STATUS_CLOSED;
        _removeFromAggregates(p, a);
        totalPositionCollateralE6 -= p.collateralE6;

        // Settle before crediting: a balance may only be booked once the
        // tokens backing it have actually arrived. Anything the vault had no
        // cash for becomes a senior claim, not a loss (model \u00a713.9).
        uint256 creditE6 =
            payoutE6 - _settleWithVault(id, p.owner, int256(p.collateralE6) - int256(payoutE6), shortfallE6);
        availableE6[p.owner] += creditE6;
        totalTraderAvailableE6 += creditE6;

        emit FundingSettled(id, p.symbolKey, fundingE6);
        if (shortfallE6 > 0) emit ShortfallAbsorbed(id, shortfallE6);
        emit PositionClosed(id, p.owner, p.symbolKey, markE8, execE8, pnlE6, fundingE6, closeFeeE6, payoutE6);
    }

    /// @notice Permissionless liquidation under the one canonical law:
    ///         equity <= maintenanceMargin at the anchored mark, funding
    ///         included. Settles at the mark with no spread and pays the caller
    ///         the configured fee, floored at MIN_LIQUIDATOR_REWARD_E6 and
    ///         capped by positive equity. Refuses to act on a stale anchor
    ///         (model \u00a72.3) - correctness over liveness.
    function liquidate(uint256 id) external nonReentrant {
        Position storage p = _positions[id];
        if (p.status != STATUS_OPEN) revert PositionNotOpen();
        Market storage m = _markets[p.symbolKey];
        if (globalMode == MODE_HALTED || m.mode == MODE_HALTED) revert Halted();

        _accrueFunding(p.symbolKey);
        SymbolAgg storage a = _aggs[p.symbolKey];

        uint256 markE8 = _freshMark(m);
        int256 pnlE6 = _pnlOf(p.isLong, p.unitsE6, p.sizeE6, markE8);
        int256 fundingE6 = _fundingOwed(p.isLong, p.sizeE6, a.cumFundingMilliBpsSec - p.entryFundingMilliBpsSec);
        int256 equity = int256(p.collateralE6) + pnlE6 - fundingE6;
        uint256 mmE6 = Math.ceilDiv(p.sizeE6 * m.params.maintenanceMarginBps, BPS);
        if (equity > int256(mmE6)) revert NotLiquidatable();

        uint256 percentageFeeE6 = Math.ceilDiv(p.sizeE6 * m.params.liqFeeBps, BPS);
        uint256 availableEquityE6 = equity > 0 ? uint256(equity) : 0;
        uint256 liqFeeE6 = Math.min(availableEquityE6, Math.max(percentageFeeE6, MIN_LIQUIDATOR_REWARD_E6));
        int256 residual = equity - int256(liqFeeE6);
        uint256 payoutE6 = residual > 0 ? uint256(residual) : 0;
        uint256 shortfallE6 = equity < 0 ? uint256(-equity) : 0;

        p.status = STATUS_LIQUIDATED;
        _removeFromAggregates(p, a);
        totalPositionCollateralE6 -= p.collateralE6;

        // Pay the liveness provider from posted collateral before settlement.
        // The reward never becomes a deferred claim: a promise that might not
        // pay cannot motivate an unrelated caller to spend gas now.
        collateralToken.safeTransfer(msg.sender, _toTokens(liqFeeE6));

        // Same law as the close path: credit only what the vault could fund.
        uint256 creditE6 = payoutE6
            - _settleWithVault(
                id,
                p.owner,
                int256(p.collateralE6) - int256(payoutE6) - int256(liqFeeE6),
                shortfallE6
            );
        availableE6[p.owner] += creditE6;
        totalTraderAvailableE6 += creditE6;

        emit FundingSettled(id, p.symbolKey, fundingE6);
        if (shortfallE6 > 0) emit ShortfallAbsorbed(id, shortfallE6);
        emit PositionLiquidated(id, p.owner, p.symbolKey, msg.sender, markE8, pnlE6, fundingE6, liqFeeE6, payoutE6);
    }

    // ==================================================================
    // Resting limit orders
    //
    // MODEL. Midnat has no order book and these orders do not match against
    // another trader. A resting order is a standing instruction to open a
    // position against Midnat's canonical anchored reference, executable only
    // once the execution price the contract itself derives (anchored mark
    // plus spread and size impact, the same function the market path uses)
    // reaches the owner's limit. The counterparty is the LP vault, exactly as
    // it is for a market open.
    //
    // GUARANTEE. Execution can never be worse than the limit: the identical
    // comparison that refuses a market order for slippage is what gates a
    // fill, evaluated inside the contract at fill time on a fresh anchor.
    //
    // KEEPER. Execution is permissionless. A caller supplies liveness and
    // nothing else: no price, no discretion, no custody, and no ability to
    // alter any field of the order. It names an order id; the contract
    // decides everything else.
    // ==================================================================

    /// @notice Place a good-till-cancelled resting limit order.
    /// @param limitPriceE8 worst acceptable execution price: the fill needs
    ///        exec <= limit for a long, exec >= limit for a short.
    /// @param expiry unix seconds after which the order may no longer fill;
    ///        0 for good-till-cancelled.
    /// @dev Reserves collateral plus the open fee quoted now. Reserved money
    ///      leaves the withdrawable balance immediately, so the same unit can
    ///      never back two orders or an order and a withdrawal.
    function placeLimitOrder(
        bytes32 symbolKey,
        bool isLong,
        uint256 collateralE6,
        uint256 sizeE6,
        uint256 limitPriceE8,
        uint64 expiry
    ) external nonReentrant returns (uint256 orderId) {
        if (!launchEnabled) revert LaunchLocked();
        Market storage m = _markets[symbolKey];
        if (!m.listed) revert NotListed();
        if (globalMode == MODE_HALTED || m.mode == MODE_HALTED) revert Halted();
        if (globalMode != MODE_NORMAL || m.mode != MODE_NORMAL) revert OpenNotAllowed();
        if (limitPriceE8 == 0) revert ZeroPrice();
        if (expiry != 0 && expiry <= block.timestamp) revert BadExpiry();
        // Placement validates everything that does not depend on the market's
        // moving state. Capacity, freshness and price are deliberately NOT
        // checked here: an order exists precisely to wait for conditions that
        // are false today, and they are all re-evaluated at fill time.
        if (collateralE6 < minCollateralE6) revert BelowMinCollateral();
        if (sizeE6 < minSizeE6) revert BelowMinSize();
        if (sizeE6 < collateralE6) revert LeverageTooLow();
        if (sizeE6 > collateralE6 * m.params.maxLeverageX) revert LeverageTooHigh();

        uint256 reserveE6 = collateralE6 + Math.ceilDiv(sizeE6 * m.params.openFeeBps, BPS);
        uint256 avail = availableE6[msg.sender];
        if (avail < reserveE6) revert InsufficientAvailable();
        availableE6[msg.sender] = avail - reserveE6;
        totalTraderAvailableE6 -= reserveE6;
        reservedE6[msg.sender] += reserveE6;
        totalTraderReservedE6 += reserveE6;

        orderId = nextOrderId++;
        _orders[orderId] = LimitOrder({
            owner: msg.sender,
            status: ORDER_RESTING,
            isLong: isLong,
            createdAt: uint64(block.timestamp),
            expiry: expiry,
            symbolKey: symbolKey,
            collateralE6: collateralE6,
            sizeE6: sizeE6,
            limitPriceE8: limitPriceE8,
            reservedE6: reserveE6
        });
        _ownerOrderIds[msg.sender].push(orderId);

        emit LimitOrderPlaced(
            orderId, msg.sender, symbolKey, m.symbol, isLong, collateralE6, sizeE6, limitPriceE8, reserveE6, expiry
        );
    }

    /// @notice Cancel an unfilled order and release its reservation.
    /// @dev Allowed while halted: the money never left this contract, and a
    ///      halt must not trap a trader's collateral behind a dead order.
    function cancelLimitOrder(uint256 orderId) external nonReentrant {
        LimitOrder storage o = _orders[orderId];
        if (o.status != ORDER_RESTING) revert OrderNotResting();
        if (o.owner != msg.sender) revert NotOrderOwner();
        uint256 releasedE6 = _retireOrder(o, ORDER_CANCELLED);
        emit LimitOrderCancelled(orderId, o.owner, releasedE6);
    }

    /// @notice Permissionless: retire an order that has passed its expiry and
    ///         return the reservation to its owner's free balance.
    function expireLimitOrder(uint256 orderId) external nonReentrant {
        LimitOrder storage o = _orders[orderId];
        if (o.status != ORDER_RESTING) revert OrderNotResting();
        if (o.expiry == 0 || block.timestamp <= o.expiry) revert OrderNotExpired();
        uint256 releasedE6 = _retireOrder(o, ORDER_EXPIRED);
        emit LimitOrderExpired(orderId, o.owner, releasedE6);
    }

    /// @notice Permissionless: execute a resting order whose limit the current
    ///         canonical execution price has reached.
    /// @dev The caller proposes only WHICH order to evaluate. Every economic
    ///      input is read here: a fresh anchor, live capacity, live market
    ///      mode, live risk parameters. Reaching this function does not make a
    ///      fill legal; passing every check inside `_open` does.
    function executeLimitOrder(uint256 orderId) external nonReentrant returns (uint256 positionId) {
        LimitOrder storage o = _orders[orderId];
        if (o.status != ORDER_RESTING) revert OrderNotResting();
        if (o.expiry != 0 && block.timestamp > o.expiry) revert OrderIsExpired();

        uint256 reservationE6 = o.reservedE6;
        // Terminal before the open: an order can be spent at most once even if
        // some later call in this transaction re-enters this function.
        o.status = ORDER_FILLED;

        uint256 execE8;
        uint256 refundE6;
        (positionId, execE8, refundE6) = _open(
            OpenRequest({
                trader: o.owner,
                symbolKey: o.symbolKey,
                isLong: o.isLong,
                collateralE6: o.collateralE6,
                sizeE6: o.sizeE6,
                priceBoundE8: o.limitPriceE8,
                fromReservation: true,
                reservedE6: reservationE6
            })
        );

        emit LimitOrderFilled(orderId, o.owner, positionId, msg.sender, execE8, refundE6);
    }

    /// @dev Retire a resting order into a terminal state and give the whole
    ///      reservation back. Exactly once: the status write happens before
    ///      the balance write, and every entry point refuses a non-resting
    ///      order, so no path can release the same reservation twice.
    function _retireOrder(LimitOrder storage o, uint8 terminalStatus) private returns (uint256 releasedE6) {
        releasedE6 = o.reservedE6;
        o.status = terminalStatus;
        reservedE6[o.owner] -= releasedE6;
        totalTraderReservedE6 -= releasedE6;
        availableE6[o.owner] += releasedE6;
        totalTraderAvailableE6 += releasedE6;
    }

    // ==================================================================
    // Funding
    // ==================================================================

    /// @notice Advance a symbol's funding accrual to now at the posted rate.
    ///         Permissionless: accrual never depends on keeper liveness.
    function pokeFunding(bytes32 symbolKey) external {
        if (!_markets[symbolKey].listed) revert NotListed();
        _accrueFunding(symbolKey);
    }

    /// @notice Post a funding rate (milli-bps per hour, positive = longs
    ///         pay). Computed off-chain per the model's rate formula; the
    ///         contract clamps to the model's hard bound so keeper trust is
    ///         limited to \u00b10.0125%/h.
    function setFundingRate(bytes32 symbolKey, int64 rateMilliBpsPerHour) external {
        if (msg.sender != fundingKeeper && msg.sender != owner()) revert NotAuthorized();
        if (!_markets[symbolKey].listed) revert NotListed();
        _accrueFunding(symbolKey);
        int64 rate = rateMilliBpsPerHour;
        if (rate > MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR) rate = MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR;
        if (rate < -MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR) rate = -MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR;
        SymbolAgg storage a = _aggs[symbolKey];
        a.fundingRateMilliBpsPerHour = rate;
        emit FundingRateUpdated(symbolKey, rate, a.cumFundingMilliBpsSec);
    }

    function _accrueFunding(bytes32 symbolKey) internal {
        SymbolAgg storage a = _aggs[symbolKey];
        uint64 nowTs = uint64(block.timestamp);
        if (nowTs > a.lastFundingAccrualAt) {
            a.cumFundingMilliBpsSec +=
                int256(a.fundingRateMilliBpsPerHour) * int256(uint256(nowTs - a.lastFundingAccrualAt));
            a.lastFundingAccrualAt = nowTs;
        }
    }

    // ==================================================================
    // NAV liability + capacity (consumed by MidnatVault)
    // ==================================================================

    /// @notice Aggregate open-position (pnl - fundingOwed) in E6, the vault's
    ///         trader-liability term. O(symbols); skips flat symbols so LP
    ///         flows never touch oracles for markets without exposure.
    ///         Aggregation rounding is vault-conservative on the pnl terms;
    ///         residual dust versus per-position settlement is bounded by
    ///         one E6 unit per open position and realizes exactly at
    ///         settlement (model \u00a73 rounding law, \u00a79.2 identities).
    function netTraderPnlMinusFundingE6() external view returns (int256 total) {
        uint256 n = _symbolKeys.length;
        for (uint256 i = 0; i < n; i++) {
            bytes32 k = _symbolKeys[i];
            SymbolAgg storage a = _aggs[k];
            uint256 longOi = a.longOiE6;
            uint256 shortOi = a.shortOiE6;
            if (longOi == 0 && shortOi == 0) continue;
            uint256 markE8 = _freshMark(_markets[k]);
            int256 pnlLong = int256((a.longUnitsE6 * markE8) / PRICE_SCALE) - int256(longOi);
            int256 pnlShort = int256(shortOi) - int256(Math.ceilDiv(a.shortUnitsE6 * markE8, PRICE_SCALE));
            int256 cumNow = _pendingCumFunding(a);
            int256 fundingNum = cumNow * (int256(longOi) - int256(shortOi)) - a.sumDirSizeEntryFundE6;
            int256 fundingSum = fundingNum / int256(FUNDING_DIVISOR);
            total += pnlLong + pnlShort - fundingSum;
        }
    }

    /// @notice Capital (E6) the vault must keep to back current OI under the
    ///         global OI factor PLUS the global stress loss (model \u00a78.4-8.5):
    ///         the withdrawal floor. Zero only when OI is zero.
    function requiredBackingE6() external view returns (uint256) {
        return _requiredBackingE6();
    }

    function _requiredBackingE6() private view returns (uint256) {
        if (totalOiE6 == 0) return 0;
        return Math.ceilDiv(totalOiE6 * BPS, globalOiFactorBps) + _stressLossE6();
    }

    /// @dev Stress loss (E6) for one listed market: an adverse move against the
    ///      LARGER OI side plus a funding drain on two-sided OI. Both legs round
    ///      AGAINST the vault (move floors, funding ceils).
    function _marketStressLossE6(bytes32 symbolKey) private view returns (uint256) {
        SymbolAgg storage a = _aggs[symbolKey];
        return _marketStressLossFrom(_markets[symbolKey].params, a.longOiE6, a.shortOiE6);
    }

    /// @dev marketStressLoss = floor(max(longOi,shortOi)*move/BPS)
    ///                       + ceil((longOi+shortOi)*funding/BPS).
    ///      Directional loss hits only the dominant side; funding drain hits
    ///      gross two-sided OI. Pure so hypothetical (post-open) OI can be
    ///      priced without touching storage.
    function _marketStressLossFrom(MarketParams storage p, uint256 longOi, uint256 shortOi)
        private
        view
        returns (uint256)
    {
        uint256 dominant = longOi > shortOi ? longOi : shortOi;
        uint256 moveLoss = (dominant * p.stressMoveBps) / BPS;
        uint256 fundingLoss = Math.ceilDiv((longOi + shortOi) * p.stressFundingBps, BPS);
        return moveLoss + fundingLoss;
    }

    /// @dev Global stress loss (E6): the sum of per-market stress losses,
    ///      WITHOUT netting across markets (each stressed on its own worst
    ///      side). Enters required backing (the LP withdrawal floor).
    function _stressLossE6() private view returns (uint256 total) {
        uint256 n = _symbolKeys.length;
        for (uint256 i = 0; i < n; i++) {
            total += _marketStressLossE6(_symbolKeys[i]);
        }
    }

    /// @dev Required backing the book WOULD carry if `addSizeE6` more OI were
    ///      opened on one side of `symbolKey`. Uses the same law as
    ///      _requiredBackingE6 but with the hypothetical OI substituted for the
    ///      affected market (all other markets unchanged). O(symbols).
    function _requiredBackingHypotheticalE6(bytes32 symbolKey, bool isLong, uint256 addSizeE6)
        private
        view
        returns (uint256)
    {
        uint256 newTotalOi = totalOiE6 + addSizeE6;
        if (newTotalOi == 0) return 0;
        uint256 backing = Math.ceilDiv(newTotalOi * BPS, globalOiFactorBps);

        uint256 stress;
        uint256 n = _symbolKeys.length;
        for (uint256 i = 0; i < n; i++) {
            bytes32 k = _symbolKeys[i];
            SymbolAgg storage a = _aggs[k];
            uint256 longOi = a.longOiE6;
            uint256 shortOi = a.shortOiE6;
            if (k == symbolKey) {
                if (isLong) longOi += addSizeE6;
                else shortOi += addSizeE6;
            }
            stress += _marketStressLossFrom(_markets[k].params, longOi, shortOi);
        }
        return backing + stress;
    }

    /// @dev The single capacity law, shared by the market open path and the
    ///      limit-order fillability view. `ok` is true when a hypothetical open
    ///      of `addSizeE6` on one side of `symbolKey` fits every cap; otherwise
    ///      `kind` is the failing cap: 0 = global OI, 1 = market OI, 2 = side
    ///      OI, 3 = stress-capacity (required backing exceeds one NAV
    ///      snapshot). Also returns `marketCapE6` (the open path reuses it as
    ///      the impact denominator). Priced against one live NAV snapshot.
    function _capacityKind(bytes32 symbolKey, Market storage m, SymbolAgg storage a, bool isLong, uint256 addSizeE6)
        private
        view
        returns (bool ok, uint8 kind, uint256 marketCapE6)
    {
        uint256 navE6 = _navE6();
        if (totalOiE6 + addSizeE6 > (navE6 * globalOiFactorBps) / BPS) return (false, 0, 0);
        marketCapE6 = (navE6 * m.params.marketOiFactorBps) / BPS;
        if (a.longOiE6 + a.shortOiE6 + addSizeE6 > marketCapE6) return (false, 1, marketCapE6);
        uint256 sideOi = isLong ? a.longOiE6 : a.shortOiE6;
        if (sideOi + addSizeE6 > (marketCapE6 * m.params.sideOiFactorBps) / BPS) return (false, 2, marketCapE6);
        // Stress-capacity law (model \u00a78.5): the required backing the book would
        // carry AFTER this open (OI floor + global stress loss, no netting)
        // must be covered by one NAV snapshot. Exact equality passes.
        if (_requiredBackingHypotheticalE6(symbolKey, isLong, addSizeE6) > navE6) return (false, 3, marketCapE6);
        return (true, 0, marketCapE6);
    }

    // ==================================================================
    // Views
    // ==================================================================

    function getMarket(bytes32 symbolKey) external view returns (Market memory) {
        return _markets[symbolKey];
    }

    function getAgg(bytes32 symbolKey) external view returns (SymbolAgg memory) {
        return _aggs[symbolKey];
    }

    function getPosition(uint256 id) external view returns (Position memory) {
        return _positions[id];
    }

    function positionIdsOf(address ownerAddr) external view returns (uint256[] memory) {
        return _ownerPositionIds[ownerAddr];
    }

    function getLimitOrder(uint256 orderId) external view returns (LimitOrder memory) {
        return _orders[orderId];
    }

    function limitOrderIdsOf(address ownerAddr) external view returns (uint256[] memory) {
        return _ownerOrderIds[ownerAddr];
    }

    /// @notice Whether `executeLimitOrder(orderId)` would fill right now, and
    ///         the execution price it would use.
    /// @dev The asking form of the fill. It walks the SAME ordered gate the
    ///      executing form walks, so a caller is never told a fill is
    ///      available when the transaction would revert. Answering only the
    ///      price question here would be a different question wearing this
    ///      one's name: a close-only market, an exhausted cap or a raised fee
    ///      all refuse a fill at a price that has been reached.
    ///
    ///      `reason` codes:
    ///        0  fillable
    ///        1  not resting
    ///        2  past expiry
    ///        3  market not listed
    ///        4  halted
    ///        5  opens not allowed (close only)
    ///        6  below minimum collateral
    ///        7  below minimum size
    ///        8  leverage below the floor
    ///        9  leverage above the cap
    ///        10 capacity exhausted
    ///        11 reference price unreadable (stale or outside confidence)
    ///        12 limit not reached
    ///        13 open fee rose above the reservation
    ///        14 launch is still locked
    function limitOrderFillable(uint256 orderId)
        external
        view
        returns (bool fillable, uint256 execE8, uint8 reason)
    {
        LimitOrder storage o = _orders[orderId];
        if (o.status != ORDER_RESTING) return (false, 0, 1);
        if (o.expiry != 0 && block.timestamp > o.expiry) return (false, 0, 2);
        if (!launchEnabled) return (false, 0, 14);

        Market storage m = _markets[o.symbolKey];
        if (!m.listed) return (false, 0, 3);
        if (globalMode == MODE_HALTED || m.mode == MODE_HALTED) return (false, 0, 4);
        if (globalMode != MODE_NORMAL || m.mode != MODE_NORMAL) return (false, 0, 5);
        if (o.collateralE6 < minCollateralE6) return (false, 0, 6);
        if (o.sizeE6 < minSizeE6) return (false, 0, 7);
        if (o.sizeE6 < o.collateralE6) return (false, 0, 8);
        if (o.sizeE6 > o.collateralE6 * m.params.maxLeverageX) return (false, 0, 9);

        // Every capacity cap (global/market/side OI and stress) via the same
        // law _open uses, collapsed to the existing capacity-exhausted reason.
        (bool capOk,,) = _capacityKind(o.symbolKey, m, _aggs[o.symbolKey], o.isLong, o.sizeE6);
        if (!capOk) return (false, 0, 10);

        // The price read is the one part of the gate that answers by
        // reverting, so ask it through a staticcall rather than reimplement
        // its freshness and confidence rules here.
        try this.quoteExec(o.symbolKey, o.isLong, true, o.sizeE6) returns (uint256, uint256 e) {
            execE8 = e;
        } catch {
            return (false, 0, 11);
        }

        if (o.isLong ? execE8 > o.limitPriceE8 : execE8 < o.limitPriceE8) return (false, execE8, 12);
        if (o.collateralE6 + Math.ceilDiv(o.sizeE6 * m.params.openFeeBps, BPS) > o.reservedE6) {
            return (false, execE8, 13);
        }
        return (true, execE8, 0);
    }

    function symbolKeys() external view returns (bytes32[] memory) {
        return _symbolKeys;
    }

    /// @notice Fresh-checked anchored mark for a listed symbol.
    function markPriceE8(bytes32 symbolKey) external view returns (uint256) {
        Market storage m = _markets[symbolKey];
        if (!m.listed) revert NotListed();
        return _freshMark(m);
    }

    /// @notice Current cumulative funding index including pending accrual.
    function pendingCumFundingMilliBpsSec(bytes32 symbolKey) external view returns (int256) {
        return _pendingCumFunding(_aggs[symbolKey]);
    }

    /// @notice Funding owed by an open position right now (positive = owes).
    function fundingOwedE6(uint256 id) public view returns (int256) {
        Position storage p = _positions[id];
        if (p.status != STATUS_OPEN) revert PositionNotOpen();
        SymbolAgg storage a = _aggs[p.symbolKey];
        return _fundingOwed(p.isLong, p.sizeE6, _pendingCumFunding(a) - p.entryFundingMilliBpsSec);
    }

    /// @notice Open-position equity at the fresh anchored mark (model \u00a74.2).
    function equityE6(uint256 id) public view returns (int256) {
        Position storage p = _positions[id];
        if (p.status != STATUS_OPEN) revert PositionNotOpen();
        uint256 markE8 = _freshMark(_markets[p.symbolKey]);
        return int256(p.collateralE6) + _pnlOf(p.isLong, p.unitsE6, p.sizeE6, markE8) - fundingOwedE6(id);
    }

    function maintenanceMarginE6(uint256 id) public view returns (uint256) {
        Position storage p = _positions[id];
        if (p.status != STATUS_OPEN) revert PositionNotOpen();
        return Math.ceilDiv(p.sizeE6 * _markets[p.symbolKey].params.maintenanceMarginBps, BPS);
    }

    /// @notice Canonical displayed liquidation price (model \u00a76.2): the mark
    ///         at which equity == maintenanceMargin with funding accrued to
    ///         now. LONG: liquidatable when mark <= returned price (0 means
    ///         unreachable). SHORT: liquidatable when mark >= returned price
    ///         (0 means liquidatable at any price). Exact within one E8 tick,
    ///         conservative direction; drifts with funding accrual.
    function liquidationPriceE8(uint256 id) external view returns (uint256) {
        Position storage p = _positions[id];
        if (p.status != STATUS_OPEN) revert PositionNotOpen();
        int256 mm = int256(Math.ceilDiv(p.sizeE6 * _markets[p.symbolKey].params.maintenanceMarginBps, BPS));
        int256 funding = fundingOwedE6(id);
        if (p.isLong) {
            // Liquidatable iff floor(units*P/1e8) <= x, i.e.
            // P <= ceil((x+1)*1e8/units) - 1: the EXACT highest liquidating
            // mark, so the displayed price satisfies the same condition the
            // liquidate() path checks (canonical single-source law).
            int256 x = mm - int256(p.collateralE6) + int256(p.sizeE6) + funding;
            if (x < 0) return 0; // unreachable at any positive mark
            return Math.ceilDiv((uint256(x) + 1) * PRICE_SCALE, p.unitsE6) - 1;
        } else {
            // Liquidatable iff ceil(units*P/1e8) >= y, i.e.
            // P >= floor((y-1)*1e8/units) + 1: the EXACT lowest liquidating
            // mark.
            int256 y = int256(p.collateralE6) + int256(p.sizeE6) - funding - mm;
            if (y <= 0) return 0; // liquidatable at any price
            return (uint256(y) - 1) * PRICE_SCALE / p.unitsE6 + 1;
        }
    }

    /// @notice Deterministic execution quote mirroring openPosition /
    ///         closePosition exactly (server previews must match this).
    function quoteExec(bytes32 symbolKey, bool isLong, bool increase, uint256 sizeE6)
        external
        view
        returns (uint256 markE8, uint256 execE8)
    {
        Market storage m = _markets[symbolKey];
        if (!m.listed) revert NotListed();
        uint256 denomE6;
        if (increase) {
            denomE6 = (_navE6() * m.params.marketOiFactorBps) / BPS;
        } else {
            SymbolAgg storage a = _aggs[symbolKey];
            denomE6 = a.longOiE6 + a.shortOiE6;
        }
        return _execPrice(m, isLong, increase, sizeE6, denomE6);
    }

    /// @notice Internal custody ledger (E6). Reconciliation law: token
    ///         balance of this contract must equal this exactly; excess is
    ///         an unaccounted donation, deficit is a defect requiring halt.
    function custodyLedgerE6() external view returns (uint256) {
        return totalTraderAvailableE6 + totalPositionCollateralE6 + totalTraderReservedE6;
    }

    // ==================================================================
    // Admin
    // ==================================================================

    /// @notice One-way activation after the exact deployed release has been
    ///         independently reviewed. It deliberately leaves CLOSE_ONLY in
    ///         force, so accepting deposits and accepting new market risk are
    ///         two separately observable governance decisions.
    function enableLaunch(bytes32 reviewDigest) external {
        if (msg.sender != launchAuthority) revert NotAuthorized();
        if (launchEnabled) revert LaunchAlreadyEnabled();
        // Fail closed while an emergency halt is active: activation must never
        // silently overwrite MODE_HALTED with CLOSE_ONLY. Recovery from HALTED
        // has to be a separate, visible governance action (setGlobalMode).
        if (globalMode == MODE_HALTED) revert Halted();
        if (owner() != launchAuthority) revert LaunchAuthorityMustOwn();
        if (reviewDigest == bytes32(0)) revert BadParam();
        if (!reviewGate.isReviewApproved(reviewDigest)) revert ReviewNotApproved();
        launchReviewDigest = reviewDigest;
        launchEnabled = true;
        globalMode = MODE_CLOSE_ONLY;
        emit LaunchEnabled(reviewDigest, msg.sender);
        emit GlobalModeSet(MODE_CLOSE_ONLY);
    }

    function listMarket(string calldata symbol, MarketParams calldata p) external onlyOwner {
        bytes memory sym = bytes(symbol);
        if (sym.length == 0 || sym.length > 32) revert BadSymbol();
        bytes32 key = keccak256(sym);
        Market storage m = _markets[key];
        if (m.listed) revert AlreadyListed();
        _validateParams(p);
        m.listed = true;
        m.mode = MODE_NORMAL;
        m.params = p;
        m.symbol = symbol;
        _symbolKeys.push(key);
        _aggs[key].lastFundingAccrualAt = uint64(block.timestamp);
        emit MarketListed(key, symbol);
    }

    /// @notice Update market parameters. Maintenance-margin changes shift
    ///         live liquidation thresholds for open positions by design;
    ///         the displayed liquidation price follows automatically because
    ///         both derive from the same stored parameter.
    function setMarketParams(bytes32 symbolKey, MarketParams calldata p) external onlyOwner {
        Market storage m = _markets[symbolKey];
        if (!m.listed) revert NotListed();
        _validateParams(p);
        m.params = p;
        emit MarketParamsSet(symbolKey);
    }

    function setMarketMode(bytes32 symbolKey, uint8 mode) external {
        if (msg.sender != riskKeeper && msg.sender != owner()) revert NotAuthorized();
        if (!_markets[symbolKey].listed) revert NotListed();
        if (mode > MODE_HALTED) revert BadParam();
        if (msg.sender == riskKeeper && msg.sender != owner() && mode <= _markets[symbolKey].mode) {
            revert RiskKeeperCanOnlyRestrict();
        }
        _markets[symbolKey].mode = mode;
        emit MarketModeSet(symbolKey, mode);
    }

    function setGlobalMode(uint8 mode) external {
        if (msg.sender != riskKeeper && msg.sender != owner()) revert NotAuthorized();
        if (mode > MODE_HALTED) revert BadParam();
        if (msg.sender == riskKeeper && msg.sender != owner() && mode <= globalMode) {
            revert RiskKeeperCanOnlyRestrict();
        }
        globalMode = mode;
        emit GlobalModeSet(mode);
    }

    function setGlobalRiskParams(uint16 globalOiFactorBps_, uint256 minCollateralE6_, uint256 minSizeE6_)
        external
        onlyOwner
    {
        if (globalOiFactorBps_ < 100 || globalOiFactorBps_ > BPS) revert BadParam();
        if (minCollateralE6_ < 100_000) revert BadParam();
        if (minSizeE6_ < minCollateralE6_) revert BadParam();
        globalOiFactorBps = globalOiFactorBps_;
        minCollateralE6 = minCollateralE6_;
        minSizeE6 = minSizeE6_;
        emit GlobalRiskParamsSet(globalOiFactorBps_, minCollateralE6_, minSizeE6_);
    }

    function setRiskKeeper(address keeper) external onlyOwner {
        if (keeper == address(0)) revert ZeroAddress();
        riskKeeper = keeper;
        emit RiskKeeperSet(keeper);
    }

    function setFundingKeeper(address keeper) external onlyOwner {
        if (keeper == address(0)) revert ZeroAddress();
        fundingKeeper = keeper;
        emit FundingKeeperSet(keeper);
    }

    // ==================================================================
    // Internal math (one law each; TS mirrors must match bit-for-bit)
    // ==================================================================

    function _dir(bool isLong) private pure returns (int256) {
        return isLong ? int256(1) : int256(-1);
    }

    /// @dev Position units fixed at open: LONG floors (understates upside),
    ///      SHORT ceils (overstates the buyback cost) - both against the
    ///      trader per the model \u00a73 rounding law.
    function _unitsFor(bool isLong, uint256 sizeE6, uint256 execE8) private pure returns (uint256 units) {
        uint256 num = sizeE6 * PRICE_SCALE;
        units = isLong ? num / execE8 : Math.ceilDiv(num, execE8);
        if (units == 0) revert ZeroUnits();
    }

    /// @dev One PnL law (model \u00a74.1). LONG: floor(units*price/1e8) - size.
    ///      SHORT: size - ceil(units*price/1e8). Truncation against trader.
    function _pnlOf(bool isLong, uint256 unitsE6, uint256 sizeE6, uint256 priceE8) private pure returns (int256) {
        uint256 gross = unitsE6 * priceE8;
        if (isLong) return int256(gross / PRICE_SCALE) - int256(sizeE6);
        return int256(sizeE6) - int256(Math.ceilDiv(gross, PRICE_SCALE));
    }

    /// @dev Funding owed by a position over an index delta. Positive result
    ///      (trader pays) rounds up; negative (trader receives) truncates
    ///      toward zero - both against the trader.
    function _fundingOwed(bool isLong, uint256 sizeE6, int256 deltaCum) private pure returns (int256) {
        int256 num = _dir(isLong) * int256(sizeE6) * deltaCum;
        if (num > 0) return int256(Math.ceilDiv(uint256(num), FUNDING_DIVISOR));
        if (num < 0) return -int256(uint256(-num) / FUNDING_DIVISOR);
        return 0;
    }

    function _pendingCumFunding(SymbolAgg storage a) private view returns (int256) {
        return a.cumFundingMilliBpsSec
            + int256(a.fundingRateMilliBpsPerHour) * int256(uint256(block.timestamp) - uint256(a.lastFundingAccrualAt));
    }

    /// @dev Anchored price with the full freshness law: non-zero, confidence
    ///      within bound, age within maxPriceAgeSec, and no future timestamps
    ///      beyond clock skew. Stale refuses opens AND liquidations alike.
    function _freshMark(Market storage m) private view returns (uint256) {
        IMidnatOracleAnchor.Anchored memory an = anchor.latestFor(m.symbol);
        if (an.price == 0) revert ZeroPrice();
        if (an.confidenceBps > m.params.maxConfidenceBps) revert BadConfidence();
        if (an.timestamp + m.params.maxPriceAgeSec < block.timestamp) revert StalePrice();
        if (an.timestamp > block.timestamp + MAX_FUTURE_SKEW) revert StalePrice();
        return an.price;
    }

    /// @dev Deterministic execution price: anchored mark plus base spread
    ///      plus linear size impact against denomE6 (market OI capacity on
    ///      increase, current market OI on reduce), impact capped. Buys round
    ///      up, sells round down - against the trader.
    function _execPrice(Market storage m, bool isLong, bool increase, uint256 sizeE6, uint256 denomE6)
        private
        view
        returns (uint256 markE8, uint256 execE8)
    {
        markE8 = _freshMark(m);
        uint256 impactBps = denomE6 == 0
            ? m.params.impactMaxBps
            : Math.min(uint256(m.params.impactMaxBps), (sizeE6 * m.params.impactScaleBps) / denomE6);
        uint256 totalBps = m.params.baseSpreadBps + impactBps;
        bool buy = increase ? isLong : !isLong;
        execE8 = buy ? Math.ceilDiv(markE8 * (BPS + totalBps), BPS) : (markE8 * (BPS - totalBps)) / BPS;
        if (execE8 == 0) revert ZeroPrice();
    }

    /// @dev Live vault NAV in E6 (floor conversion from token units).
    function _navE6() private view returns (uint256) {
        return IERC4626(address(vault)).totalAssets() / assetScaleE6;
    }

    function _removeFromAggregates(Position storage p, SymbolAgg storage a) private {
        if (p.isLong) {
            a.longOiE6 -= p.sizeE6;
            a.longUnitsE6 -= p.unitsE6;
        } else {
            a.shortOiE6 -= p.sizeE6;
            a.shortUnitsE6 -= p.unitsE6;
        }
        a.sumDirSizeEntryFundE6 -= _dir(p.isLong) * int256(p.sizeE6) * p.entryFundingMilliBpsSec;
        totalOiE6 -= p.sizeE6;
    }

    /// @dev Net settlement with the vault for one position: positive delta
    ///      flows clearing house -> vault (trader losses, fees, funding paid);
    ///      negative flows vault -> clearing house (trader profit, funding
    ///      received). One transfer per settlement; conversion to token units
    ///      is exact (E6 * scale).
    ///
    ///      A vault that has no cash for the whole claim pays every whole
    ///      micro unit available and the remainder is returned as `unpaidE6`,
    ///      recorded as a senior claim of the trader. Reverting instead would
    ///      freeze a winning trader's position; haircutting instead would
    ///      destroy value that is merely illiquid - the losing side of the
    ///      book pays into the vault when it settles, and the claim is
    ///      collectable then (claimDeferredPayout).
    function _settleWithVault(uint256 id, address trader, int256 deltaE6, uint256 shortfallE6)
        private
        returns (uint256 unpaidE6)
    {
        if (deltaE6 > 0) {
            collateralToken.safeTransfer(address(vault), _toTokens(uint256(deltaE6)));
        } else if (deltaE6 < 0) {
            uint256 needE6 = uint256(-deltaE6);
            uint256 cashE6 = _vaultCashAvailableE6();
            uint256 payE6 = needE6 < cashE6 ? needE6 : cashE6;
            uint256 remainderE6 = needE6 - payE6;
            if (payE6 > 0) vault.settleToClearingHouse(_toTokens(payE6));
            // Winning settlement, vault cash short: draw the remainder from
            // the ring-fenced insurance fund DIRECTLY into the clearing house
            // (whole micro units only) BEFORE creating any deferred claim.
            if (remainderE6 > 0) {
                remainderE6 -= insuranceFund.coverToClearingHouse(remainderE6);
            }
            unpaidE6 = remainderE6;
            deltaE6 = -int256(payE6);
        }
        emit VaultSettlement(id, deltaE6);
        if (unpaidE6 > 0) {
            unpaidClaimE6[trader] += unpaidE6;
            totalUnpaidClaimE6 += unpaidE6;
            _claimQueue.push(DeferredClaim({trader: trader, amountE6: unpaidE6}));
            emit PayoutDeferred(id, trader, unpaidE6);
        }
        // Underwater estate: the vault has absorbed `shortfallE6` of loss
        // beyond the trader's collateral. The fund covers what it can DIRECTLY
        // into the vault and records only the uncovered remainder as bad debt
        // (owned by the fund, never double-counted in NAV).
        if (shortfallE6 > 0) {
            insuranceFund.coverShortfall(shortfallE6);
        }
    }

    /// @dev Vault cash a NEW settlement may draw on: whole micro units held,
    ///      minus micro units already reserved for earlier deferred claims.
    ///      Whole units only - a partial micro can never be credited. Claims
    ///      are senior in creation order: a later winner cannot spend cash
    ///      that an earlier winner is already owed.
    function _vaultCashAvailableE6() private view returns (uint256) {
        uint256 heldE6 = collateralToken.balanceOf(address(vault)) / assetScaleE6;
        return heldE6 > totalUnpaidClaimE6 ? heldE6 - totalUnpaidClaimE6 : 0;
    }

    /// @dev Custody boundary conversion (model \u00a73.4): exact or refused.
    function _toE6(uint256 amountTokens) private view returns (uint256) {
        if (assetScaleE6 == 1) return amountTokens;
        if (amountTokens % assetScaleE6 != 0) revert DustAmount();
        return amountTokens / assetScaleE6;
    }

    function _toTokens(uint256 amountE6) private view returns (uint256) {
        return amountE6 * assetScaleE6;
    }

    function _validateParams(MarketParams calldata p) private pure {
        if (p.maxLeverageX < 2 || p.maxLeverageX > 100) revert BadParam();
        if (p.maintenanceMarginBps < 10 || p.maintenanceMarginBps > 500) revert BadParam();
        // Liquidation must trigger before bankruptcy at max leverage:
        // initial margin fraction (1e4/maxLev bps) must exceed maintenance.
        if (uint256(p.maintenanceMarginBps) * p.maxLeverageX >= BPS) revert BadParam();
        if (p.openFeeBps > 100 || p.closeFeeBps > 100 || p.liqFeeBps > 200) revert BadParam();
        if (p.baseSpreadBps > 50) revert BadParam();
        if (p.impactScaleBps > 1000 || p.impactMaxBps > 200) revert BadParam();
        if (p.marketOiFactorBps > BPS) revert BadParam();
        if (p.sideOiFactorBps == 0 || p.sideOiFactorBps > BPS) revert BadParam();
        if (p.maxConfidenceBps > BPS) revert BadParam();
        if (p.maxPriceAgeSec < 15 || p.maxPriceAgeSec > 900) revert BadParam();
        // Stress capacity: an adverse move of 1%..500% and a funding drain of
        // up to 100% of two-sided OI must be pre-funded as required backing.
        if (p.stressMoveBps < 100 || p.stressMoveBps > 50000) revert BadParam();
        if (p.stressFundingBps > 10000) revert BadParam();
    }
}
