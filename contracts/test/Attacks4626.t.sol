// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {MidnatVault} from "../src/MidnatVault.sol";
import {BaseTest} from "./Base.t.sol";

/// @notice Share-accounting attacks against the LP vault, and the one case
///         where the vault cannot honour a payout in full.
///
///         Every number below is a hand vector: the point is not that the
///         code runs, it is that the exact micro-unit outcome is the one the
///         economic model predicts.
contract Attacks4626Test is BaseTest {
    address internal attacker;

    function setUp() public override {
        super.setUp();
        attacker = makeAddr("attacker");
    }

    function _donate(address from, uint256 amount) internal {
        usdt0.mint(from, amount);
        vm.prank(from);
        usdt0.transfer(address(vault), amount);
    }

    // ==================================================================
    // Inflation / first-depositor attack
    // ==================================================================

    /// The classic 4626 attack: be first, mint 1 wei of shares, donate a
    /// large amount to inflate the share price, then let a victim deposit
    /// and round down to (almost) nothing.
    ///
    /// The 6-decimal virtual-share offset makes the attack self-punishing:
    /// the attacker forfeits ~half the donation to the virtual shares and
    /// the victim loses 2 micro units - dust, not their deposit.
    function test_inflationAttack_isUnprofitable_victimLosesDust() public {
        // 1. Attacker seeds the vault with the smallest possible deposit.
        usdt0.mint(attacker, 1);
        vm.startPrank(attacker);
        usdt0.approve(address(vault), 1);
        uint256 attackerShares = vault.deposit(1, attacker);
        vm.stopPrank();
        assertEq(attackerShares, 1e6, "virtual offset: 1 micro buys 1e6 shares");

        // 2. Attacker donates 10 units directly to inflate the share price.
        _donate(attacker, 10_000_000);
        assertEq(vault.totalAssets(), 10_000_001);

        // 3. Victim deposits 10 units at the inflated price.
        uint256 victimShares = lpDeposit(lp, 10_000_000);
        assertEq(victimShares, 1_999_999, "victim still mints ~2e6 shares, not zero");

        // 4. Attacker exits: recovers roughly half of what they put in.
        vm.prank(attacker);
        uint256 attackerOut = vault.redeem(attackerShares, attacker, attacker);
        assertEq(attackerOut, 5_000_001, "attacker recovers 5_000_001 of 10_000_001 spent");
        assertLt(attackerOut, 10_000_001, "attack is strictly loss-making");
        assertEq(10_000_001 - attackerOut, 5_000_000, "attacker burns 5 units to grief");

        // 5. Victim exits: loses 2 micro units, not their principal.
        vm.prank(lp);
        uint256 victimOut = vault.redeem(victimShares, lp, lp);
        assertEq(victimOut, 9_999_998, "victim redeems 9_999_998 of 10_000_000");
        assertLe(10_000_000 - victimOut, 3, "victim loss bounded at dust");
    }

    /// A donation with an LP already in the vault is a pure gift: it raises
    /// NAV, so the sitting LP redeems more than they deposited. No share is
    /// minted for the donor.
    function test_donation_isWindfallForSittingLps() public {
        uint256 shares = lpDeposit(lp, 10_000_000);
        _donate(attacker, 5_000_000);

        assertEq(vault.totalAssets(), 15_000_000);
        assertEq(vault.balanceOf(attacker), 0, "donation mints no shares");

        vm.prank(lp);
        uint256 out = vault.redeem(shares, lp, lp);
        assertEq(out, 14_999_999, "sitting LP captures the donation (1 micro to virtual shares)");
        assertLe(15_000_000 - out, 1, "rounding favours the vault by at most 1 micro");
    }

    // ==================================================================
    // Vault depletion: the payout the vault cannot fund
    // ==================================================================

    /// A single trader at maximum capacity wins more than the entire vault
    /// holds, with no other position open to recover from. The vault must
    /// NOT revert - reverting would freeze the position forever. It pays
    /// everything it has, the remainder becomes a senior claim that stays on
    /// the books, and custody stays exact throughout.
    function test_vaultDepletion_paysWhatItHas_defersTheRest() public {
        uint256 lpShares = lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 200_000);

        // Side cap binds exactly: 60% of (40% of 10 units) = 2.4 units.
        uint256 id = openFor(trader, true, 100_000, 2_400_000);
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(p.unitsE6, 13_297, "units at 24x against the capacity ceiling");
        assertEq(ch.availableE6(trader), 98_080, "200_000 - 100_000 collateral - 1_920 open fee");
        assertEq(usdt0.balanceOf(address(vault)), 10_001_920, "vault holds LP capital + open fee");

        // NVDA 180 -> 1100: a 6x move the vault cannot cover.
        vm.warp(START_TS + 60);
        refreshPrice(1100e8);

        vm.expectEmit(true, true, false, true, address(ch));
        emit MidnatClearingHouse.PayoutDeferred(id, trader, 2_183_367);
        closeFor(trader, id);

        // The trader is credited only what actually arrived; the rest is
        // recorded as owed, not written off.
        assertEq(ch.availableE6(trader), 10_200_000, "98_080 + 10_101_920 actually funded");
        assertEq(ch.unpaidClaimE6(trader), 2_183_367, "remainder is a claim, not a loss");
        assertEq(ch.totalUnpaidClaimE6(), 2_183_367);
        assertEq(usdt0.balanceOf(address(vault)), 0, "vault paid down to zero");
        assertCustodyExact();

        // Nothing to collect from: the claim survives the failed attempt.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.NoVaultCash.selector);
        ch.claimDeferredPayout();
        assertEq(ch.unpaidClaimE6(trader), 2_183_367, "an uncollectable claim is never cleared");

        // The vault is dead: zero NAV with shares outstanding, and the debt
        // it owes keeps NAV at zero even if cash trickled back below it.
        assertEq(vault.totalAssets(), 0);
        assertTrue(vault.isInsolvent(), "zero NAV with supply outstanding");
        assertEq(vault.maxDeposit(lp), 0, "a dead vault stays dead: no rescue deposits");
        usdt0.mint(lp2, 1_000_000);
        vm.startPrank(lp2);
        usdt0.approve(address(vault), 1_000_000);
        // The 4626 limit fires first (maxDeposit == 0); the vault's own
        // VaultInsolvent guard sits behind it as defence in depth.
        vm.expectRevert(
            abi.encodeWithSignature("ERC4626ExceededMaxDeposit(address,uint256,uint256)", lp2, 1_000_000, 0)
        );
        vault.deposit(1_000_000, lp2);
        vm.stopPrank();

        // The LP exits with nothing, but exits: shares are never stranded.
        vm.prank(lp);
        uint256 lpOut = vault.redeem(lpShares, lp, lp);
        assertEq(lpOut, 0, "LP loses the whole position - the loss is real, not hidden");
        assertEq(vault.balanceOf(lp), 0, "shares burned; no zombie claim");

        // Trader withdraws the funded amount; system conserves tokens.
        vm.prank(trader);
        ch.withdraw(10_200_000);
        assertEq(usdt0.balanceOf(address(ch)), 0);
        assertEq(usdt0.balanceOf(trader), 10_200_000, "all 10.2 units minted into the system");
        assertCustodyExact();

        // The claim OUTLIVES the vault's LPs: it is senior unsecured debt with
        // no offsetting position left to fund it, so it is contingent on cash
        // arriving later (model 13.9). When cash does arrive, it pays in full.
        assertEq(ch.unpaidClaimE6(trader), 2_183_367, "debt survives the LP wipeout");
        usdt0.mint(address(vault), 2_183_367);
        vm.prank(trader);
        assertEq(ch.claimDeferredPayout(), 2_183_367, "recapitalised vault settles the debt");
        assertEq(ch.totalUnpaidClaimE6(), 0);
        assertEq(ch.claimQueueHead(), ch.claimQueueLength(), "queue drained");
        assertCustodyExact();
    }

    /// Seniority holds among claimants too: the queue pays in CREATION order,
    /// not caller order. A junior claimant who calls first (and pays the gas)
    /// funds the senior claimant and waits their turn.
    function test_deferredClaims_payOldestFirst_notFirstCaller() public {
        ch.listMarket("TSLA", defaultParams());
        anchorPrice("TSLA", 300e8, 40, block.timestamp);
        bytes32 tslaKey = keccak256(bytes("TSLA"));

        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 200_000);
        traderDeposit(trader2, 200_000);

        uint256 idA = openFor(trader, true, 100_000, 2_400_000);
        vm.prank(trader2);
        uint256 idB = ch.openPosition(tslaKey, true, 100_000, 2_400_000, type(uint256).max, block.timestamp + 60);

        vm.warp(START_TS + 60);
        refreshPrice(1100e8);
        anchorPrice("TSLA", 1800e8, 40, block.timestamp);

        // A settles first and drains the vault; B settles into an empty one.
        closeFor(trader, idA);
        vm.prank(trader2);
        ch.closePosition(idB, 0, block.timestamp + 60);

        uint256 owedA = ch.unpaidClaimE6(trader);
        uint256 owedB = ch.unpaidClaimE6(trader2);
        assertGt(owedA, 0, "A is owed");
        assertGt(owedB, 0, "B is owed");
        assertEq(ch.claimQueueLength(), 2, "two entries, in settlement order");
        assertEq(ch.claimQueueAt(0).trader, trader, "A is senior");
        assertEq(ch.claimQueueAt(1).trader, trader2, "B is junior");

        // Cash arrives - one micro short of the senior claim.
        usdt0.mint(address(vault), owedA - 1);

        vm.prank(trader2);
        uint256 paidB = ch.claimDeferredPayout();
        assertEq(paidB, 0, "the junior caller waits their turn");
        assertEq(ch.unpaidClaimE6(trader), 1, "every micro went to the senior claim");
        assertEq(ch.unpaidClaimE6(trader2), owedB, "junior claim untouched");
        assertEq(ch.claimQueueHead(), 0, "head stays on the partly-paid senior entry");
        assertCustodyExact();

        // Enough for the rest: the queue advances and both are made whole.
        usdt0.mint(address(vault), 1 + owedB);
        assertEq(ch.processDeferredClaims(0), 1 + owedB, "permissionless sweep clears the queue");
        assertEq(ch.unpaidClaimE6(trader), 0);
        assertEq(ch.unpaidClaimE6(trader2), 0);
        assertEq(ch.totalUnpaidClaimE6(), 0);
        assertEq(ch.claimQueueHead(), 2, "queue fully drained");
        assertEq(usdt0.balanceOf(address(vault)), 0, "no cash left reserved");
        assertCustodyExact();

        // Nothing owed, nothing to sweep: refused, not silently zero.
        vm.expectRevert(MidnatClearingHouse.NothingToClaim.selector);
        ch.processDeferredClaims(0);
    }

    /// The case a naive cash clamp gets wrong: the vault is short of CASH,
    /// not of value. A winner outruns the vault balance while a losing
    /// position - whose collateral refills the vault when it settles - is
    /// still open. Haircutting the winner here would hand solvent value to
    /// the LPs. The claim must survive, rank ahead of LP redemptions, and
    /// pay in full once the loser settles.
    function test_illiquidNotInsolvent_deferredClaimRanksAheadOfLps() public {
        uint256 minted = systemBalance();
        uint256 lpShares = lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 200_000);
        traderDeposit(trader2, 1_610_000); // collateral + the 1_280 open fee

        // Long 2.4 units at the side cap, short 1.6 units at 1x (the leverage
        // floor): together exactly the 4-unit market cap (40% of 10-unit NAV).
        uint256 idWin = openFor(trader, true, 100_000, 2_400_000);
        uint256 idLose = openFor(trader2, false, 1_600_000, 1_600_000);

        vm.warp(START_TS + 60);
        refreshPrice(1000e8); // 5.5x: the long wins more cash than the vault holds

        closeFor(trader, idWin);
        uint256 owed = ch.unpaidClaimE6(trader);
        assertGt(owed, 0, "the winner outran the vault's cash");
        assertEq(usdt0.balanceOf(address(vault)), 0, "vault paid every micro it had");
        assertCustodyExact();

        // Solvent, not dead: the open short is worth far more than the debt.
        assertFalse(vault.isInsolvent(), "unrealised loser value keeps NAV positive");

        // The short is bankrupt; its collateral is the vault's recovery.
        vm.prank(keeper);
        ch.liquidate(idLose);
        uint256 recovered = 1_600_000;
        assertEq(usdt0.balanceOf(address(vault)), recovered, "underwater estate pays no reward");

        // Seniority: the LP cannot touch cash a settled trader is owed.
        assertEq(vault.totalAssets(), recovered - owed, "NAV is net of the realized debt");
        assertEq(vault.freeLiquidity(), recovered - owed, "claim reserved out of LP liquidity");
        assertApproxEqAbs(vault.maxWithdraw(lp), recovered - owed, 1);

        // The claim pays in full: nothing was destroyed, only delayed.
        uint256 availBefore = ch.availableE6(trader);
        vm.prank(trader);
        uint256 paid = ch.claimDeferredPayout();
        assertEq(paid, owed, "paid in full");
        assertEq(ch.unpaidClaimE6(trader), 0);
        assertEq(ch.totalUnpaidClaimE6(), 0);
        assertEq(ch.availableE6(trader), availBefore + owed, "credited exactly the deferred amount");
        assertCustodyExact();

        // A cleared debt is refused, not silently paid twice.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.NothingToClaim.selector);
        ch.claimDeferredPayout();

        // Everyone exits; no tokens created or destroyed anywhere.
        // Read first: a view call inside the argument list would consume the
        // prank and send the withdrawal from the test contract.
        uint256 winnerBal = ch.availableE6(trader);
        uint256 loserBal = ch.availableE6(trader2);
        vm.prank(trader);
        ch.withdraw(winnerBal);
        vm.prank(trader2);
        ch.withdraw(loserBal);
        vm.prank(lp);
        vault.redeem(lpShares, lp, lp);
        assertEq(usdt0.balanceOf(address(ch)), 0, "clearing house fully unwound");
        assertEq(systemBalance(), minted + 11_810_000, "token conservation across the episode");
    }

    /// A win the vault CAN fund must not emit the depletion event or take a
    /// haircut - the clamp is a last resort, never a silent tax.
    function test_fundedWin_takesNoHaircut() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 200_000);
        uint256 id = openFor(trader, true, 100_000, 2_400_000);

        vm.warp(START_TS + 60);
        refreshPrice(190e8);

        vm.recordLogs();
        closeFor(trader, id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 deferred = keccak256("PayoutDeferred(uint256,address,uint256)");
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(logs[i].topics[0] != deferred, "a funded vault must never defer a payout");
        }

        // Full payout credited; vault funded it out of NAV.
        assertGt(ch.availableE6(trader), 200_000, "trader is up on the trade");
        assertLt(usdt0.balanceOf(address(vault)), 10_001_920, "vault paid the win from its own balance");
        assertCustodyExact();
    }
}
