// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {BaseTest} from "./Base.t.sol";
import {MidnatVault} from "../src/MidnatVault.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice ADVERSARIAL WITHDRAWAL-SOLVENCY SUITE.
///
///         VaultRedemptionGate proves the honest path (deposit, wait, redeem,
///         one position constrains withdrawal). This suite attacks the same
///         guard: it asks whether an LP can reach capital that is spoken for
///         by open interest, required risk capital, a senior deferred claim,
///         or a trader's unrealised profit - by walking the boundary, by
///         slicing, by switching to the redeem path, by moving shares to a
///         fresh account, or by exploiting a stale oracle.
///
///         The single enforcement point is MidnatVault._withdraw:
///             if (assets > freeLiquidity()) revert InsufficientFreeLiquidity();
///         with maxWithdraw/maxRedeem overridden to the same bound, where
///             freeLiquidity() = min(NAV - requiredBacking, held - claims)
///             NAV             = held - netTraderPnlMinusFunding - claims
///             requiredBacking = ceil(totalOi * BPS / globalOiFactorBps)
contract VaultWithdrawGuardTest is BaseTest {
    /// The advertised ceiling and the enforced ceiling must be the same
    /// number, not merely close: maxWithdraw is what the UI shows, _withdraw
    /// is what the chain allows, and a gap between them is either a lie to
    /// the LP or a hole in the floor.
    function test_advertisedLimitIsExactlyTheEnforcedLimit() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        // OI floor ceil(2e6*1e4/8000)=2.5e6 plus stress floor(2e6*1000/1e4)=2e5.
        assertEq(ch.requiredBackingE6(), 2_500_000 + 200_000, "2.0 OI reserves 2.5 + 0.2 stress");
        uint256 free = vault.freeLiquidity();
        uint256 maxW = vault.maxWithdraw(lp);
        assertEq(maxW, free, "advertised ceiling == free liquidity");
        assertEq(free, vault.totalAssets() - ch.requiredBackingE6(), "the binding term is the backing floor");

        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, maxW + 1, maxW));
        vault.withdraw(maxW + 1, lp, lp);

        vm.prank(lp);
        vault.withdraw(maxW, lp, lp);

        assertEq(vault.freeLiquidity(), 0, "the floor is now touched exactly");
        assertEq(vault.totalAssets(), ch.requiredBackingE6(), "risk capital is still fully backed");

        // Not one micro more, ever.
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, 1, 0));
        vault.withdraw(1, lp, lp);
    }

    /// A trader's unrealised profit is the vault's debt before it is anyone's
    /// cash. The LP must not be able to withdraw it, and the proof is not the
    /// arithmetic: it is that the winner still gets paid in full, with no
    /// deferred claim, immediately after the LP has taken the maximum.
    function test_unrealisedTraderProfit_isNotLpMoney_winnerStillPaidInFull() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 2_000_000);
        uint256 id = openFor(trader, true, 1_000_000, 2_000_000);

        uint256 freeFlat = vault.freeLiquidity();

        vm.warp(START_TS + 60);
        refreshPrice(200e8); // NVDA 180 -> 200: the trader is now in profit

        int256 liability = ch.netTraderPnlMinusFundingE6();
        assertGt(liability, 0, "trader profit is a vault liability");
        assertEq(
            vault.totalAssets(),
            usdt0.balanceOf(address(vault)) - uint256(liability),
            "NAV is tokens held net of the mark-to-market debt"
        );
        assertLt(vault.freeLiquidity(), freeFlat, "the winner's gain left LP withdrawable liquidity");

        uint256 maxW = vault.maxWithdraw(lp);
        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, maxW + 1, maxW));
        vault.withdraw(maxW + 1, lp, lp);

        vm.prank(lp);
        vault.withdraw(maxW, lp, lp); // LP takes every micro it is allowed

        uint256 availBefore = ch.availableE6(trader);
        closeFor(trader, id);

        assertEq(ch.unpaidClaimE6(trader), 0, "winner paid in cash: the LP could not reach it");
        assertGt(ch.availableE6(trader), availBefore + 1_000_000, "credited collateral plus the profit");
        assertCustodyExact();
    }

    /// The mirror case: a losing position makes NAV EXCEED the tokens held,
    /// because the loss is the vault's paper gain. That gain is not cash and
    /// not withdrawable - the ceiling stays at NAV minus required backing.
    function test_unrealisedTraderLoss_isPaperGain_notWithdrawableCash() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 3_000_000);
        openFor(trader, true, 2_000_000, 2_000_000);

        vm.warp(START_TS + 60);
        refreshPrice(150e8); // the trader is deeply underwater

        uint256 held = usdt0.balanceOf(address(vault));
        assertLt(ch.netTraderPnlMinusFundingE6(), 0, "trader loss is a vault receivable");
        assertGt(vault.totalAssets(), held, "NAV exceeds the tokens actually held");

        uint256 maxW = vault.maxWithdraw(lp);
        assertEq(maxW, vault.totalAssets() - ch.requiredBackingE6(), "ceiling is NAV net of required backing");
        assertLt(maxW, vault.totalAssets(), "the paper gain is never fully released");

        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, held, maxW));
        vault.withdraw(held, lp, lp);
    }

    /// The floor is a property of the vault, not of the holder. Moving shares
    /// to an address that has never interacted with the protocol must not
    /// reset anything.
    function test_shareTransferToFreshAccount_doesNotBypassTheFloor() public {
        uint256 shares = lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        address fresh = makeAddr("freshLp");
        vm.prank(lp);
        vault.transfer(fresh, shares);
        assertEq(vault.balanceOf(fresh), shares, "fresh account holds every share");
        assertEq(vault.maxWithdraw(lp), 0, "the old holder owns nothing");

        uint256 free = vault.freeLiquidity();
        assertEq(vault.maxWithdraw(fresh), free, "the same global ceiling applies to the new holder");

        bytes memory tooMuch =
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, fresh, free + 1, free);
        vm.prank(fresh);
        vm.expectRevert(tooMuch);
        vault.withdraw(free + 1, fresh, fresh);

        // Every view is read BEFORE the prank: a view call in argument
        // position consumes the prank and the next call runs as the test.
        uint256 freshRedeemable = vault.maxRedeem(fresh);
        vm.prank(fresh);
        uint256 out = vault.redeem(freshRedeemable, fresh, fresh);
        assertLe(out, free, "redeeming the permitted shares cannot exceed the ceiling");
        assertGe(vault.totalAssets(), ch.requiredBackingE6(), "backing survives the exit");
    }

    /// Slicing: a hundred small withdrawals recompute the ceiling a hundred
    /// times. The total extracted must equal the ceiling that existed at the
    /// start - no accumulated rounding gain, no drift past the floor.
    function test_salamiWithdrawals_cannotWalkPastTheFloor() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        uint256 freeStart = vault.freeLiquidity();
        uint256 drained;
        for (uint256 i = 0; i < 250; i++) {
            uint256 free = vault.freeLiquidity();
            if (free == 0) break;
            uint256 amt = free > 33_333 ? 33_333 : free;
            vm.prank(lp);
            vault.withdraw(amt, lp, lp);
            drained += amt;
        }

        assertEq(drained, freeStart, "slicing extracts the advertised amount and not one micro more");
        assertEq(vault.freeLiquidity(), 0);
        assertEq(vault.totalAssets(), ch.requiredBackingE6(), "the floor held to the exact micro");

        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, 1, 0));
        vault.withdraw(1, lp, lp);
    }

    /// The app only ever calls withdraw(); redeem() is the path an LP can
    /// reach directly from a block explorer. It must be guarded identically,
    /// including at the boundary share.
    function test_redeemPath_isGuardedIdenticallyToWithdraw() public {
        uint256 shares = lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        uint256 maxR = vault.maxRedeem(lp);
        assertLt(maxR, shares, "open interest caps the redeemable share count");

        vm.prank(lp);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxRedeem.selector, lp, maxR + 1, maxR));
        vault.redeem(maxR + 1, lp, lp);

        vm.prank(lp);
        uint256 out = vault.redeem(maxR, lp, lp);
        assertLe(out, vault.previewRedeem(maxR) + 1, "no bonus assets on the redeem path");
        assertGe(vault.totalAssets(), ch.requiredBackingE6(), "backing intact after a maximal redeem");
        assertGt(vault.balanceOf(lp), 0, "shares beyond the ceiling stay outstanding, not burned");
    }

    /// A settled trader who could not be paid outranks every LP. Their cash
    /// is reserved out of the withdrawal ceiling even when open interest is
    /// zero and NAV alone would permit the withdrawal.
    function test_deferredClaimCash_isReservedAheadOfLps_atTheBoundary() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 200_000);
        traderDeposit(trader2, 1_610_000);

        uint256 idWin = openFor(trader, true, 100_000, 2_400_000);
        uint256 idLose = openFor(trader2, false, 1_600_000, 1_600_000);

        vm.warp(START_TS + 60);
        refreshPrice(1000e8);

        closeFor(trader, idWin); // wins more cash than the vault holds
        uint256 owed = ch.unpaidClaimE6(trader);
        assertGt(owed, 0, "the winner outran the vault's cash");

        vm.prank(keeper);
        ch.liquidate(idLose); // the loser's collateral refills the vault

        assertEq(ch.requiredBackingE6(), 0, "no open interest: the claim is the only constraint left");
        uint256 held = usdt0.balanceOf(address(vault));
        uint256 free = vault.freeLiquidity();
        assertEq(free, held - owed, "the senior claim is reserved out of LP liquidity");
        assertEq(vault.maxWithdraw(lp), free);

        bytes memory overCeiling =
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, free + 1, free);
        vm.prank(lp);
        vm.expectRevert(overCeiling);
        vault.withdraw(free + 1, lp, lp);

        // The redeem path is NOT blocked here, and must not be: the claim has
        // already been subtracted from NAV, so the LP's whole share balance is
        // worth exactly the unreserved cash. The seniority test is therefore
        // the harder one - a complete LP exit must still leave the settled
        // trader's money sitting in the vault, to the micro.
        uint256 allShares = vault.balanceOf(lp);
        assertEq(vault.maxRedeem(lp), allShares, "shares are worth NAV, and NAV is already net of the claim");
        assertEq(vault.previewRedeem(allShares), free, "the entire balance converts to exactly the free cash");

        vm.prank(lp);
        uint256 out = vault.redeem(allShares, lp, lp);
        assertEq(out, free, "the LP received the residual and not one micro of the claim");
        assertEq(vault.totalSupply(), 0, "every LP has left");
        assertEq(usdt0.balanceOf(address(vault)), owed, "exactly the trader's money is left behind");

        vm.prank(trader);
        uint256 paid = ch.claimDeferredPayout();
        assertEq(paid, owed, "the senior claim is paid in full out of the reserved cash");
        assertEq(ch.unpaidClaimE6(trader), 0);
        assertCustodyExact();
    }

    /// With open interest and no fresh price, NAV is unknowable. The vault
    /// refuses LP flows rather than pricing them off a stale mark, and
    /// recovers the moment a fresh report lands.
    function test_staleOracle_refusesLpWithdrawal_ratherThanMispricingIt() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 2_000_000);
        openFor(trader, true, 1_000_000, 2_000_000);

        vm.warp(START_TS + 601); // far beyond maxPriceAgeSec = 120

        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.totalAssets();
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.maxWithdraw(lp);
        vm.prank(lp);
        vm.expectRevert(MidnatClearingHouse.StalePrice.selector);
        vault.withdraw(1, lp, lp);

        anchorPrice(SYM, 180e8, 40, block.timestamp);
        assertGt(vault.maxWithdraw(lp), 0, "a fresh report restores the path");
        vm.prank(lp);
        vault.withdraw(1, lp, lp);
    }

    /// The only other way tokens leave the vault is the settlement channel,
    /// and it answers to the clearing house alone.
    function test_settlementChannel_isClearingHouseOnly() public {
        lpDeposit(lp, 10_000_000);

        vm.prank(trader);
        vm.expectRevert(MidnatVault.NotClearingHouse.selector);
        vault.settleToClearingHouse(1);

        vm.prank(lp);
        vm.expectRevert(MidnatVault.NotClearingHouse.selector);
        vault.settleToClearingHouse(1);

        vm.prank(vault.owner());
        vm.expectRevert(MidnatVault.NotClearingHouse.selector);
        vault.settleToClearingHouse(1);

        assertEq(usdt0.balanceOf(address(vault)), 10_000_000, "not a micro moved");
    }
}
