// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Settlement finality under fuzzed states: a position settles at
///         MOST once. Whatever random price/time path leads into the first
///         settlement, the second attempt on that id - by any route - reverts
///         PositionNotOpen. This attacks the directive's settlement property
///         (a double-spend of a single position's collateral) across the
///         whole reachable state space, not one hand vector.
contract FuzzSettlementTest is BaseTest {
    function setUp() public override {
        super.setUp();
        lpDeposit(lp, 50_000_000);
        traderDeposit(trader, 20_000_000);
    }

    /// Open, then drive price by a fuzzed delta, then close. Every follow-up
    /// settlement route (close, liquidate) must revert: the position is gone.
    function testFuzz_closeThenAnyRouteReverts(bool isLong, uint256 collSeed, uint256 levSeed, int256 moveBps)
        public
    {
        // NAV is 50M; side cap = 50M * 40% * 60% = 12M. Keep size well under
        // so the open always lands and the test exercises settlement finality,
        // not the capacity gate.
        uint256 coll = bound(collSeed, 1_000_000, 1_000_000);
        uint256 lev = bound(levSeed, 2, 8);
        uint256 id = openFor(trader, isLong, coll, coll * lev);

        // Fresh mark at a fuzzed nearby price so the close path is priceable
        // and the state entering settlement is randomised.
        int256 bps = bound(moveBps, -1500, 1500);
        uint256 np = _movedPrice(bps);
        vm.warp(START_TS + 30);
        refreshPrice(np);

        closeFor(trader, id);
        assertEq(ch.getPosition(id).status, ch.STATUS_CLOSED());

        // Double close.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.closePosition(id, isLong ? 0 : type(uint256).max, block.timestamp + 60);

        // Liquidate-after-close.
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.liquidate(id);

        // View accessors that require an open position must also refuse.
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.equityE6(id);
    }

    /// Open a high-leverage position, crash it into liquidation via a fuzzed
    /// adverse move large enough to breach maintenance, liquidate, then prove
    /// no route can settle it again (close-after-liquidate, double-liquidate).
    function testFuzz_liquidateThenAnyRouteReverts(bool isLong, uint256 collSeed, uint256 crashSeed) public {
        // Side cap 12M; 20x on <=600k collateral keeps size <= 12M.
        uint256 coll = bound(collSeed, 300_000, 500_000);
        // 20x leverage: a ~5% adverse move wipes equity below the 1% MM.
        uint256 id = openFor(trader, isLong, coll, coll * 20);

        // Adverse move: down for longs, up for shorts. 8%..40% guarantees a
        // breach regardless of the fuzzed magnitude within the band.
        uint256 pct = bound(crashSeed, 8, 40);
        uint256 np = isLong
            ? (START_PRICE_E8 * (100 - pct)) / 100
            : (START_PRICE_E8 * (100 + pct)) / 100;
        vm.warp(START_TS + 20);
        refreshPrice(np);

        vm.prank(keeper);
        ch.liquidate(id);
        assertEq(ch.getPosition(id).status, ch.STATUS_LIQUIDATED());

        // Double liquidate.
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.liquidate(id);

        // Close-after-liquidate.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.closePosition(id, isLong ? 0 : type(uint256).max, block.timestamp + 60);
    }

    /// A never-opened id is not settleable by any route: the settlement
    /// surface is closed to phantom positions across the whole id space.
    function testFuzz_phantomIdNeverSettles(uint256 idSeed) public {
        uint256 id = bound(idSeed, ch.nextPositionId(), type(uint128).max);
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.closePosition(id, type(uint256).max, block.timestamp + 60);

        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.liquidate(id);
    }

    function _movedPrice(int256 bps) internal pure returns (uint256) {
        int256 delta = (int256(START_PRICE_E8) * bps) / int256(BPS);
        int256 np = int256(START_PRICE_E8) + delta;
        if (np < int256(1e8)) np = int256(1e8);
        return uint256(np);
    }
}
