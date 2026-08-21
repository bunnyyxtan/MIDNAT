// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice Capacity is NAV-derived with three ordered gates (global=0,
///         market=1, side=2), and risk modes degrade honestly: CLOSE_ONLY
///         always lets traders exit, HALTED freezes everything explicitly.
contract ModesCapacityTest is BaseTest {
    uint256 internal constant LP_DEPOSIT = 10_000_000;

    function _listExtra(string memory sym) internal {
        ch.listMarket(sym, defaultParams());
        anchorPrice(sym, START_PRICE_E8, 40, block.timestamp);
    }

    // ------------------------------------------------------------------
    // Capacity gates: NAV 10e6 -> global cap 8e6, market cap 4e6,
    // side cap 2.4e6.
    // ------------------------------------------------------------------

    function test_capacity_sideGate_kind2_andBoundaryEquality() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);

        // 2.5e6 long: global ok, market ok, side 2.5e6 > 2.4e6 -> kind 2.
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(2)));
        ch.openPosition(symKey, true, 200_000, 2_500_000, type(uint256).max, block.timestamp + 60);

        // Exactly at the side cap: allowed (<= semantics, not <).
        openFor(trader, true, 200_000, 2_400_000);
        assertEq(ch.totalOiE6(), 2_400_000);
    }

    function test_capacity_marketGate_kind1() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);

        openFor(trader, true, 200_000, 2_400_000); // market OI 2.4e6

        // Short 2.4e6: side ok (own side), but market 4.8e6 > ~4.0e6 -> kind 1.
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(1)));
        ch.openPosition(symKey, false, 200_000, 2_400_000, 0, block.timestamp + 60);
    }

    /// The kind-0 gate remains as the cheap first bound in code, but the
    /// stress-adjusted required-backing gate (kind 3) is strictly tighter than
    /// the raw OI cap for any positive stress params: at the OI cap the OI
    /// floor already equals NAV, so any stress at all makes required backing
    /// exceed NAV. Approaching the global cap therefore fails kind 3 first.
    /// This documents that stress capacity subsumes the raw OI cap.
    function test_capacity_globalStressGate_kind3_acrossMarkets() public {
        _listExtra("TSLA");
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 3_000_000);

        // NVDA 2.4/1.6 = 4.0e6.
        openFor(trader, true, 200_000, 2_400_000);
        vm.prank(trader);
        ch.openPosition(symKey, false, 200_000, 1_600_000, 0, block.timestamp + 60);

        bytes32 tslaKey = keccak256(bytes("TSLA"));
        // TSLA long 2.4e6 -> total OI 6.4e6. OI floor ceil(6.4e6*1e4/8000)=8e6.
        // Stress: NVDA dominant 2.4e6*10% = 2.4e5; TSLA dominant 2.4e6*10% =
        // 2.4e5 -> 4.8e5. required = 8e6 + 4.8e5 = 8.48e6 <= NAV 10e6. OK.
        vm.prank(trader);
        ch.openPosition(tslaKey, true, 200_000, 2_400_000, type(uint256).max, block.timestamp + 60);
        assertEq(ch.totalOiE6(), 6_400_000);

        // TSLA short 1.6e6 -> total OI 8.0e6 == raw global cap, so kind 0 would
        // still pass (<=). But OI floor becomes 10e6 == NAV and stress 4.8e5
        // pushes required backing to 10.48e6 > NAV -> kind 3 binds first.
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(3)));
        ch.openPosition(tslaKey, false, 200_000, 1_600_000, 0, block.timestamp + 60);
    }

    /// The raw global OI cap (kind 0) still fires when a single open would push
    /// total OI past NAV*80% by so much that the OI floor alone exceeds NAV
    /// before the stress term is even reached in the ordering.
    function test_capacity_globalGate_kind0_singleOversizedOpen() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);
        // One open of 8.4e6 > 8.0e6 cap: kind 0 (checked first) fires.
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(0)));
        ch.openPosition(symKey, true, 1_000_000, 8_400_000, type(uint256).max, block.timestamp + 60);
    }

    function test_capacity_emptyVault_noOpens() public {
        traderDeposit(trader, 2_000_000);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(MidnatClearingHouse.CapacityExceeded.selector, uint8(0)));
        ch.openPosition(symKey, true, 200_000, 1_000_000, type(uint256).max, block.timestamp + 60);
    }

    // ------------------------------------------------------------------
    // Trade validity gates
    // ------------------------------------------------------------------

    function test_openGates_leverage_size_collateral_slippage_deadline() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 3_000_000);

        vm.startPrank(trader);

        // > maxLeverageX (25): 0.1e6 coll, 2.6e6 size = 26x.
        vm.expectRevert(MidnatClearingHouse.LeverageTooHigh.selector);
        ch.openPosition(symKey, true, 100_000, 2_600_000, type(uint256).max, block.timestamp + 60);

        // < 1x: size below collateral.
        vm.expectRevert(MidnatClearingHouse.LeverageTooLow.selector);
        ch.openPosition(symKey, true, 2_000_000, 1_500_000, type(uint256).max, block.timestamp + 60);

        vm.expectRevert(MidnatClearingHouse.BelowMinSize.selector);
        ch.openPosition(symKey, true, 900_000, 900_000, type(uint256).max, block.timestamp + 60);

        vm.expectRevert(MidnatClearingHouse.BelowMinCollateral.selector);
        ch.openPosition(symKey, true, 90_000, 1_500_000, type(uint256).max, block.timestamp + 60);

        // Slippage: bound one tick below the known exec price (18_048_600_000).
        vm.expectRevert(MidnatClearingHouse.SlippageExceeded.selector);
        ch.openPosition(symKey, true, 1_000_000, 2_000_000, 18_048_599_999, block.timestamp + 60);

        // Deadline in the past.
        vm.expectRevert(MidnatClearingHouse.Expired.selector);
        ch.openPosition(symKey, true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp - 1);

        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Modes
    // ------------------------------------------------------------------

    function test_closeOnly_global_blocksOpens_allowsExits() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);
        uint256 id = openFor(trader, true, 1_000_000, 2_000_000);

        vm.prank(keeper);
        ch.setGlobalMode(1); // CLOSE_ONLY

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.OpenNotAllowed.selector);
        ch.openPosition(symKey, true, 100_000, 1_000_000, type(uint256).max, block.timestamp + 60);

        // Exits stay open: close and withdraw both work.
        closeFor(trader, id);
        uint256 avail = ch.availableE6(trader);
        vm.prank(trader);
        ch.withdraw(avail);
        assertEq(usdt0.balanceOf(address(ch)), 0);
    }

    function test_closeOnly_perMarket_isolatesThatMarket() public {
        _listExtra("TSLA");
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);

        vm.prank(keeper);
        ch.setMarketMode(symKey, 1); // NVDA CLOSE_ONLY

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.OpenNotAllowed.selector);
        ch.openPosition(symKey, true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp + 60);

        // Other markets unaffected.
        vm.prank(trader);
        ch.openPosition(keccak256(bytes("TSLA")), true, 1_000_000, 2_000_000, type(uint256).max, block.timestamp + 60);
    }

    function test_halted_global_blocksRiskButNeverTrapsFreeCollateral() public {
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 2_000_000);
        uint256 id = openFor(trader, true, 1_000_000, 2_000_000);

        vm.prank(keeper);
        ch.setGlobalMode(2); // HALTED

        vm.startPrank(trader);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.openPosition(symKey, true, 100_000, 1_000_000, type(uint256).max, block.timestamp + 60);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.closePosition(id, 0, block.timestamp + 60);
        ch.withdraw(100);
        vm.stopPrank();

        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.liquidate(id);

        usdt0.mint(trader, 1_000_000);
        vm.startPrank(trader);
        usdt0.approve(address(ch), 1_000_000);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.deposit(1_000_000);
        vm.stopPrank();

        // Only timelocked ownership can loosen an emergency restriction.
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.RiskKeeperCanOnlyRestrict.selector);
        ch.setGlobalMode(0);
        ch.setGlobalMode(0);
        closeFor(trader, id);
        assertEq(ch.totalOiE6(), 0);
    }

    function test_halted_perMarket_freezesThatMarketOnly() public {
        _listExtra("TSLA");
        lpDeposit(lp, LP_DEPOSIT);
        traderDeposit(trader, 3_000_000);
        uint256 idNvda = openFor(trader, true, 1_000_000, 2_000_000);
        bytes32 tslaKey = keccak256(bytes("TSLA"));
        vm.prank(trader);
        uint256 idTsla =
            ch.openPosition(tslaKey, true, 1_000_000, 1_500_000, type(uint256).max, block.timestamp + 60);

        vm.prank(keeper);
        ch.setMarketMode(symKey, 2); // NVDA HALTED

        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.closePosition(idNvda, 0, block.timestamp + 60);
        vm.expectRevert(MidnatClearingHouse.Halted.selector);
        ch.liquidate(idNvda);

        // TSLA unaffected; trader withdrawals unaffected (global is NORMAL).
        closeFor(trader, idTsla);
        vm.prank(trader);
        ch.withdraw(100_000);
    }

    function test_modeAndParamAuthority() public {
        // Random address: no mode authority.
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        ch.setGlobalMode(1);
        vm.prank(trader);
        vm.expectRevert(MidnatClearingHouse.NotAuthorized.selector);
        ch.setMarketMode(symKey, 1);

        // Keeper can tighten immediately but cannot loosen; owner can restore.
        vm.prank(keeper);
        ch.setGlobalMode(1);
        vm.prank(keeper);
        vm.expectRevert(MidnatClearingHouse.RiskKeeperCanOnlyRestrict.selector);
        ch.setGlobalMode(0);
        ch.setGlobalMode(0); // test contract is owner

        // Listing gates: invalid params refuse loudly.
        MidnatClearingHouse.MarketParams memory p = defaultParams();
        p.maintenanceMarginBps = 400; // 400 * 25 = 10_000 >= 1e4 -> bankrupt before liq
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        ch.listMarket("BAD1", p);

        p = defaultParams();
        p.marketOiFactorBps = 10_001;
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        ch.listMarket("BAD2", p);

        p = defaultParams();
        p.maxPriceAgeSec = 10; // below the 15s floor
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        ch.listMarket("BAD3", p);

        // Stress-move below the 1% floor is refused.
        p = defaultParams();
        p.stressMoveBps = 99;
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        ch.listMarket("BAD4", p);

        // Stress-move above the 500% ceiling is refused.
        p = defaultParams();
        p.stressMoveBps = 50_001;
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        ch.listMarket("BAD5", p);

        // Stress-funding above the 100% ceiling is refused.
        p = defaultParams();
        p.stressFundingBps = 10_001;
        vm.expectRevert(MidnatClearingHouse.BadParam.selector);
        ch.listMarket("BAD6", p);

        // Non-owner cannot list at all.
        vm.prank(trader);
        vm.expectRevert();
        ch.listMarket("NOPE", defaultParams());
    }
}
