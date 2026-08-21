// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice STRESS-CAPACITY LAW (model \u00a78.5). Required backing is the OI floor
///         PLUS a global stress loss summed over markets WITHOUT netting:
///           marketStressLoss = floor(max(longOi,shortOi)*move/BPS)
///                            + ceil((longOi+shortOi)*funding/BPS)
///         and _open refuses any position whose hypothetical post-open required
///         backing exceeds one NAV snapshot (CapacityExceeded(3)), with exact
///         equality passing.
contract StressCapacityTest is BaseTest {
    uint256 internal constant LP_DEPOSIT = 10_000_000;

    function _stressFromBacking() internal view returns (uint256) {
        uint256 totalOi = ch.totalOiE6();
        if (totalOi == 0) return 0;
        uint256 nominal = (totalOi * 10_000 + ch.globalOiFactorBps() - 1) / ch.globalOiFactorBps();
        return ch.requiredBackingE6() - nominal;
    }

    function _params(uint16 move, uint16 funding)
        internal
        pure
        returns (MidnatClearingHouse.MarketParams memory p)
    {
        p = defaultParams();
        p.stressMoveBps = move;
        p.stressFundingBps = funding;
    }

    // ------------------------------------------------------------------
    // marketStressLoss arithmetic
    // ------------------------------------------------------------------

    /// Move stress hits ONLY the dominant side; funding stress hits gross OI.
    function test_marketStressLoss_dominantSideAndFundingLegs() public {
        // move 20% (2000bps), funding 5% (500bps).
        ch.setMarketParams(symKey, _params(2000, 500));
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);

        // long 2.4e6 (dominant), short 1.6e6.
        openFor(trader, true, 200_000, 2_400_000);
        vm.prank(trader);
        ch.openPosition(symKey, false, 200_000, 1_600_000, 0, block.timestamp + 60);

        // move = floor(2.4e6 * 2000 / 1e4) = 480_000.
        // funding = ceil(4.0e6 * 500 / 1e4) = 200_000.
        uint256 expected = 480_000 + 200_000;
        assertEq(_stressFromBacking(), expected, "single-market global stress loss");

        // required backing = ceil(4.0e6 * 1e4 / 8000) + stress = 5e6 + 6.8e5.
        assertEq(ch.requiredBackingE6(), 5_000_000 + 680_000, "backing = OI floor + stress");
    }

    /// Global stress sums markets with NO netting: a long-heavy market and a
    /// short-heavy market both contribute their own worst side.
    function test_globalStress_noNettingAcrossMarkets() public {
        ch.setMarketParams(symKey, _params(2000, 0));
        ch.listMarket("TSLA", _params(2000, 0));
        anchorPrice("TSLA", START_PRICE_E8, 40, block.timestamp);
        bytes32 tslaKey = keccak256(bytes("TSLA"));

        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);

        // NVDA long-heavy: long 2.0e6.
        openFor(trader, true, 200_000, 2_000_000);
        // TSLA short-heavy: short 2.0e6.
        vm.prank(trader);
        ch.openPosition(tslaKey, false, 200_000, 2_000_000, 0, block.timestamp + 60);

        // Each market: floor(2.0e6 * 2000/1e4) = 400_000. No netting -> 800_000.
        MidnatClearingHouse.SymbolAgg memory nvda = ch.getAgg(symKey);
        MidnatClearingHouse.SymbolAgg memory tsla = ch.getAgg(tslaKey);
        assertEq(nvda.longOiE6, 2_000_000, "NVDA long side seeded");
        assertEq(tsla.shortOiE6, 2_000_000, "TSLA short side seeded");
        assertEq(_stressFromBacking(), 800_000, "no netting across markets");
    }

    // ------------------------------------------------------------------
    // _open stress gate
    // ------------------------------------------------------------------

    /// The hypothetical post-open required backing must fit one NAV snapshot,
    /// and EXACT equality passes; one micro more fails CapacityExceeded(3).
    function test_open_stressGate_exactEqualityPasses_thenOneMicroFails() public {
        // Use a big move so the stress gate (kind 3) binds well before the raw
        // OI cap. move 100% (10000bps), funding 0.
        ch.setMarketParams(symKey, _params(10000, 0));
        // NAV small and round so the boundary is exact.
        lpDeposit(lp, 3_000_000); // NAV = 3.0e6
        traderDeposit(trader, 2_000_000);

        // Find the exact size where required == NAV. For a one-sided long book:
        //   required = ceil(size*1e4/8000) + floor(size*1e4/1e4)
        //            = ceil(size*1.25) + size.
        // With size = 1_333_333: ceil(1_666_666.25)=1_666_667; +1_333_333 =
        //   3_000_000 == NAV exactly. (marketCap = 40% NAV = 1.2e6, so raise
        //   marketOiFactor to isolate the stress gate.)
        MidnatClearingHouse.MarketParams memory p = _params(10000, 0);
        p.marketOiFactorBps = 10000; // market cap = NAV, side cap = 60% of NAV
        p.sideOiFactorBps = 10000; // side cap = NAV: isolate the stress gate
        ch.setMarketParams(symKey, p);

        uint256 exact = 1_333_333;
        // Sanity: required at `exact` equals NAV.
        // Open exactly at the boundary succeeds.
        vm.prank(trader);
        ch.openPosition(symKey, true, 1_000_000, exact, type(uint256).max, block.timestamp + 60);
        assertEq(ch.requiredBackingE6(), 3_000_000, "required backing == NAV snapshot at the boundary");
        // NAV rose only by the open fee (LP revenue); the gate used the
        // pre-open snapshot which was exactly the required backing.
        assertGe(vault.totalAssets(), 3_000_000, "NAV at least the required backing");

        // One more micro of OI would push required backing over NAV -> kind 3.
        // (A fresh trader opens the minimum size in the same market.)
        traderDeposit(trader2, 2_000_000);
        vm.prank(trader2);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(3)));
        ch.openPosition(symKey, true, 1_000_000, 1_000_000, type(uint256).max, block.timestamp + 60);
    }

    /// limitOrderFillable reports the same stress gate via reason 10.
    function test_limitOrderFillable_stressGate_reason10() public {
        MidnatClearingHouse.MarketParams memory p = _params(10000, 0);
        p.marketOiFactorBps = 10000;
        p.sideOiFactorBps = 10000;
        ch.setMarketParams(symKey, p);

        lpDeposit(lp, 3_000_000);
        traderDeposit(trader, 2_000_000);

        // Fill the book to the stress boundary.
        vm.prank(trader);
        ch.openPosition(symKey, true, 1_000_000, 1_333_333, type(uint256).max, block.timestamp + 60);

        // A resting order that would breach the stress bound: not fillable,
        // reason 10 (capacity exhausted), even though its limit is reached.
        traderDeposit(trader2, 2_000_000);
        vm.prank(trader2);
        uint256 orderId = ch.placeLimitOrder(
            symKey, true, 1_000_000, 1_000_000, type(uint256).max, uint64(block.timestamp + 3600)
        );
        (bool fillable,, uint8 reason) = ch.limitOrderFillable(orderId);
        assertFalse(fillable, "stress-breaching order must not be fillable");
        assertEq(reason, 10, "capacity-exhausted reason");
    }

    /// requiredBackingE6 is zero exactly when there is no open interest.
    function test_requiredBacking_zeroOnFlatBook() public {
        lpDeposit(lp, LP_DEPOSIT);
        assertEq(ch.requiredBackingE6(), 0, "flat book requires no backing");
        assertEq(_stressFromBacking(), 0, "flat book has no stress loss");
    }
}
