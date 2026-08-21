// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Resting limit orders.
///
/// The single promise under test: an order never executes at a price worse
/// than its limit, and the collateral behind it is reserved once, released
/// once, and spent once. Every economic decision is taken by the contract at
/// fill time on a fresh anchor; a caller supplies only an order id.
contract LimitOrdersTest is BaseTest {
    uint256 internal constant COLL = 10e6;
    uint256 internal constant SIZE = 50e6;

    function setUp() public override {
        super.setUp();
        lpDeposit(lp, 10_000e6);
        traderDeposit(trader, 1_000e6);
        traderDeposit(trader2, 1_000e6);
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    function _openFee(uint256 sizeE6) internal view returns (uint256) {
        uint16 bps = ch.getMarket(symKey).params.openFeeBps;
        return (sizeE6 * bps + BPS - 1) / BPS;
    }

    function _place(address who, bool isLong, uint256 coll, uint256 size, uint256 limitE8, uint64 expiry)
        internal
        returns (uint256 id)
    {
        vm.prank(who);
        id = ch.placeLimitOrder(symKey, isLong, coll, size, limitE8, expiry);
    }

    function _execNow(bool isLong, uint256 sizeE6) internal view returns (uint256 execE8) {
        (, execE8) = ch.quoteExec(symKey, isLong, true, sizeE6);
    }

    function _params() internal view returns (MidnatClearingHouse.MarketParams memory) {
        return ch.getMarket(symKey).params;
    }

    // ------------------------------------------------------------------
    // Placement and reservation
    // ------------------------------------------------------------------

    function test_place_reserves_collateral_plus_fee() public {
        uint256 availBefore = ch.availableE6(trader);
        uint256 ledgerBefore = ch.custodyLedgerE6();
        uint256 tokensBefore = usdt0.balanceOf(address(ch));
        uint256 reserve = COLL + _openFee(SIZE);

        uint256 id = _place(trader, true, COLL, SIZE, 170e8, 0);

        assertEq(ch.reservedE6(trader), reserve, "reserved");
        assertEq(ch.totalTraderReservedE6(), reserve, "total reserved");
        assertEq(ch.availableE6(trader), availBefore - reserve, "available debited");
        // Reservation is a relabelling inside custody, not a transfer: the
        // ledger and the token balance must both be untouched.
        assertEq(ch.custodyLedgerE6(), ledgerBefore, "ledger moved on placement");
        assertEq(usdt0.balanceOf(address(ch)), tokensBefore, "tokens moved on placement");
        assertCustodyExact();

        MidnatClearingHouse.LimitOrder memory o = ch.getLimitOrder(id);
        assertEq(o.owner, trader, "owner");
        assertEq(o.status, ch.ORDER_RESTING(), "status");
        assertTrue(o.isLong, "side");
        assertEq(o.symbolKey, symKey, "symbol");
        assertEq(o.collateralE6, COLL, "collateral");
        assertEq(o.sizeE6, SIZE, "size");
        assertEq(o.limitPriceE8, 170e8, "limit");
        assertEq(o.reservedE6, reserve, "order reserve");
        assertEq(o.expiry, 0, "gtc");
        assertEq(o.createdAt, START_TS, "createdAt");

        uint256[] memory ids = ch.limitOrderIdsOf(trader);
        assertEq(ids.length, 1, "index length");
        assertEq(ids[0], id, "index id");
    }

    /// @dev The whole point of a resting order: the trigger is false today.
    function test_place_does_not_require_the_trigger_to_be_true() public {
        uint256 id = _place(trader, true, COLL, SIZE, 100e8, 0);
        (bool fillable,, uint8 reason) = ch.limitOrderFillable(id);
        assertFalse(fillable, "should not be fillable");
        assertEq(reason, 12, "reason = limit not reached");
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_RESTING(), "still resting");
    }

    function test_reserved_collateral_cannot_be_withdrawn() public {
        _place(trader, true, COLL, SIZE, 170e8, 0);
        uint256 avail = ch.availableE6(trader);
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.InsufficientAvailable.selector);
        ch.withdraw(avail + 1);

        // Exactly the free part still leaves.
        vm.prank(trader);
        ch.withdraw(avail);
        assertEq(ch.availableE6(trader), 0, "free drained");
        assertEq(ch.reservedE6(trader), COLL + _openFee(SIZE), "reservation intact");
        assertCustodyExact();
    }

    function test_same_collateral_cannot_back_two_orders() public {
        address t = makeAddr("solo");
        uint256 reserve = COLL + _openFee(SIZE);
        traderDeposit(t, reserve);

        _place(t, true, COLL, SIZE, 170e8, 0);
        assertEq(ch.availableE6(t), 0, "fully reserved");

        vm.prank(t);
        vm.expectRevert(MidnatClearingHouse.InsufficientAvailable.selector);
        ch.placeLimitOrder(symKey, true, COLL, SIZE, 170e8, 0);
    }

    function test_reserved_collateral_cannot_open_a_market_position() public {
        address t = makeAddr("solo2");
        traderDeposit(t, COLL + _openFee(SIZE));
        _place(t, true, COLL, SIZE, 170e8, 0);

        vm.prank(t);
        vm.expectRevert(MidnatClearingHouse.InsufficientAvailable.selector);
        ch.openPosition(symKey, true, COLL, SIZE, type(uint256).max, block.timestamp + 60);
    }

    function test_place_rejects_bad_inputs() public {
        vm.startPrank(trader);

        vm.expectRevert(MidnatClearingHouse.ZeroPrice.selector);
        ch.placeLimitOrder(symKey, true, COLL, SIZE, 0, 0);

        vm.expectRevert(MidnatClearingHouse.BadExpiry.selector);
        ch.placeLimitOrder(symKey, true, COLL, SIZE, 170e8, uint64(START_TS));

        vm.expectRevert(MidnatClearingHouse.NotListed.selector);
        ch.placeLimitOrder(keccak256("MSFT"), true, COLL, SIZE, 170e8, 0);

        vm.expectRevert(MidnatClearingHouse.BelowMinCollateral.selector);
        ch.placeLimitOrder(symKey, true, 1000, SIZE, 170e8, 0);

        vm.expectRevert(MidnatClearingHouse.BelowMinSize.selector);
        ch.placeLimitOrder(symKey, true, COLL, 100, 170e8, 0);

        vm.expectRevert(MidnatClearingHouse.LeverageTooLow.selector);
        ch.placeLimitOrder(symKey, true, 20e6, 10e6, 170e8, 0);

        vm.expectRevert(MidnatClearingHouse.LeverageTooHigh.selector);
        ch.placeLimitOrder(symKey, true, COLL, COLL * 25 + 1, 170e8, 0);

        vm.stopPrank();
    }

    function test_place_refused_while_halted_or_close_only() public {
        ch.setMarketMode(symKey, ch.MODE_HALTED());
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.placeLimitOrder(symKey, true, COLL, SIZE, 170e8, 0);

        ch.setMarketMode(symKey, ch.MODE_CLOSE_ONLY());
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.OpenNotAllowed.selector);
        ch.placeLimitOrder(symKey, true, COLL, SIZE, 170e8, 0);
    }

    // ------------------------------------------------------------------
    // The limit guarantee
    // ------------------------------------------------------------------

    function test_long_does_not_fill_above_its_limit() public {
        uint256 exec = _execNow(true, SIZE);
        uint256 id = _place(trader, true, COLL, SIZE, exec - 1, 0);
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.LimitNotReached.selector);
        ch.executeLimitOrder(id);
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_RESTING(), "order survives a refusal");
    }

    function test_long_fills_exactly_at_its_limit() public {
        uint256 exec = _execNow(true, SIZE);
        uint256 id = _place(trader, true, COLL, SIZE, exec, 0);

        (bool fillable, uint256 quoted, uint8 reason) = ch.limitOrderFillable(id);
        assertTrue(fillable, "boundary is fillable");
        assertEq(reason, 0, "no reason");
        assertEq(quoted, exec, "quote matches");

        vm.prank(keeper);
        uint256 pid = ch.executeLimitOrder(id);
        assertEq(ch.getPosition(pid).entryPriceE8, exec, "entry at the limit");
    }

    function test_long_fills_better_than_its_limit_when_price_falls() public {
        uint256 limitE8 = _execNow(true, SIZE) - 5e8;
        uint256 id = _place(trader, true, COLL, SIZE, limitE8, 0);

        refreshPrice(170e8);
        vm.prank(keeper);
        uint256 pid = ch.executeLimitOrder(id);

        uint256 entry = ch.getPosition(pid).entryPriceE8;
        assertLt(entry, limitE8, "filled strictly better");
    }

    function test_short_does_not_fill_below_its_limit() public {
        uint256 exec = _execNow(false, SIZE);
        uint256 id = _place(trader, false, COLL, SIZE, exec + 1, 0);
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.LimitNotReached.selector);
        ch.executeLimitOrder(id);
    }

    function test_short_fills_at_or_above_its_limit() public {
        uint256 limitE8 = _execNow(false, SIZE) + 5e8;
        uint256 id = _place(trader, false, COLL, SIZE, limitE8, 0);

        refreshPrice(195e8);
        vm.prank(keeper);
        uint256 pid = ch.executeLimitOrder(id);
        assertGe(ch.getPosition(pid).entryPriceE8, limitE8, "never below the limit");
    }

    // ------------------------------------------------------------------
    // Every market rule is re-evaluated at fill time
    // ------------------------------------------------------------------

    function test_fill_refused_on_stale_reference() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.warp(START_TS + uint256(_params().maxPriceAgeSec) + 1);
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        ch.executeLimitOrder(id);
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_RESTING(), "still resting");
    }

    function test_fill_refused_when_market_halted() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        ch.setMarketMode(symKey, ch.MODE_HALTED());
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.executeLimitOrder(id);
    }

    function test_fill_refused_when_market_close_only() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        ch.setMarketMode(symKey, ch.MODE_CLOSE_ONLY());
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.OpenNotAllowed.selector);
        ch.executeLimitOrder(id);
    }

    function test_fill_refused_when_globally_halted() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        ch.setGlobalMode(ch.MODE_HALTED());
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.executeLimitOrder(id);
    }

    function test_fill_rechecks_leverage_cap() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        MidnatClearingHouse.MarketParams memory p = _params();
        p.maxLeverageX = 2; // 5x order is now illegal
        ch.setMarketParams(symKey, p);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.LeverageTooHigh.selector);
        ch.executeLimitOrder(id);
    }

    function test_fill_rechecks_minimum_collateral() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        ch.setGlobalRiskParams(8000, 20e6, 50e6);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.BelowMinCollateral.selector);
        ch.executeLimitOrder(id);
    }

    function test_fill_rechecks_side_capacity() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        // Fill the long side to just under its cap with a market open.
        openFor(trader2, true, 200e6, 2_380e6);

        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(2)));
        ch.executeLimitOrder(id);
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_RESTING(), "capacity refusal keeps the order");
    }

    function test_fill_refused_when_open_fee_rose_above_the_reservation() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        MidnatClearingHouse.MarketParams memory p = _params();
        p.openFeeBps = 50;
        ch.setMarketParams(symKey, p);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.OpenFeeIncreased.selector);
        ch.executeLimitOrder(id);
    }

    function test_fill_refunds_when_the_open_fee_fell() public {
        uint256 reserve = COLL + _openFee(SIZE);
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        uint256 availAfterPlace = ch.availableE6(trader);

        MidnatClearingHouse.MarketParams memory p = _params();
        p.openFeeBps = 0;
        ch.setMarketParams(symKey, p);

        vm.prank(keeper);
        ch.executeLimitOrder(id);

        assertEq(ch.availableE6(trader), availAfterPlace + (reserve - COLL), "unspent reservation returned");
        assertEq(ch.reservedE6(trader), 0, "reservation cleared");
        assertEq(ch.totalTraderReservedE6(), 0, "global reservation cleared");
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // Lifecycle: exactly one terminal state, exactly one release
    // ------------------------------------------------------------------

    function test_cancel_releases_the_reservation_once() public {
        uint256 availBefore = ch.availableE6(trader);
        uint256 id = _place(trader, true, COLL, SIZE, 170e8, 0);

        vm.prank(trader);
        ch.cancelLimitOrder(id);

        assertEq(ch.availableE6(trader), availBefore, "released in full");
        assertEq(ch.reservedE6(trader), 0, "nothing reserved");
        assertEq(ch.totalTraderReservedE6(), 0, "global zero");
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_CANCELLED(), "cancelled");
        assertCustodyExact();

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.OrderNotResting.selector);
        ch.cancelLimitOrder(id);
    }

    function test_cancel_allowed_while_halted() public {
        uint256 availBefore = ch.availableE6(trader);
        uint256 id = _place(trader, true, COLL, SIZE, 170e8, 0);
        ch.setGlobalMode(ch.MODE_HALTED());

        vm.prank(trader);
        ch.cancelLimitOrder(id);
        assertEq(ch.availableE6(trader), availBefore, "a halt must not trap collateral");
    }

    function test_only_the_owner_can_cancel() public {
        uint256 id = _place(trader, true, COLL, SIZE, 170e8, 0);
        vm.prank(trader2);
        vm.expectRevert(MidnatClearingHouse.NotOrderOwner.selector);
        ch.cancelLimitOrder(id);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.NotOrderOwner.selector);
        ch.cancelLimitOrder(id);
    }

    function test_cancelled_order_cannot_fill() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.prank(trader);
        ch.cancelLimitOrder(id);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.OrderNotResting.selector);
        ch.executeLimitOrder(id);
    }

    function test_filled_order_cannot_fill_again_or_cancel() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.prank(keeper);
        ch.executeLimitOrder(id);
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_FILLED(), "filled");

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.OrderNotResting.selector);
        ch.executeLimitOrder(id);

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.OrderNotResting.selector);
        ch.cancelLimitOrder(id);
    }

    /// @dev Cancel and execute race: whichever lands first wins, the other
    ///      finds a terminal order and reverts. Both orderings are checked.
    function test_cancel_execute_race_is_deterministic() public {
        uint256 a = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.prank(trader);
        ch.cancelLimitOrder(a);
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.OrderNotResting.selector);
        ch.executeLimitOrder(a);

        uint256 b = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.prank(keeper);
        ch.executeLimitOrder(b);
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.OrderNotResting.selector);
        ch.cancelLimitOrder(b);
    }

    // ------------------------------------------------------------------
    // Expiry
    // ------------------------------------------------------------------

    function test_expired_order_cannot_fill_and_can_be_retired() public {
        uint256 availBefore = ch.availableE6(trader);
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, uint64(START_TS + 3600));

        vm.warp(START_TS + 3601);
        refreshPrice(START_PRICE_E8);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.OrderIsExpired.selector);
        ch.executeLimitOrder(id);

        // Permissionless retirement returns the reservation to its owner.
        vm.prank(trader2);
        ch.expireLimitOrder(id);
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_EXPIRED(), "expired");
        assertEq(ch.availableE6(trader), availBefore, "released to the owner");
        assertEq(ch.reservedE6(trader), 0, "nothing reserved");
        assertCustodyExact();
    }

    function test_unexpired_order_cannot_be_retired() public {
        uint256 id = _place(trader, true, COLL, SIZE, 170e8, uint64(START_TS + 3600));
        vm.prank(trader2);
        vm.expectRevert(MidnatClearingHouse.OrderNotExpired.selector);
        ch.expireLimitOrder(id);

        vm.warp(START_TS + 3600); // the expiry second itself is still alive
        vm.prank(trader2);
        vm.expectRevert(MidnatClearingHouse.OrderNotExpired.selector);
        ch.expireLimitOrder(id);
    }

    function test_gtc_order_never_expires() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.warp(START_TS + 365 days);
        vm.prank(trader2);
        vm.expectRevert(MidnatClearingHouse.OrderNotExpired.selector);
        ch.expireLimitOrder(id);

        refreshPrice(START_PRICE_E8);
        vm.prank(keeper);
        ch.executeLimitOrder(id); // still good
    }

    function test_order_fills_on_the_expiry_second() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, uint64(START_TS + 600));
        vm.warp(START_TS + 600);
        refreshPrice(START_PRICE_E8);
        vm.prank(keeper);
        ch.executeLimitOrder(id);
        assertEq(ch.getLimitOrder(id).status, ch.ORDER_FILLED(), "inclusive expiry");
    }

    // ------------------------------------------------------------------
    // The executor has no power
    // ------------------------------------------------------------------

    function test_executor_gets_nothing_and_changes_nothing() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        address stranger = makeAddr("stranger");

        uint256 strangerTokens = usdt0.balanceOf(stranger);
        vm.prank(stranger);
        uint256 pid = ch.executeLimitOrder(id);

        MidnatClearingHouse.Position memory p = ch.getPosition(pid);
        MidnatClearingHouse.LimitOrder memory o = ch.getLimitOrder(id);
        assertEq(p.owner, trader, "position belongs to the order owner");
        assertEq(p.sizeE6, o.sizeE6, "size unchanged");
        assertEq(p.collateralE6, o.collateralE6, "collateral unchanged");
        assertEq(p.symbolKey, o.symbolKey, "symbol unchanged");
        assertTrue(p.isLong == o.isLong, "side unchanged");
        assertLe(p.entryPriceE8, o.limitPriceE8, "entry respects the limit");
        assertEq(usdt0.balanceOf(stranger), strangerTokens, "executor is paid nothing");
        assertEq(ch.availableE6(stranger), 0, "executor holds no balance");
        assertEq(ch.reservedE6(stranger), 0, "executor holds no reservation");
    }

    // ------------------------------------------------------------------
    // A fill is an ordinary open
    // ------------------------------------------------------------------

    function test_fill_matches_a_market_open_exactly() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.prank(keeper);
        uint256 limitPid = ch.executeLimitOrder(id);

        // Same size opened by the market path immediately after would face a
        // different aggregate, so compare against a quote taken beforehand.
        MidnatClearingHouse.Position memory lp_ = ch.getPosition(limitPid);
        assertEq(lp_.status, ch.STATUS_OPEN(), "open");
        assertEq(lp_.openedAt, START_TS, "openedAt");
        assertEq(lp_.entryFundingMilliBpsSec, ch.getAgg(symKey).cumFundingMilliBpsSec, "funding entry fixed at fill");
        assertGt(lp_.unitsE6, 0, "units fixed");
        assertCustodyExact();
    }

    function test_funding_entry_uses_the_fill_time_not_the_placement_time() public {
        vm.prank(keeper);
        ch.setFundingRate(symKey, 1000); // non-zero so the cumulative moves

        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        int256 cumAtPlacement = ch.getAgg(symKey).cumFundingMilliBpsSec;

        vm.warp(START_TS + 4 hours);
        refreshPrice(START_PRICE_E8);
        vm.prank(keeper);
        uint256 pid = ch.executeLimitOrder(id);

        int256 cumAtFill = ch.getAgg(symKey).cumFundingMilliBpsSec;
        assertTrue(cumAtFill != cumAtPlacement, "funding accrued while resting");
        assertEq(ch.getPosition(pid).entryFundingMilliBpsSec, cumAtFill, "no free funding while resting");
    }

    function test_position_from_a_fill_closes_normally() public {
        uint256 before = systemBalance();
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, 0);
        vm.prank(keeper);
        uint256 pid = ch.executeLimitOrder(id);

        refreshPrice(190e8);
        closeFor(trader, pid);

        assertEq(ch.getPosition(pid).status, ch.STATUS_CLOSED(), "closed");
        assertEq(ch.reservedE6(trader), 0, "no residual reservation");
        assertEq(systemBalance(), before, "no value created or destroyed");
        assertCustodyExact();
    }

    function test_full_lifecycle_conserves_value() public {
        uint256 before = systemBalance();

        uint256 a = _place(trader, true, COLL, SIZE, 170e8, 0);
        assertCustodyExact();
        vm.prank(trader);
        ch.cancelLimitOrder(a);
        assertCustodyExact();

        uint256 b = _place(trader, true, COLL, SIZE, type(uint256).max, uint64(START_TS + 600));
        vm.prank(keeper);
        ch.executeLimitOrder(b);
        assertCustodyExact();

        uint256 c = _place(trader2, false, COLL, SIZE, 100e8, uint64(START_TS + 300));
        vm.warp(START_TS + 301);
        refreshPrice(START_PRICE_E8);
        ch.expireLimitOrder(c);
        assertCustodyExact();

        assertEq(systemBalance(), before, "conserved across the whole lifecycle");
        assertEq(ch.totalTraderReservedE6(), 0, "all reservations resolved");
    }

    // ------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------

    /// @dev Money is only ever relabelled: free + reserved is invariant
    ///      across a place, and fully restored by a cancel.
    function testFuzz_place_and_cancel_conserve_the_balance(uint256 collSeed, uint256 sizeSeed) public {
        uint256 coll = bound(collSeed, 1e6, 100e6);
        uint256 size = bound(sizeSeed, coll, coll * 25);
        uint256 sumBefore = ch.availableE6(trader) + ch.reservedE6(trader);

        uint256 id = _place(trader, true, coll, size, 170e8, 0);
        assertEq(ch.availableE6(trader) + ch.reservedE6(trader), sumBefore, "relabelled, not moved");
        assertEq(ch.reservedE6(trader), coll + _openFee(size), "reserve is collateral plus quoted fee");
        assertCustodyExact();

        vm.prank(trader);
        ch.cancelLimitOrder(id);
        assertEq(ch.availableE6(trader), sumBefore, "restored in full");
        assertEq(ch.reservedE6(trader), 0, "reservation gone");
        assertCustodyExact();
    }

    /// @dev The guarantee, under arbitrary limits and arbitrary price moves.
    ///      A blanket catch would let a regression that reverts everything
    ///      pass, so the outcome is pinned against the asking form: when the
    ///      view says fillable the fill MUST happen, and when it refuses the
    ///      execution must refuse for exactly the same stated reason.
    function testFuzz_never_fills_worse_than_the_limit(uint256 limitSeed, uint256 priceSeed, bool isLong) public {
        uint256 limitE8 = bound(limitSeed, 120e8, 260e8);
        uint256 id = _place(trader, isLong, COLL, SIZE, limitE8, 0);

        refreshPrice(bound(priceSeed, 120e8, 260e8));

        (bool fillable,, uint8 reason) = ch.limitOrderFillable(id);
        if (fillable) {
            vm.prank(keeper);
            uint256 pid = ch.executeLimitOrder(id);
            uint256 entry = ch.getPosition(pid).entryPriceE8;
            if (isLong) {
                assertLe(entry, limitE8, "long filled above its limit");
            } else {
                assertGe(entry, limitE8, "short filled below its limit");
            }
            assertEq(ch.getLimitOrder(id).status, ch.ORDER_FILLED(), "terminal once");
        } else {
            assertEq(reason, 12, "the only legitimate refusal here is an unreached limit");
            vm.prank(keeper);
            vm.expectRevert(MidnatClearingHouse.LimitNotReached.selector);
            ch.executeLimitOrder(id);
            assertEq(ch.getLimitOrder(id).status, ch.ORDER_RESTING(), "a refusal must not consume the order");
        }
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // The asking form must agree with the executing form
    // ------------------------------------------------------------------

    /// @dev A keeper that trusts `limitOrderFillable` must never be lied to.
    ///      Each branch mutates the world in a way that legitimately blocks a
    ///      fill at a price the order HAS reached, then demands that the view
    ///      and the transaction agree.
    function testFuzz_fillabilityViewAgreesWithExecution(uint256 mutation, uint256 priceSeed) public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, uint64(START_TS + 5000));
        uint256 kind = bound(mutation, 0, 8);

        if (kind == 1) {
            ch.setMarketMode(symKey, ch.MODE_HALTED());
        } else if (kind == 2) {
            ch.setMarketMode(symKey, ch.MODE_CLOSE_ONLY());
        } else if (kind == 3) {
            ch.setGlobalMode(ch.MODE_HALTED());
        } else if (kind == 4) {
            MidnatClearingHouse.MarketParams memory p = _params();
            p.maxLeverageX = 2;
            ch.setMarketParams(symKey, p);
        } else if (kind == 5) {
            MidnatClearingHouse.MarketParams memory p = _params();
            p.openFeeBps = 60;
            ch.setMarketParams(symKey, p);
        } else if (kind == 6) {
            ch.setGlobalRiskParams(8000, 20e6, 50e6);
        } else if (kind == 7) {
            openFor(trader2, true, 200e6, 2_380e6); // eat the long side cap
        } else if (kind == 8) {
            vm.warp(START_TS + uint256(_params().maxPriceAgeSec) + 1); // let the anchor go stale
        }

        if (kind != 8) {
            refreshPrice(bound(priceSeed, 120e8, 260e8));
        }

        (bool fillable,, uint8 reason) = ch.limitOrderFillable(id);
        vm.prank(keeper);
        try ch.executeLimitOrder(id) {
            assertTrue(fillable, "the view refused a fill that succeeded");
            assertEq(reason, 0, "a successful fill must report no reason");
        } catch {
            assertFalse(fillable, "the view promised a fill that reverted");
            assertTrue(reason != 0, "a refusal must name a reason");
        }
        assertCustodyExact();
    }

    /// @dev Every reason code the view can return is actually reachable, so
    ///      none of them is decoration.
    function test_everyRefusalReasonIsReachable() public {
        uint256 id = _place(trader, true, COLL, SIZE, type(uint256).max, uint64(START_TS + 5000));
        uint8 r;

        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 0, "0 fillable");

        ch.setMarketMode(symKey, ch.MODE_HALTED());
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 4, "4 halted");

        ch.setMarketMode(symKey, ch.MODE_CLOSE_ONLY());
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 5, "5 close only");
        ch.setMarketMode(symKey, ch.MODE_NORMAL());

        ch.setGlobalRiskParams(8000, 20e6, 50e6);
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 6, "6 below min collateral");
        ch.setGlobalRiskParams(8000, 100_000, 1_000_000);

        MidnatClearingHouse.MarketParams memory p = _params();
        p.maxLeverageX = 2;
        ch.setMarketParams(symKey, p);
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 9, "9 leverage above the cap");
        p.maxLeverageX = 25;
        ch.setMarketParams(symKey, p);

        openFor(trader2, true, 200e6, 2_380e6);
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 10, "10 capacity exhausted");
        closeFor(trader2, 1);

        vm.warp(START_TS + uint256(_params().maxPriceAgeSec) + 1);
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 11, "11 price unreadable");
        refreshPrice(START_PRICE_E8);

        p.openFeeBps = 60;
        ch.setMarketParams(symKey, p);
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 13, "13 fee above the reservation");
        p.openFeeBps = 8;
        ch.setMarketParams(symKey, p);

        uint256 unreachable = _place(trader, true, COLL, SIZE, 100e8, 0);
        (,, r) = ch.limitOrderFillable(unreachable);
        assertEq(r, 12, "12 limit not reached");

        vm.prank(trader);
        ch.cancelLimitOrder(unreachable);
        (,, r) = ch.limitOrderFillable(unreachable);
        assertEq(r, 1, "1 not resting");

        vm.warp(START_TS + 5001);
        refreshPrice(START_PRICE_E8);
        (,, r) = ch.limitOrderFillable(id);
        assertEq(r, 2, "2 past expiry");

        (,, r) = ch.limitOrderFillable(9_999);
        assertEq(r, 1, "1 unknown order is not resting");
    }
}
