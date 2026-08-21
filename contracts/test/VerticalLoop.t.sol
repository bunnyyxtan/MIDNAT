// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice The P1 vertical economic loop, proven end to end with
///         hand-computed integer vectors (mark 180e8, NAV 10e6):
///         LP deposit -> shares -> trader deposit -> open -> margin locked ->
///         OI/capacity move -> close -> PnL settles -> LP equity moves
///         oppositely -> fees land in the vault -> full unwind conserves
///         every micro-unit.
contract VerticalLoopTest is BaseTest {
    uint256 internal constant LP_DEPOSIT = 10_000_000; // 10 units
    uint256 internal constant TRADER_DEPOSIT = 2_000_000; // 2 units
    uint256 internal constant COLL = 1_000_000; // 1 unit
    uint256 internal constant SIZE = 2_000_000; // 2 units (2x leverage)

    // Hand-computed vectors for mark 180e8, NAV 10e6, params in Base:
    //   marketCap = 10e6 * 4000 / 1e4 = 4e6
    //   open impact = min(25, 2e6*50/4e6 = 25) = 25; total = 2+25 = 27 bps
    //   exec_open(long) = ceil(180e8 * 10027 / 1e4) = 18_048_600_000
    //   units = floor(2e6 * 1e8 / 18_048_600_000) = 11_081
    //   openFee = ceil(2e6 * 8 / 1e4) = 1_600
    uint256 internal constant EXEC_OPEN = 18_048_600_000;
    uint256 internal constant UNITS = 11_081;
    uint256 internal constant OPEN_FEE = 1_600;

    function test_verticalLoop_lossPath_everyMicroUnitExplained() public {
        // 1) LP capital in, shares out.
        uint256 shares = lpDeposit(lp, LP_DEPOSIT);
        assertEq(vault.totalAssets(), LP_DEPOSIT);

        // 2) Trader custody in.
        traderDeposit(trader, TRADER_DEPOSIT);
        uint256 supplyBefore = usdt0.totalSupply();
        assertEq(ch.availableE6(trader), TRADER_DEPOSIT);
        assertCustodyExact();

        // 3) Open: margin + fee locked, OI moves, fee lands in vault.
        uint256 id = openFor(trader, true, COLL, SIZE);
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(p.entryPriceE8, EXEC_OPEN, "exec price must match the hand vector");
        assertEq(p.unitsE6, UNITS, "units must match the hand vector");
        assertEq(ch.availableE6(trader), TRADER_DEPOSIT - COLL - OPEN_FEE);
        assertEq(ch.totalOiE6(), SIZE);
        assertEq(usdt0.balanceOf(address(vault)), LP_DEPOSIT + OPEN_FEE, "open fee is LP revenue");
        assertCustodyExact();

        // 4) Close in the same block (price unchanged):
        //   close impact = min(25, 2e6*50/2e6 = 50 -> 25) = 25; total 27 bps
        //   exec_close = floor(180e8 * 9973 / 1e4) = 17_951_400_000
        //   pnl = floor(11_081 * 17_951_400_000 / 1e8) - 2e6
        //       = 1_989_194 - 2_000_000 = -10_806
        //   closeFee = 1_600
        //   payout = 1e6 - 10_806 - 1_600 = 987_594
        closeFor(trader, id);

        uint256 expectedPayout = 987_594;
        assertEq(ch.availableE6(trader), TRADER_DEPOSIT - COLL - OPEN_FEE + expectedPayout);
        assertEq(ch.totalOiE6(), 0);
        assertCustodyExact();

        // 5) LP equity moved oppositely: vault gained exactly what the
        //    trader lost (fees + spread), micro-unit for micro-unit.
        uint256 traderLoss = TRADER_DEPOSIT - ch.availableE6(trader);
        assertEq(traderLoss, 14_006, "loss = 1600 + 1600 + 10_806");
        assertEq(usdt0.balanceOf(address(vault)), LP_DEPOSIT + traderLoss);
        assertEq(vault.totalAssets(), LP_DEPOSIT + traderLoss);

        // 6) Full unwind: trader withdraws, LP redeems everything.
        uint256 traderFinal = ch.availableE6(trader);
        vm.prank(trader);
        ch.withdraw(traderFinal);
        assertEq(usdt0.balanceOf(address(ch)), 0, "clearing house fully drained");

        vm.prank(lp);
        uint256 lpOut = vault.redeem(shares, lp, lp);
        assertGe(lpOut, LP_DEPOSIT + traderLoss - 1, "LP captures the gain (<=1 micro rounding)");
        assertLe(usdt0.balanceOf(address(vault)), 1, "at most 1 micro dust after full exit");

        // 7) Zero-sum ledger: LP gain == trader loss (within documented
        //    1-micro share rounding), and not one token was minted or lost.
        assertEq(usdt0.totalSupply(), supplyBefore, "ERC20 conservation");
        assertEq(
            usdt0.balanceOf(lp) + usdt0.balanceOf(trader) + usdt0.balanceOf(address(vault)),
            LP_DEPOSIT + TRADER_DEPOSIT,
            "every token accounted for across LP, trader and vault dust"
        );
    }

    function test_verticalLoop_profitPath_vaultPaysTrader() public {
        uint256 shares = lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, TRADER_DEPOSIT);
        uint256 id = openFor(trader, true, COLL, SIZE);

        // Mark +5%: 189e8.
        vm.warp(block.timestamp + 10);
        refreshPrice(189e8);

        // exec_close = floor(189e8 * 9973 / 1e4) = 18_848_970_000 (27 bps)
        //   18_848_970_000 * 11_081 = 208_845_436_570_000... compute in test
        closeFor(trader, id);

        // pnl = floor(11_081 * 18_848_970_000 / 1e8) - 2_000_000
        uint256 gross = (UNITS * 18_848_970_000) / 1e8;
        int256 expectedPnl = int256(gross) - int256(SIZE);
        assertGt(expectedPnl, 0, "vector sanity: profitable close");

        uint256 expectedPayout = uint256(int256(COLL) + expectedPnl - int256(1_600));
        assertEq(ch.availableE6(trader), TRADER_DEPOSIT - COLL - OPEN_FEE + expectedPayout);
        assertCustodyExact();

        // Trader gain came out of LP equity, exactly.
        uint256 traderGain = ch.availableE6(trader) - TRADER_DEPOSIT;
        assertEq(vault.totalAssets(), LP_DEPOSIT - traderGain, "LP equity moves oppositely");

        // Unwind conserves everything.
        uint256 traderFinal = ch.availableE6(trader);
        vm.prank(trader);
        ch.withdraw(traderFinal);
        vm.prank(lp);
        vault.redeem(shares, lp, lp);
        assertEq(usdt0.balanceOf(address(ch)), 0);
        assertLe(usdt0.balanceOf(address(vault)), 1);
        assertEq(
            usdt0.balanceOf(lp) + usdt0.balanceOf(trader) + usdt0.balanceOf(address(vault)),
            LP_DEPOSIT + TRADER_DEPOSIT
        );
    }

    /// Trader closes deep underwater (gap through zero equity): payout
    /// clamps to zero and the vault absorbs the shortfall explicitly.
    function test_close_underwater_shortfallAbsorbed() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, TRADER_DEPOSIT);

        // 10x long: coll 0.2, size 2. A -20% gap wipes equity many times.
        uint256 coll = 200_000;
        vm.prank(trader);
        uint256 id = ch.openPosition(symKey, true, coll, SIZE, type(uint256).max, block.timestamp + 60);

        vm.warp(block.timestamp + 10);
        refreshPrice(144e8); // -20%

        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        int256 pnl = int256((p.unitsE6 * ((144e8 * 9973) / 1e4)) / 1e8) - int256(SIZE);
        int256 equity = int256(coll) + pnl - int256(1_600);
        assertLt(equity, 0, "vector sanity: deep underwater");

        vm.expectEmit(true, false, false, true);
        emit MidnatClearingHouse.ShortfallAbsorbed(id, uint256(-equity));
        closeFor(trader, id);

        assertEq(ch.availableE6(trader), TRADER_DEPOSIT - coll - OPEN_FEE, "payout clamped to zero");
        assertCustodyExact();

        // The vault absorbed the loss: it holds LP capital + fees + the
        // trader's whole collateral, and NAV reflects the gap loss nowhere
        // else (no hidden debt).
        assertEq(usdt0.balanceOf(address(vault)), LP_DEPOSIT + OPEN_FEE + coll);
        assertEq(ch.netTraderPnlMinusFundingE6(), 0);
    }

    /// Fees are LP revenue and nothing else: open and close fee both land in
    /// the vault balance the moment they are charged.
    function test_feeDestination_vaultOnly() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, TRADER_DEPOSIT);

        uint256 vaultBal0 = usdt0.balanceOf(address(vault));
        uint256 id = openFor(trader, true, COLL, SIZE);
        assertEq(usdt0.balanceOf(address(vault)) - vaultBal0, OPEN_FEE, "open fee settles immediately");

        uint256 vaultBal1 = usdt0.balanceOf(address(vault));
        closeFor(trader, id);
        // Close settlement = closeFee + spread loss - (nothing else): the
        // vault's delta equals collateral minus payout.
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        assertEq(uint8(p.status), ch.STATUS_CLOSED());
        uint256 payout = 987_594; // hand vector from the loss-path test
        assertEq(usdt0.balanceOf(address(vault)) - vaultBal1, COLL - payout);
    }

    /// Double-close and double-liquidate must be impossible.
    function test_settlement_exactlyOnce() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, TRADER_DEPOSIT);
        uint256 id = openFor(trader, true, COLL, SIZE);
        closeFor(trader, id);

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.closePosition(id, 0, block.timestamp + 60);

        vm.expectRevert(MidnatClearingHouse.PositionNotOpen.selector);
        ch.liquidate(id);
    }

    /// Only the position owner can close it.
    function test_close_ownerOnly() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, TRADER_DEPOSIT);
        uint256 id = openFor(trader, true, COLL, SIZE);

        vm.prank(trader2);
        vm.expectRevert(MidnatClearingHouse.NotPositionOwner.selector);
        ch.closePosition(id, 0, block.timestamp + 60);
    }
}
