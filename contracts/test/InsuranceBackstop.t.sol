// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {MidnatInsuranceFund} from "../src/MidnatInsuranceFund.sol";

/// @notice RING-FENCED INSURANCE BACKSTOP.
///
///         The fund holds the same collateral, is funded permissionlessly at
///         the actual received amount, is wired once to the clearing house, and
///         can be drawn ONLY by the clearing house (cover), capped to balance.
///         There is no discretionary withdrawal path after wiring.
///
///         At settlement the clearing house draws it BEFORE booking a deferred
///         senior claim (winning settlement) or bad debt (underwater estate),
///         and bad debt can be paid down permissionlessly by insurance or a
///         recapitalization transfer - reduced only by exact-E6 tokens that
///         actually reach the vault.
contract InsuranceBackstopTest is BaseTest {
    // ------------------------------------------------------------------
    // Fund mechanics
    // ------------------------------------------------------------------

    function test_fund_creditsActualReceived_permissionless() public {
        address donor = makeAddr("donor");
        usdt0.mint(donor, 5_000_000);
        vm.startPrank(donor);
        usdt0.approve(address(insurance), 5_000_000);
        vm.expectEmit(true, false, false, true);
        emit MidnatInsuranceFund.Funded(donor, 5_000_000);
        insurance.fund(5_000_000);
        vm.stopPrank();
        assertEq(insurance.balance(), 5_000_000);
    }

    function test_wire_isOneShot() public {
        // Base already wired it to ch; a second wiring is refused.
        vm.expectRevert(MidnatInsuranceFund.AlreadyWired.selector);
        insurance.wireClearingHouse(address(0xBEEF));
    }

    function test_cover_onlyClearingHouse() public {
        fundInsurance(1_000_000);
        vm.prank(makeAddr("intruder"));
        vm.expectRevert(MidnatInsuranceFund.NotClearingHouse.selector);
        insurance.cover(address(this), 1);
    }

    /// After wiring there is no discretionary outward path: the fund exposes
    /// fund/cover/wire/balance and the Ownable2Step surface only, and cover is
    /// clearing-house-gated. Even the owner (this test) cannot pull reserve.
    function test_noDiscretionaryWithdrawalPath() public {
        fundInsurance(1_000_000);
        vm.expectRevert(MidnatInsuranceFund.NotClearingHouse.selector);
        insurance.cover(address(this), 1_000_000);
        assertEq(insurance.balance(), 1_000_000, "reserve is ring-fenced");
    }

    // ------------------------------------------------------------------
    // Winning settlement: insurance drawn before a deferred claim
    // ------------------------------------------------------------------

    /// Baseline vector (no reserve): a winning long the vault cannot fully fund
    /// defers exactly 2_183_367 as a senior claim (matches the decimal suite).
    function test_winningSettlement_baselineDeferral_noReserve() public {
        (uint256 unpaid, uint256 avail) = _runWinningShortfall(0);
        assertEq(unpaid, 2_183_367, "baseline deferred claim");
        assertEq(avail, 10_200_000, "baseline funded credit");
    }

    /// With a 1.0-unit reserve the clearing house draws insurance FIRST: the
    /// deferred claim shrinks by exactly the reserve and the funded credit
    /// grows by the same, with the total economic payout unchanged.
    function test_winningSettlement_reserveReducesDeferredClaim() public {
        (uint256 unpaid, uint256 avail) = _runWinningShortfall(1_000_000);
        assertEq(unpaid, 2_183_367 - 1_000_000, "deferral reduced by the reserve");
        assertEq(avail, 10_200_000 + 1_000_000, "credit grew by the drawn reserve");
        assertEq(insurance.balance(), 0, "reserve fully drawn into the payout");
        assertCustodyExact();
    }

    /// A reserve larger than the shortfall covers it entirely: no deferred
    /// claim at all, and the fund keeps the unused remainder.
    function test_winningSettlement_ampleReserve_noDeferral() public {
        (uint256 unpaid, uint256 avail) = _runWinningShortfall(3_000_000);
        assertEq(unpaid, 0, "no deferral when the reserve covers the shortfall");
        assertEq(avail, 10_200_000 + 2_183_367, "full payout funded");
        assertEq(insurance.balance(), 3_000_000 - 2_183_367, "unused reserve retained");
        assertCustodyExact();
    }

    /// A reserve funded after a claim was created services that oldest senior
    /// claim directly; it is not trapped for a later settlement.
    function test_existingDeferredClaim_drawsInsurance_whenProcessed() public {
        (uint256 unpaidBefore,) = _runWinningShortfall(0);
        uint256 reserve = unpaidBefore / 2;
        fundInsurance(reserve);

        uint256 availableBefore = ch.availableE6(trader);
        ch.processDeferredClaims(0);

        assertEq(ch.unpaidClaimE6(trader), unpaidBefore - reserve, "oldest claim reduced by reserve");
        assertEq(ch.availableE6(trader), availableBefore + reserve, "claim owner credited");
        assertEq(insurance.balance(), 0, "reserve applied to the senior claim");
        assertCustodyExact();
    }

    /// @dev Drives the canonical winning-shortfall vector with `reserve` in the
    ///      fund and returns (unpaidClaim, availableE6) for the winner.
    function _runWinningShortfall(uint256 reserve)
        internal
        returns (uint256 unpaid, uint256 avail)
    {
        lpDeposit(lp, 10_000_000);
        if (reserve > 0) fundInsurance(reserve);
        traderDeposit(trader, 200_000);
        vm.prank(trader);
        uint256 id = ch.openPosition(symKey, true, 100_000, 2_400_000, type(uint256).max, block.timestamp + 60);

        vm.warp(START_TS + 60);
        refreshPrice(1100e8);
        vm.prank(trader);
        ch.closePosition(id, 0, block.timestamp + 60);

        unpaid = ch.unpaidClaimE6(trader);
        avail = ch.availableE6(trader);
    }

    // ------------------------------------------------------------------
    // Underwater estate: insurance covers before bad debt
    // ------------------------------------------------------------------

    /// An underwater liquidation with an ample reserve records ZERO bad debt:
    /// the shortfall is drawn from insurance directly into the vault.
    function test_underwater_insuranceCoversShortfall_noBadDebt() public {
        lpDeposit(lp, 10_000_000);
        fundInsurance(5_000_000);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, true, 400_000, 2_000_000); // 5x long

        uint256 vaultBefore = usdt0.balanceOf(address(vault));
        vm.warp(block.timestamp + 10);
        refreshPrice(140e8); // deep underwater

        int256 equity = ch.equityE6(id);
        assertLt(equity, 0, "vector: fully wiped");
        uint256 shortfall = uint256(-equity);

        ch.liquidate(id);
        assertEq(insurance.totalBadDebtE6(), 0, "insurance covered the whole shortfall");
        // Vault received the trader collateral plus the insurance top-up.
        assertEq(insurance.balance(), 5_000_000 - shortfall, "reserve reduced by the shortfall");
        assertEq(
            usdt0.balanceOf(address(vault)) - vaultBefore,
            400_000 + shortfall,
            "vault made whole: collateral + insurance"
        );
        assertCustodyExact();
    }

    /// A partial reserve covers what it can; only the uncovered remainder
    /// becomes bad debt.
    function test_underwater_partialReserve_remainderIsBadDebt() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, true, 400_000, 2_000_000);

        vm.warp(block.timestamp + 10);
        refreshPrice(140e8);
        int256 equity = ch.equityE6(id);
        uint256 shortfall = uint256(-equity);

        uint256 reserve = shortfall / 2; // covers half
        fundInsurance(reserve);

        ch.liquidate(id);
        assertEq(insurance.totalBadDebtE6(), shortfall - reserve, "only the uncovered remainder is bad debt");
        assertEq(insurance.balance(), 0, "partial reserve fully consumed");
        assertCustodyExact();
    }

    /// No reserve: the whole shortfall is bad debt (and the liquidation reward
    /// never adds to it - an underwater estate pays no reward).
    function test_underwater_noReserve_wholeShortfallIsBadDebt() public {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, true, 400_000, 2_000_000);

        vm.warp(block.timestamp + 10);
        refreshPrice(140e8);
        uint256 shortfall = uint256(-ch.equityE6(id));

        uint256 keeperBefore = usdt0.balanceOf(keeper);
        vm.prank(keeper);
        ch.liquidate(id);
        assertEq(insurance.totalBadDebtE6(), shortfall, "whole shortfall booked as bad debt");
        assertEq(usdt0.balanceOf(keeper), keeperBefore, "underwater estate pays no reward");
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // Bad-debt recapitalization
    // ------------------------------------------------------------------

    function test_applyInsuranceToBadDebt_reducesByExactCover() public {
        uint256 debt = _seedBadDebt(); // no reserve during liquidation
        fundInsurance(debt); // now fund it
        uint256 vaultBefore = usdt0.balanceOf(address(vault));

        uint256 applied = insurance.applyInsuranceToBadDebt(0); // 0 => full debt
        assertEq(applied, debt, "applied exactly the debt");
        assertEq(insurance.totalBadDebtE6(), 0, "bad debt cleared");
        assertEq(usdt0.balanceOf(address(vault)) - vaultBefore, debt, "vault received exactly the tokens");
        assertEq(insurance.balance(), 0, "reserve consumed");
    }

    function test_applyInsuranceToBadDebt_cappedByReserve() public {
        uint256 debt = _seedBadDebt();
        uint256 reserve = debt / 3;
        fundInsurance(reserve);
        uint256 applied = insurance.applyInsuranceToBadDebt(debt); // want full, reserve caps
        assertEq(applied, reserve, "capped to reserve");
        assertEq(insurance.totalBadDebtE6(), debt - reserve, "remainder still owed");
    }

    function test_applyInsuranceToBadDebt_revertsWhenNoDebt() public {
        fundInsurance(1_000_000);
        vm.expectRevert(MidnatInsuranceFund.NoBadDebt.selector);
        insurance.applyInsuranceToBadDebt(0);
    }

    /// Insurance and recapitalization may not be routed to junior bad debt
    /// while a realized senior payout claim remains unpaid.
    function test_badDebtRepair_blockedBehindSeniorClaims() public {
        // Create bad debt first, then a winning payout claim on the same book.
        uint256 debt = _seedBadDebt();
        traderDeposit(trader2, 200_000);
        vm.prank(trader2);
        uint256 id =
            ch.openPosition(symKey, true, 100_000, 2_400_000, type(uint256).max, block.timestamp + 60);
        vm.warp(block.timestamp + 60);
        refreshPrice(1100e8);
        vm.prank(trader2);
        ch.closePosition(id, 0, block.timestamp + 60);
        assertGt(ch.totalUnpaidClaimE6(), 0, "vector must create a senior claim");
        assertEq(insurance.totalBadDebtE6(), debt, "bad debt remains recorded");

        fundInsurance(debt);
        vm.expectRevert(MidnatInsuranceFund.SeniorClaimsOutstanding.selector);
        insurance.applyInsuranceToBadDebt(0);

        address donor = makeAddr("blocked-recap-donor");
        usdt0.mint(donor, debt);
        vm.startPrank(donor);
        usdt0.approve(address(insurance), debt);
        vm.expectRevert(MidnatInsuranceFund.SeniorClaimsOutstanding.selector);
        insurance.recapitalizeBadDebt(debt);
        vm.stopPrank();
    }

    function test_recapitalizeBadDebt_reducesByExactReceived() public {
        uint256 debt = _seedBadDebt();
        address donor = makeAddr("recap-donor");
        usdt0.mint(donor, debt);
        uint256 vaultBefore = usdt0.balanceOf(address(vault));
        vm.startPrank(donor);
        usdt0.approve(address(insurance), debt);
        uint256 applied = insurance.recapitalizeBadDebt(debt);
        vm.stopPrank();
        assertEq(applied, debt, "reduced by exactly the tokens sent");
        assertEq(insurance.totalBadDebtE6(), 0, "bad debt cleared");
        assertEq(usdt0.balanceOf(address(vault)) - vaultBefore, debt, "tokens landed in the vault");
    }

    function test_recapitalizeBadDebt_refusesExcess() public {
        uint256 debt = _seedBadDebt();
        address donor = makeAddr("recap-donor");
        usdt0.mint(donor, debt + 1);
        vm.startPrank(donor);
        usdt0.approve(address(insurance), debt + 1);
        vm.expectRevert(MidnatInsuranceFund.BadParam.selector);
        insurance.recapitalizeBadDebt(debt + 1);
        vm.stopPrank();
        assertEq(insurance.totalBadDebtE6(), debt, "debt unchanged by a refused over-payment");
    }

    function test_recapitalizeBadDebt_revertsWhenNoDebt() public {
        address donor = makeAddr("recap-donor");
        usdt0.mint(donor, 1_000_000);
        vm.startPrank(donor);
        usdt0.approve(address(insurance), 1_000_000);
        vm.expectRevert(MidnatInsuranceFund.NoBadDebt.selector);
        insurance.recapitalizeBadDebt(1_000_000);
        vm.stopPrank();
    }

    /// @dev Create bad debt via an underwater liquidation with no reserve.
    function _seedBadDebt() internal returns (uint256 debt) {
        lpDeposit(lp, 10_000_000);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, true, 400_000, 2_000_000);
        vm.warp(block.timestamp + 10);
        refreshPrice(140e8);
        ch.liquidate(id);
        debt = insurance.totalBadDebtE6();
        assertGt(debt, 0, "vector must create bad debt");
    }
}
