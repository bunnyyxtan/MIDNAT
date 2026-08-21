// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Oracle quality law: price must be non-zero, confident, fresh and
///         not from the future - otherwise every price-dependent flow
///         REFUSES (never a fallback, never a guess). Share pricing follows
///         the same law whenever trader exposure exists; a flat book never
///         consults oracles at all.
contract OracleAttacksTest is BaseTest {
    uint256 internal constant LP_DEPOSIT = 10_000_000;

    function test_confidenceGate_refusesEverywhere_thenRecovers() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        // Post a technically-valid but low-quality report (conf 501 > 500).
        vm.warp(block.timestamp + 10);
        anchorPrice(SYM, START_PRICE_E8, 501, block.timestamp);

        // Trading refuses.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.BadConfidence.selector);
        ch.openPosition(symKey, true, 100_000, 1_000_000, type(uint256).max, block.timestamp + 60);
        vm.expectRevert(MidnatClearingHouse.BadConfidence.selector);
        ch.markPriceE8(symKey);

        // Share pricing refuses too: NAV cannot be computed from a
        // low-quality mark while trader exposure exists.
        vm.expectRevert(MidnatClearingHouse.BadConfidence.selector);
        vault.totalAssets();
        vm.expectRevert(MidnatClearingHouse.BadConfidence.selector);
        vault.maxWithdraw(lp);

        // Quality restored: everything resumes.
        vm.warp(block.timestamp + 1);
        anchorPrice(SYM, START_PRICE_E8, 40, block.timestamp);
        assertEq(ch.markPriceE8(symKey), START_PRICE_E8);
        assertGt(vault.totalAssets(), 0);
    }

    function test_futureTimestamp_beyondSkew_refused() public {
        // Anchor a report normally, then warp the chain BACK so the report
        // sits 120s in the future relative to block time (skew cap is 60s).
        anchorPrice(SYM, START_PRICE_E8, 40, block.timestamp);
        vm.warp(block.timestamp - 120);

        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        ch.markPriceE8(symKey);
    }

    function test_unanchoredMarket_zeroPrice_refused() public {
        ch.listMarket("GHOST", defaultParams());
        bytes32 ghostKey = keccak256(bytes("GHOST"));

        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);

        vm.expectRevert(MidnatClearingHouse.ZeroPrice.selector);
        ch.markPriceE8(ghostKey);

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.ZeroPrice.selector);
        ch.openPosition(ghostKey, true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp + 60);
    }

    /// THE stale-NAV law, both halves:
    ///  (a) flat book: staleness is irrelevant to LP flows - the liability
    ///      loop skips flat symbols, so oracles are never consulted;
    ///  (b) trader exposure open: stale mark makes NAV unknowable, so ALL
    ///      share flows refuse until freshness returns (pricing shares on a
    ///      stale mark would be the classic 4626 oracle-lag exploit).
    function test_staleNav_flatBookUnaffected_openOiRefuses() public {
        // (a) Flat book, stale anchor: full LP cycle works.
        vm.warp(block.timestamp + 10_000); // anchor from setUp is long stale
        uint256 shares = lpDeposit(lp, LP_DEPOSIT);
        assertEq(vault.maxWithdraw(lp), LP_DEPOSIT);
        vm.prank(lp);
        vault.redeem(shares, lp, lp);
        assertEq(usdt0.balanceOf(lp), LP_DEPOSIT);

        // (b) Open exposure, then let the anchor go stale.
        refreshPrice(START_PRICE_E8);
        shares = lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        vm.warp(block.timestamp + 121); // maxPriceAgeSec = 120

        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.totalAssets();
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.maxRedeem(lp);
        vm.prank(lp);
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.withdraw(1_000_000, lp, lp);

        usdt0.mint(lp2, 1_000_000);
        vm.startPrank(lp2);
        usdt0.approve(address(vault), 1_000_000);
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.deposit(1_000_000, lp2);
        vm.stopPrank();

        // Freshness restored: flows resume.
        refreshPrice(START_PRICE_E8);
        assertGt(vault.maxWithdraw(lp), 0);
    }

    /// The anchor keying law: listed symbol strings key reports 1:1; a
    /// report for one symbol can never move another market.
    function test_reportIsolation_bySymbolKey() public {
        ch.listMarket("TSLA", defaultParams());
        anchorPrice("TSLA", 250e8, 40, block.timestamp);

        assertEq(ch.markPriceE8(keccak256(bytes("TSLA"))), 250e8);
        assertEq(ch.markPriceE8(symKey), START_PRICE_E8, "NVDA untouched by TSLA report");
    }
}
