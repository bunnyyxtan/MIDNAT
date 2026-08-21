// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Funding is zero-sum with the vault as counterparty of last
///         resort: every micro-unit paid is received by someone, rounding
///         dust lands in the vault, never nowhere. Rates are keeper-posted
///         but contract-clamped to the model bound (+-1250 milli-bps/hour
///         = +-0.0125%/h), and accrual is lazy: keeper downtime can never
///         lose or corrupt elapsed funding.
contract FundingTest is BaseTest {
    uint256 internal constant LP_DEPOSIT = 10_000_000;

    function _openPair(uint256 longSize, uint256 shortSize) internal returns (uint256 idL, uint256 idS) {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 1_000_000);
        traderDeposit(trader2, 1_000_000);
        idL = openFor(trader, true, 400_000, longSize);
        idS = openFor(trader2, false, 400_000, shortSize);
    }

    /// Keeper-posted rates are clamped to the model bound, both signs.
    function test_fundingRate_contractClamped() public {
        vm.prank(keeper);
        vm.expectEmit(true, false, false, true);
        emit MidnatClearingHouse.FundingRateUpdated(symKey, 1250, 0);
        ch.setFundingRate(symKey, 32000);

        vm.prank(keeper);
        vm.expectEmit(true, false, false, true);
        emit MidnatClearingHouse.FundingRateUpdated(symKey, -1250, 0);
        ch.setFundingRate(symKey, -32000);
    }

    function test_fundingRate_keeperGated() public {
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        ch.setFundingRate(symKey, 100);
    }

    /// Sign convention vectors: positive rate -> longs pay, shorts receive.
    /// rate +1000 milli-bps/h (0.01%/h), 1 hour:
    ///   long 2e6 owes +200; short 1e6 receives -100. Exact integers.
    function test_fundingOwed_signVectors() public {
        (uint256 idL, uint256 idS) = _openPair(2_000_000, 1_000_000);
        vm.prank(keeper);
        ch.setFundingRate(symKey, 1000);

        vm.warp(block.timestamp + 1 hours);

        assertEq(ch.pendingCumFundingMilliBpsSec(symKey), int256(1000) * 3600);
        assertEq(ch.fundingOwedE6(idL), int256(200), "long pays 200 micro");
        assertEq(ch.fundingOwedE6(idS), int256(-100), "short receives 100 micro");
    }

    /// Negative rate flips the flow: longs receive, shorts pay.
    function test_fundingOwed_negativeRate() public {
        (uint256 idL, uint256 idS) = _openPair(2_000_000, 1_000_000);
        vm.prank(keeper);
        ch.setFundingRate(symKey, -1000);

        vm.warp(block.timestamp + 1 hours);

        assertEq(ch.fundingOwedE6(idL), int256(-200), "long receives");
        assertEq(ch.fundingOwedE6(idS), int256(100), "short pays");
    }

    /// Rounding is against the trader on both sides of the flow: payers
    /// round up, receivers truncate; the dust difference is the vault's.
    /// 3601s at +1000: raw owed = 200.0555... -> long pays 201, an equal
    /// short receives 200.
    function test_fundingRounding_againstTrader_dustToVault() public {
        (uint256 idL, uint256 idS) = _openPair(2_000_000, 2_000_000);
        vm.prank(keeper);
        ch.setFundingRate(symKey, 1000);

        vm.warp(block.timestamp + 3601);

        assertEq(ch.fundingOwedE6(idL), int256(201), "payer rounds up");
        assertEq(ch.fundingOwedE6(idS), int256(-200), "receiver truncates");
    }

    /// Keeper downtime: no pokes for 72h, accrual still covers the entire
    /// elapsed window in one lazy segment, and the NAV identity holds to
    /// the exact micro-unit:
    ///   totalAssets = balance - (pnl - funding)
    ///     = (10e6 + 1600) - (-5_420 - 14_400) = 10_021_420.
    function test_funding_lazyAccrual_keeperDown72h_navIdentity() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, true, 400_000, 2_000_000);
        vm.prank(keeper);
        ch.setFundingRate(symKey, 1000);

        vm.warp(block.timestamp + 72 hours);
        refreshPrice(START_PRICE_E8); // NAV needs a fresh mark

        assertEq(ch.pendingCumFundingMilliBpsSec(symKey), int256(1000) * 72 * 3600);
        assertEq(ch.fundingOwedE6(id), int256(14_400), "72h of funding in one lazy segment");
        assertEq(vault.totalAssets(), 10_021_420, "NAV identity exact at 72h");

        // Anyone may poke; poking must not change the economics.
        int256 owedBefore = ch.fundingOwedE6(id);
        vm.prank(trader2);
        ch.pokeFunding(symKey);
        assertEq(ch.fundingOwedE6(id), owedBefore, "poke is economically neutral");

        // Another hour keeps accruing on the same rate.
        vm.warp(block.timestamp + 1 hours);
        assertEq(ch.fundingOwedE6(id), int256(14_600));
    }

    /// Settlement conservation: funding flows through real transfers at
    /// close, zero-sum against the vault, and the whole system unwinds to
    /// zero residue.
    function test_funding_settlement_zeroSumThroughVault() public {
        (uint256 idL, uint256 idS) = _openPair(2_000_000, 1_000_000);
        vm.prank(keeper);
        ch.setFundingRate(symKey, 1000);

        vm.warp(block.timestamp + 1 hours);
        refreshPrice(START_PRICE_E8);

        // Funding at close time: long +200 (pays), short -100 (receives).
        vm.expectEmit(true, true, false, true);
        emit MidnatClearingHouse.FundingSettled(idL, symKey, int256(200));
        closeFor(trader, idL);

        vm.expectEmit(true, true, false, true);
        emit MidnatClearingHouse.FundingSettled(idS, symKey, int256(-100));
        closeFor(trader2, idS);

        assertEq(ch.totalOiE6(), 0);
        assertEq(ch.netTraderPnlMinusFundingE6(), 0);
        assertCustodyExact();

        // Full unwind: every token ends with an owner, none stranded.
        uint256 availL = ch.availableE6(trader);
        uint256 availS = ch.availableE6(trader2);
        vm.prank(trader);
        ch.withdraw(availL);
        vm.prank(trader2);
        ch.withdraw(availS);
        assertEq(usdt0.balanceOf(address(ch)), 0);

        uint256 lpShares = vault.balanceOf(lp);
        vm.prank(lp);
        vault.redeem(lpShares, lp, lp);
        assertLe(usdt0.balanceOf(address(vault)), 1, "at most 1 micro documented dust");

        assertEq(
            usdt0.balanceOf(lp) + usdt0.balanceOf(trader) + usdt0.balanceOf(trader2)
                + usdt0.balanceOf(address(vault)),
            LP_DEPOSIT + 2_000_000,
            "zero-sum: all deposits redistributed, nothing minted or lost"
        );
    }

    /// Zero rate means zero funding forever, regardless of pokes and time.
    function test_zeroRate_zeroFunding() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 1_000_000);
        uint256 id = openFor(trader, true, 400_000, 2_000_000);

        vm.warp(block.timestamp + 30 days);
        ch.pokeFunding(symKey);
        assertEq(ch.fundingOwedE6(id), int256(0));
    }
}
