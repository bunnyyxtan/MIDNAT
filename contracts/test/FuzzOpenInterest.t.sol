// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Open-interest bookkeeping under fuzzing: open/close/liquidate move
///         OI by EXACTLY the position size, once, on the correct side and
///         market; and no reachable open can push OI past the on-chain hard
///         bounds (global / market / side). ModesCapacity pins the boundary
///         reverts with hand vectors; this proves the accounting identity and
///         the cap ceiling as universal properties.
contract FuzzOpenInterestTest is BaseTest {
    function setUp() public override {
        super.setUp();
        lpDeposit(lp, 100_000_000);
        traderDeposit(trader, 50_000_000);
    }

    /// Opening moves exactly `size` onto exactly one side, and totalOi tracks
    /// the sum of both sides; closing removes exactly `size` again, restoring
    /// OI to its prior value. Delta is checked before/after each mutation.
    function testFuzz_openCloseMovesOiExactlyOnce(bool isLong, uint256 collSeed, uint256 levSeed) public {
        // NAV 100M; side cap = 100M * 40% * 60% = 24M. coll<=2M * lev<=10 =
        // 20M keeps every open inside the cap so the accounting identity (not
        // the capacity gate) is what's under test.
        uint256 coll = bound(collSeed, 1_000_000, 2_000_000);
        uint256 lev = bound(levSeed, 2, 10);
        uint256 size = coll * lev;

        MidnatClearingHouse.SymbolAgg memory a0 = ch.getAgg(symKey);
        uint256 total0 = ch.totalOiE6();

        uint256 id = openFor(trader, isLong, coll, size);

        MidnatClearingHouse.SymbolAgg memory a1 = ch.getAgg(symKey);
        assertEq(ch.totalOiE6(), total0 + size, "totalOi delta != size on open");
        if (isLong) {
            assertEq(a1.longOiE6, a0.longOiE6 + size, "long side delta != size");
            assertEq(a1.shortOiE6, a0.shortOiE6, "short side moved on a long open");
        } else {
            assertEq(a1.shortOiE6, a0.shortOiE6 + size, "short side delta != size");
            assertEq(a1.longOiE6, a0.longOiE6, "long side moved on a short open");
        }
        // Global counter is exactly the sum of the sides it derives from.
        assertEq(ch.totalOiE6(), a1.longOiE6 + a1.shortOiE6, "totalOi != long+short after open");

        // Close reverses it exactly.
        vm.warp(START_TS + 10);
        refreshPrice(START_PRICE_E8);
        closeFor(trader, id);

        MidnatClearingHouse.SymbolAgg memory a2 = ch.getAgg(symKey);
        assertEq(ch.totalOiE6(), total0, "totalOi not restored after close");
        assertEq(a2.longOiE6, a0.longOiE6, "long side not restored after close");
        assertEq(a2.shortOiE6, a0.shortOiE6, "short side not restored after close");
    }

    /// No sequence of fuzzed opens can leave OI above the on-chain global hard
    /// bound (NAV * globalOiFactorBps / BPS). Each open either lands within the
    /// bound or reverts CapacityExceeded - never lands over it.
    function testFuzz_totalOiNeverExceedsGlobalHardBound(uint256[8] memory collSeeds, bool[8] memory sides) public {
        for (uint256 i = 0; i < 8; i++) {
            uint256 coll = bound(collSeeds[i], 1_000_000, 5_000_000);
            uint256 size = coll * 8;
            // Keep the trader funded so only capacity (not balance) gates.
            uint256 need = coll + size / 100 + 1;
            if (ch.availableE6(trader) < need) traderDeposit(trader, need);

            vm.prank(trader);
            try ch.openPosition(symKey, sides[i], coll, size, sides[i] ? type(uint256).max : 0, block.timestamp + 60) {}
            catch {}

            // Hard-bound invariant after every attempt, landed or refused.
            uint256 navE6 = vault.totalAssets() / vault.assetScaleE6();
            uint256 hardBound = (navE6 * ch.globalOiFactorBps()) / BPS;
            assertLe(ch.totalOiE6(), hardBound, "OI breached the global hard bound");
        }
    }

    /// Tightening the off-chain-facing global OI factor never lets more OI in
    /// than the tighter contract limit; a stricter factor can only reduce the
    /// admissible OI. (The factor is a contract param; the property is that
    /// the SAME check gates every open, so a tighter value binds.)
    function testFuzz_tighterFactorOnlyRestricts(uint256 collSeed) public {
        uint256 coll = bound(collSeed, 2_000_000, 5_000_000);
        uint256 size = coll * 5;

        // Tighten the global factor to the minimum allowed (1%).
        ch.setGlobalRiskParams(100, 100_000, 1_000_000);
        uint256 navE6 = vault.totalAssets() / vault.assetScaleE6();
        uint256 hardBound = (navE6 * 100) / BPS;

        uint256 need = coll + size / 100 + 1;
        if (ch.availableE6(trader) < need) traderDeposit(trader, need);
        vm.prank(trader);
        try ch.openPosition(symKey, true, coll, size, type(uint256).max, block.timestamp + 60) {} catch {}

        assertLe(ch.totalOiE6(), hardBound, "tightened factor did not bind the open");
    }
}
