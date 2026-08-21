// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatVault} from "../src/MidnatVault.sol";

/// @notice OWNER-MANDATED P1/P2 RELEASE GATE: NO-ACTIVITY FULL REDEMPTION.
///
///         Vault starts at 0 assets / 0 shares. One LP deposits an exact,
///         known amount of canonical collateral. With no trades, no funding,
///         no fees, no donations and no liabilities:
///           - the LP owns the corresponding shares;
///           - maxRedeem(lp) permits the full share balance;
///           - maxWithdraw(lp) equals the full redeemable underlying;
///           - redeeming all shares returns the full deposit exactly
///             (rounding here is provably zero, not just "small");
///           - no undocumented fee or deduction exists;
///           - afterwards totalSupply == 0, vault assets == 0, trader
///             liabilities == 0, reserved risk capital == 0, and the
///             unexplained token delta == 0.
///
///         Run at the actual canonical collateral decimals (6).
contract VaultRedemptionGateTest is BaseTest {
    uint256 internal constant DEPOSIT = 10_000_000; // exactly 10.000000 units

    function _assertFullyUnwound() internal view {
        assertEq(vault.totalSupply(), 0, "share supply must be zero");
        assertEq(vault.totalAssets(), 0, "vault economic assets must be zero");
        assertEq(usdt0.balanceOf(address(vault)), 0, "vault token balance must be zero");
        assertEq(ch.netTraderPnlMinusFundingE6(), 0, "trader liabilities must be zero");
        assertEq(ch.requiredBackingE6(), 0, "reserved risk capital must be zero");
        assertEq(ch.totalOiE6(), 0, "open interest must be zero");
    }

    /// GATE SCENARIO 1: deposit then redeem immediately.
    function test_gate_depositThenRedeemImmediately_exactRoundTrip() public {
        assertEq(vault.totalSupply(), 0);
        assertEq(vault.totalAssets(), 0);

        uint256 shares = lpDeposit(lp, DEPOSIT);

        // Shares correspond to the deposit: they redeem back to it in full.
        assertEq(vault.balanceOf(lp), shares, "LP owns the minted shares");
        assertGt(shares, 0);
        assertEq(vault.convertToAssets(shares), DEPOSIT, "shares correspond to full deposit");

        // Full share balance is redeemable and maps to the full underlying.
        assertEq(vault.maxRedeem(lp), shares, "maxRedeem must allow the full share balance");
        assertEq(vault.maxWithdraw(lp), DEPOSIT, "maxWithdraw must equal the full deposit");
        assertEq(vault.previewRedeem(shares), DEPOSIT, "previewRedeem must equal the full deposit");

        // Redeem everything.
        vm.prank(lp);
        uint256 assetsOut = vault.redeem(shares, lp, lp);

        assertEq(assetsOut, DEPOSIT, "redemption must return the full deposit");
        assertEq(usdt0.balanceOf(lp), DEPOSIT, "no undocumented fee or deduction");
        _assertFullyUnwound();
    }

    /// GATE SCENARIO 2: deposit, wait (time passes, nothing happens), redeem.
    function test_gate_depositWaitThenRedeem_noTimeLeakage() public {
        uint256 shares = lpDeposit(lp, DEPOSIT);

        vm.warp(block.timestamp + 30 days);

        assertEq(vault.maxRedeem(lp), shares);
        assertEq(vault.maxWithdraw(lp), DEPOSIT);

        vm.prank(lp);
        uint256 assetsOut = vault.redeem(shares, lp, lp);

        assertEq(assetsOut, DEPOSIT, "time alone must not change the redemption value");
        assertEq(usdt0.balanceOf(lp), DEPOSIT);
        _assertFullyUnwound();
    }

    /// GATE SCENARIO 3a: two LPs exit proportionally, second-in first-out.
    function test_gate_twoLps_proportionalExit_lifo() public {
        uint256 sharesA = lpDeposit(lp, DEPOSIT); // 10
        uint256 sharesB = lpDeposit(lp2, 5_000_000); // 5

        vm.prank(lp2);
        uint256 outB = vault.redeem(sharesB, lp2, lp2);
        assertEq(outB, 5_000_000, "LP2 exits with exactly its deposit");

        vm.prank(lp);
        uint256 outA = vault.redeem(sharesA, lp, lp);
        assertEq(outA, DEPOSIT, "LP1 exits with exactly its deposit");

        _assertFullyUnwound();
    }

    /// GATE SCENARIO 3b: two LPs exit proportionally, first-in first-out.
    function test_gate_twoLps_proportionalExit_fifo() public {
        uint256 sharesA = lpDeposit(lp, DEPOSIT);
        uint256 sharesB = lpDeposit(lp2, 5_000_000);

        vm.prank(lp);
        uint256 outA = vault.redeem(sharesA, lp, lp);
        assertEq(outA, DEPOSIT, "LP1 exits with exactly its deposit");

        vm.prank(lp2);
        uint256 outB = vault.redeem(sharesB, lp2, lp2);
        assertEq(outB, 5_000_000, "LP2 exits with exactly its deposit");

        _assertFullyUnwound();
    }

    /// GATE SCENARIO 4: withdrawal constrained while trader liabilities are
    /// open; capital withdrawable again once liabilities disappear.
    function test_gate_withdrawalConstrainedByOpenOi_thenFreedByClose() public {
        uint256 shares = lpDeposit(lp, DEPOSIT);
        traderDeposit(trader, 2_000_000);

        // Trader opens 2.000000 notional at 2x: totalOi = 2e6.
        uint256 id = openFor(trader, true, 1_000_000, 2_000_000);

        // Required backing = ceil(2e6 * 1e4 / 8000) + stress loss.
        // Stress = floor(max(long,short)*stressMoveBps/BPS) = floor(2e6*1000/1e4)
        // = 2e5 (funding stress off in the default fixture). So 2.5e6 + 2e5.
        assertEq(ch.requiredBackingE6(), 2_500_000 + 200_000);
        uint256 maxW = vault.maxWithdraw(lp);
        assertLt(maxW, DEPOSIT, "open OI must constrain LP withdrawal");
        assertGt(maxW, 0, "free capital above the backing floor stays withdrawable");

        // Withdrawing more than the constrained maximum must revert.
        uint256 tooMuch = maxW + 1;
        vm.prank(lp);
        vm.expectRevert();
        vault.withdraw(tooMuch, lp, lp);

        // Trader closes: liabilities disappear, full capital (plus trading
        // revenue) becomes withdrawable again.
        closeFor(trader, id);
        assertEq(ch.totalOiE6(), 0);
        assertEq(ch.requiredBackingE6(), 0);

        uint256 maxRedeemAfter = vault.maxRedeem(lp);
        assertEq(maxRedeemAfter, shares, "full share balance redeemable after liabilities clear");

        vm.prank(lp);
        uint256 outA = vault.redeem(shares, lp, lp);
        assertGe(outA, DEPOSIT, "LP must recover at least the deposit (trader paid fees + spread)");

        // Vault fully unwound except for at most 1 micro-unit of documented
        // share-math rounding dust (non-zero activity case).
        assertEq(vault.totalSupply(), 0);
        assertLe(usdt0.balanceOf(address(vault)), 1, "at most 1 micro-unit rounding dust");
    }

    /// GATE ADDENDUM: the interface's own exit path strands nothing.
    ///
    /// The app withdraws by ASSETS and takes its maximum from maxWithdraw(),
    /// never by shares from maxRedeem(). Those are different functions, and a
    /// floor-then-ceil round trip through them could in principle leave an LP
    /// holding shares they can never name an amount for. This proves it does
    /// not: after withdrawing the reported maximum, either no shares remain or
    /// what remains converts to nothing, both before and after real activity
    /// has moved the share price off 1.00.
    function test_gate_withdrawByMaxAssets_strandsNoValue() public {
        // Clean vault: the asset-denominated path must be exact.
        lpDeposit(lp, DEPOSIT);
        uint256 maxAssets = vault.maxWithdraw(lp);
        assertEq(maxAssets, DEPOSIT, "clean vault reports the whole deposit");

        vm.prank(lp);
        vault.withdraw(maxAssets, lp, lp);

        assertEq(vault.balanceOf(lp), 0, "withdrawing the maximum burns every share");
        assertEq(usdt0.balanceOf(lp), DEPOSIT, "no undocumented deduction on the asset path");
        _assertFullyUnwound();

        // Same path once trading has moved the share price: shares are no
        // longer 1:1 with assets, which is where rounding could strand value.
        lpDeposit(lp, DEPOSIT);
        traderDeposit(trader, 2_000_000);
        uint256 id = openFor(trader, true, 1_000_000, 2_000_000);
        closeFor(trader, id);

        uint256 maxAfter = vault.maxWithdraw(lp);
        assertGt(maxAfter, 0, "capital is withdrawable once liabilities clear");

        vm.prank(lp);
        vault.withdraw(maxAfter, lp, lp);

        uint256 dustShares = vault.balanceOf(lp);
        // Whatever survives the round trip must be worth nothing: an LP is
        // never left with shares that hold value they cannot ask for.
        assertEq(vault.convertToAssets(dustShares), 0, "no residual share holds value");
        assertEq(vault.maxWithdraw(lp), 0, "nothing further is claimable");
    }

    /// GATE ADDENDUM: deposits into an empty-but-live vault keep exactness.
    function test_gate_sequentialSoloCycles_stayExact() public {
        for (uint256 i = 0; i < 3; i++) {
            uint256 shares = lpDeposit(lp, DEPOSIT);
            vm.prank(lp);
            uint256 outA = vault.redeem(shares, lp, lp);
            assertEq(outA, DEPOSIT, "every clean cycle returns the exact deposit");
            _assertFullyUnwound();
        }
    }
}
