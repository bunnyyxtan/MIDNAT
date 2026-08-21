// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice LEDGER CONSERVATION: NO TOKEN IS CREATED OR DESTROYED, WITH THE
///         FULL ECONOMICS TURNED ON.
///
///         FundingConservation.t.sol isolates funding by switching fees,
///         spread and impact off and holding the mark flat. That is the right
///         way to prove where a funding leg LANDS, but on its own it cannot
///         rule out a leak that only appears once the other terms are live,
///         and its expectations are derived from the contract's own accounting
///         (equityE6), which makes them a consistency check rather than an
///         independent oracle.
///
///         This suite closes both gaps. It runs the DEFAULT market - 8 bps
///         open fee, 8 bps close fee, 20 bps liquidation fee, 2 bps spread,
///         live price impact - moves the mark, accrues funding, and settles
///         through both exits (close and liquidation).
///
///         The oracle is deliberately dumb and external: the sum of ERC-20
///         balances across every account that can receive tokens along these
///         paths. It reads no contract state, reprices nothing, and
///         reimplements no formula, so it cannot be fooled by an error that is
///         consistent with the contract's own books. Tokens are minted only by
///         the deposit helpers, and that minted total is tracked explicitly.
///
///         An enumerated set could in principle miss a sink, so setUp pins the
///         set to the whole token: it asserts the enumerated balances equal
///         totalSupply at the start, and every checkpoint then asserts BOTH
///         that the enumerated set still holds startBalance + minted and that
///         totalSupply is still startSupply + minted. Together those make the
///         claim global for this token rather than relative to a list of
///         addresses: nothing was minted, burned, or moved to an account
///         outside the set.
contract LedgerConservationTest is BaseTest {
    /// @dev Every account systemBalance() covers; the liquidator is `keeper`
    ///      on purpose so a liquidation reward, if one ever existed, would
    ///      show up inside the conserved set rather than escaping it.
    uint256 internal minted;
    uint256 internal startBalance;
    uint256 internal startSupply;

    function setUp() public override {
        super.setUp();
        startBalance = systemBalance();
        startSupply = usdt0.totalSupply();
        assertEq(startBalance, startSupply, "tokens exist outside the enumerated set: the oracle is not global");
    }

    function mintLp(address who, uint256 assets) internal {
        lpDeposit(who, assets);
        minted += assets;
    }

    function mintTrader(address who, uint256 tokens) internal {
        traderDeposit(who, tokens);
        minted += tokens;
    }

    /// @dev The whole point of the suite: the token supply the system holds is
    ///      exactly what was minted into it, at every step of every path.
    function assertConserved(string memory stage) internal view {
        // Nothing escaped the enumerated set...
        assertEq(systemBalance(), startBalance + minted, stage);
        // ...and nothing was minted or burned anywhere in the token, so the
        // set above is still the whole token, not just a chosen slice of it.
        assertEq(usdt0.totalSupply(), startSupply + minted, string.concat("supply moved: ", stage));
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // 0. The suite is not accidentally testing a free market
    // ------------------------------------------------------------------

    /// A conservation suite that silently ran with zero fees would pass while
    /// proving nothing about the paths that actually charge. Pin the economics
    /// on, and prove they bite: a flat-mark round trip must cost the trader
    /// real money, and the vault must receive exactly that much.
    function test_theEconomicsAreLive_notAccidentallyDisabled() public {
        MidnatClearingHouse.MarketParams memory p = defaultParams();
        assertGt(p.openFeeBps, 0, "open fee off");
        assertGt(p.closeFeeBps, 0, "close fee off");
        assertGt(p.liqFeeBps, 0, "liquidation fee off");
        assertGt(p.baseSpreadBps, 0, "spread off");
        assertGt(p.impactScaleBps, 0, "impact off");

        mintLp(lp, 20_000_000);
        mintTrader(trader, 5_000_000);

        uint256 vaultBefore = usdt0.balanceOf(address(vault));
        uint256 custodyBefore = ch.custodyLedgerE6();

        // Open and close at the same block and the same mark: no price move,
        // no elapsed funding. Whatever changes hands is fees plus spread plus
        // impact, and nothing else.
        uint256 id = openFor(trader, true, 2_000_000, 4_000_000);
        closeFor(trader, id);

        uint256 vaultGain = usdt0.balanceOf(address(vault)) - vaultBefore;
        assertGt(vaultGain, 0, "a flat round trip must still cost the trader");
        assertEq(custodyBefore - ch.custodyLedgerE6(), vaultGain, "custody drop != vault gain");
        assertConserved("flat round trip");
    }

    // ------------------------------------------------------------------
    // 1. The full lifecycle, both exits, everything on
    // ------------------------------------------------------------------

    /// Deposit, open both sides, accrue funding, move the mark, close one
    /// position, liquidate the other, then withdraw everything. At no point
    /// does the token supply held by the system change.
    function test_fullLifecycle_bothExits_conservesTokens() public {
        mintLp(lp, 20_000_000);
        mintTrader(trader, 5_000_000);
        mintTrader(trader2, 5_000_000);
        assertConserved("after deposits");

        uint256 idLong = openFor(trader, true, 2_000_000, 4_000_000);
        // 20x short: high enough leverage that the move below liquidates it
        // without going to bad debt.
        uint256 idShort = openFor(trader2, false, 200_000, 4_000_000);
        assertConserved("after opens");

        vm.prank(keeper);
        ch.setFundingRate(symKey, 900); // longs pay
        vm.warp(START_TS + 7200);
        refreshPrice((START_PRICE_E8 * 1045) / 1000); // +4.5%
        assertConserved("after funding accrual and a price move");

        closeFor(trader, idLong);
        assertConserved("after a normal close");

        uint256 keeperBefore = usdt0.balanceOf(keeper);
        vm.prank(keeper);
        ch.liquidate(idShort);
        assertConserved("after a liquidation");
        assertGt(usdt0.balanceOf(keeper), keeperBefore, "liquidation did not pay its caller");

        // Everybody exits.
        uint256 traderEquity = ch.availableE6(trader);
        if (traderEquity > 0) {
            vm.prank(trader);
            ch.withdraw(traderEquity);
        }
        uint256 trader2Equity = ch.availableE6(trader2);
        if (trader2Equity > 0) {
            vm.prank(trader2);
            ch.withdraw(trader2Equity);
        }
        uint256 lpOut = vault.maxWithdraw(lp);
        if (lpOut > 0) {
            vm.prank(lp);
            vault.withdraw(lpOut, lp, lp);
        }
        assertConserved("after everyone exits");
    }

    // ------------------------------------------------------------------
    // 2. Arbitrary paths
    // ------------------------------------------------------------------

    /// The same oracle over fuzzed size, leverage, funding rate, elapsed time
    /// and price movement, through whichever exit the state allows. Fees,
    /// spread, impact and funding are all live; nothing here predicts a
    /// number, it only insists the tokens add up.
    function testFuzz_arbitraryLifecycle_neverCreatesOrDestroysTokens(
        uint256 sizeSeed,
        uint256 priceSeed,
        int64 rateSeed,
        uint256 hoursSeed,
        bool isLong
    ) public {
        uint256 sizeE6 = bound(sizeSeed, 1_000_000, 4_000_000);
        uint256 collE6 = sizeE6 / 4; // 4x, comfortably inside maxLeverageX
        uint256 priceE8 = bound(priceSeed, (START_PRICE_E8 * 92) / 100, (START_PRICE_E8 * 108) / 100);
        int64 rate = int64(bound(int256(rateSeed), -1200, 1200));
        uint256 elapsed = bound(hoursSeed, 0, 8 hours);

        mintLp(lp, 20_000_000);
        mintTrader(trader, 10_000_000);
        assertConserved("fuzz: after deposits");

        uint256 id = openFor(trader, isLong, collE6, sizeE6);
        vm.prank(keeper);
        ch.setFundingRate(symKey, rate);

        vm.warp(START_TS + elapsed);
        refreshPrice(priceE8);
        assertConserved("fuzz: after the move");

        // Whichever exit the state permits. A refused close is a valid
        // outcome; a lost token is not.
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        vm.prank(trader);
        try ch.closePosition(id, p.isLong ? 0 : type(uint256).max, block.timestamp + 60) {
            assertConserved("fuzz: after close");
        } catch {
            vm.prank(keeper);
            try ch.liquidate(id) {
                assertConserved("fuzz: after liquidation");
            } catch {
                assertConserved("fuzz: after a refused exit");
            }
        }

        uint256 equity = ch.availableE6(trader);
        if (equity > 0) {
            vm.prank(trader);
            ch.withdraw(equity);
        }
        uint256 lpOut = vault.maxWithdraw(lp);
        if (lpOut > 0) {
            vm.prank(lp);
            vault.withdraw(lpOut, lp, lp);
        }
        assertConserved("fuzz: after exits");
    }
}
