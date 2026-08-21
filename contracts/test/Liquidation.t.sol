// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Canonical liquidation truth. ONE condition everywhere:
///         equity = collateral + pnl - funding; liquidate when
///         equity <= maintenance = ceil(size * mmBps / 1e4).
///         The displayed liquidationPriceE8 view must solve the SAME
///         condition: liquidatable exactly at the displayed price, not
///         liquidatable one E8 tick on the safe side.
contract LiquidationTest is BaseTest {
    uint256 internal constant LP_DEPOSIT = 10_000_000;
    uint256 internal constant COLL = 400_000; // 5x on size 2e6
    uint256 internal constant SIZE = 2_000_000;
    uint256 internal constant MM = 20_000; // ceil(2e6 * 100 / 1e4)
    uint256 internal constant PERCENTAGE_LIQ_FEE = 4_000; // ceil(2e6 * 20 / 1e4)
    uint256 internal constant LIQ_REWARD = 10_000; // on-chain floor is above percentage fee

    function _openLong5x() internal returns (uint256 id) {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 1_000_000);
        id = openFor(trader, true, COLL, SIZE);
    }

    /// The displayed liquidation price IS the liquidation condition (long).
    function test_liqPrice_view_matchesCondition_long() public {
        uint256 id = _openLong5x();
        assertEq(ch.maintenanceMarginE6(id), MM);

        uint256 liqP = ch.liquidationPriceE8(id);
        assertGt(liqP, 0, "5x long must have a reachable liquidation price");

        // One tick above the displayed price: NOT liquidatable.
        vm.warp(block.timestamp + 10);
        refreshPrice(liqP + 1);
        assertGt(ch.equityE6(id), int256(MM), "equity above maintenance one tick above liq price");
        vm.expectRevert(MidnatClearingHouse.NotLiquidatable.selector);
        ch.liquidate(id);

        // Exactly at the displayed price: liquidatable.
        vm.warp(block.timestamp + 10);
        refreshPrice(liqP);
        assertLe(ch.equityE6(id), int256(MM), "equity at or below maintenance at liq price");

        int256 equity = ch.equityE6(id);
        assertEq(ch.MIN_LIQUIDATOR_REWARD_E6(), LIQ_REWARD);
        assertLt(PERCENTAGE_LIQ_FEE, LIQ_REWARD, "vector must exercise the reward floor");
        uint256 expectedPayout = equity > int256(LIQ_REWARD) ? uint256(equity) - LIQ_REWARD : 0;
        uint256 traderAvailBefore = ch.availableE6(trader);
        uint256 vaultBefore = usdt0.balanceOf(address(vault));
        uint256 liquidatorBefore = usdt0.balanceOf(trader2);

        // Permissionless: an unrelated address liquidates.
        vm.prank(trader2);
        ch.liquidate(id);

        // Settlement at pure mark, residual to trader, reward to liquidator.
        assertEq(ch.availableE6(trader) - traderAvailBefore, expectedPayout, "residual returns to trader");
        assertEq(
            usdt0.balanceOf(address(vault)) - vaultBefore,
            COLL - expectedPayout - LIQ_REWARD,
            "vault takes collateral net of payout and reward"
        );
        assertEq(usdt0.balanceOf(trader2) - liquidatorBefore, LIQ_REWARD, "liquidator receives the reward");
        assertEq(ch.totalOiE6(), 0);
        assertCustodyExact();

        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(uint8(p.status), ch.STATUS_LIQUIDATED());
    }

    /// Same law for shorts: liquidatable exactly at the displayed price,
    /// not one tick below it.
    function test_liqPrice_view_matchesCondition_short() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, false, COLL, SIZE);

        uint256 liqP = ch.liquidationPriceE8(id);
        assertGt(liqP, START_PRICE_E8, "short liquidates above entry");

        vm.warp(block.timestamp + 10);
        refreshPrice(liqP - 1);
        vm.expectRevert(MidnatClearingHouse.NotLiquidatable.selector);
        ch.liquidate(id);

        vm.warp(block.timestamp + 10);
        refreshPrice(liqP);
        vm.prank(trader2);
        ch.liquidate(id);

        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(uint8(p.status), ch.STATUS_LIQUIDATED());
        assertCustodyExact();
    }

    /// Funding alone must be able to push a position into liquidation, and
    /// the boundary must land exactly where the integer math says.
    ///
    /// Vector: 5x long, units 11_081, mark 180e8 -> pnl = -5_420 forever.
    /// Max funding rate +1250 milli-bps/h on size 2e6 = 250 micro/h.
    ///   at 1498h: owed = 374_500 -> equity = 20_080 > 20_000 (safe)
    ///   at 1499h: owed = 374_750 -> equity = 19_830 <= 20_000 (liquidatable)
    function test_liquidation_byFundingDrift_exactBoundary() public {
        uint256 id = _openLong5x();
        vm.prank(keeper);
        ch.setFundingRate(symKey, 1250);

        // Literal constant, NOT a cached block.timestamp: via-ir would
        // rematerialize a cached timestamp local across vm.warp.
        uint256 t0 = START_TS;

        vm.warp(t0 + 1498 hours);
        refreshPrice(START_PRICE_E8);
        assertEq(ch.fundingOwedE6(id), int256(374_500));
        assertEq(ch.equityE6(id), int256(20_080));
        vm.expectRevert(MidnatClearingHouse.NotLiquidatable.selector);
        ch.liquidate(id);

        vm.warp(t0 + 1499 hours);
        refreshPrice(START_PRICE_E8);
        assertEq(ch.fundingOwedE6(id), int256(374_750));
        assertEq(ch.equityE6(id), int256(19_830));
        ch.liquidate(id);

        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(uint8(p.status), ch.STATUS_LIQUIDATED());
        assertCustodyExact();
    }

    /// Deep gap: residual is negative, payout clamps to zero and the
    /// shortfall is absorbed explicitly - never silently.
    function test_liquidation_underwater_shortfallAbsorbed() public {
        uint256 id = _openLong5x();

        vm.warp(block.timestamp + 10);
        refreshPrice(140e8); // ~-22%: far through the liquidation price

        int256 equity = ch.equityE6(id);
        assertLt(equity, 0, "vector sanity: equity fully wiped");

        // An underwater estate pays no fee. A liquidation reward must never
        // increase bad debt or turn an LP into the keeper's payer.
        vm.expectEmit(true, false, false, true);
        emit MidnatClearingHouse.ShortfallAbsorbed(id, uint256(-equity));
        uint256 liquidatorBefore = usdt0.balanceOf(address(this));
        ch.liquidate(id);

        // Trader got nothing back and no reward was created from vault equity.
        assertEq(ch.availableE6(trader), 1_000_000 - COLL - 1_600, "no payout on underwater liquidation");
        assertEq(usdt0.balanceOf(address(this)) - liquidatorBefore, 0, "underwater estate paid a reward");
        assertCustodyExact();
    }

    /// A configured percentage fee above the floor is paid in full, so larger
    /// positions scale the keeper reward with the risk removed.
    function test_liquidationReward_scalesAboveFloor() public {
        MidnatClearingHouse.MarketParams memory params = defaultParams();
        params.liqFeeBps = 200;
        params.maintenanceMarginBps = 300;
        ch.setMarketParams(symKey, params);
        uint256 id = _openLong5x();

        uint256 liqP = ch.liquidationPriceE8(id);
        vm.warp(block.timestamp + 10);
        refreshPrice(liqP);

        uint256 expectedReward = 40_000;
        assertGt(expectedReward, ch.MIN_LIQUIDATOR_REWARD_E6());
        uint256 before = usdt0.balanceOf(trader2);
        vm.prank(trader2);
        ch.liquidate(id);
        assertEq(usdt0.balanceOf(trader2) - before, expectedReward, "percentage reward not paid");
        assertCustodyExact();
    }

    /// Stale oracle refuses EVERYTHING price-dependent: open, close AND
    /// liquidate (model law: never act on unknowable truth).
    function test_staleOracle_refusesOpenCloseAndLiquidate() public {
        uint256 id = _openLong5x();

        vm.warp(block.timestamp + 121); // maxPriceAgeSec = 120

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        ch.openPosition(symKey, true, COLL, SIZE, type(uint256).max, block.timestamp + 60);

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        ch.closePosition(id, 0, block.timestamp + 60);

        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        ch.liquidate(id);

        // Freshness restored -> flows resume.
        refreshPrice(START_PRICE_E8);
        vm.prank(trader);
        ch.closePosition(id, 0, block.timestamp + 60);
        assertEq(ch.totalOiE6(), 0);
        assertCustodyExact();
    }

    /// A healthy position must never be liquidatable.
    function test_healthyPosition_notLiquidatable() public {
        uint256 id = _openLong5x();
        vm.expectRevert(MidnatClearingHouse.NotLiquidatable.selector);
        ch.liquidate(id);
    }
}
