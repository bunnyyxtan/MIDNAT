// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {BaseTest} from "./Base.t.sol";
import {ProtocolHandler} from "./handlers/ProtocolHandler.sol";

/// @notice Protocol-wide invariants under bounded random action sequences
///         (two markets, five actors, moving prices, funding, staleness).
///
///         These are the laws that must survive ANY reachable state: not
///         "the numbers look right in this scenario" but "value is never
///         created or destroyed, and the ledger never disagrees with the
///         tokens actually held".
contract InvariantsTest is BaseTest {
    ProtocolHandler internal handler;

    function setUp() public override {
        super.setUp();

        // Second market so cross-symbol aggregation is exercised.
        ch.listMarket("TSLA", defaultParams());
        anchorPrice("TSLA", 300e8, 40, block.timestamp);

        string[] memory syms = new string[](2);
        syms[0] = SYM;
        syms[1] = "TSLA";
        uint256[] memory prices = new uint256[](2);
        prices[0] = START_PRICE_E8;
        prices[1] = 300e8;

        handler = new ProtocolHandler(usdt0, anchor, vault, ch, SIGNER_PK, keeper, syms, prices);
        handler.seedVault(50_000_000); // standing LP capital: opens have capacity from call one

        bytes4[] memory selectors = new bytes4[](12);
        selectors[0] = ProtocolHandler.lpDeposit.selector;
        selectors[1] = ProtocolHandler.lpRedeem.selector;
        selectors[2] = ProtocolHandler.traderDeposit.selector;
        selectors[3] = ProtocolHandler.traderWithdraw.selector;
        selectors[4] = ProtocolHandler.openPosition.selector;
        selectors[5] = ProtocolHandler.closePosition.selector;
        selectors[6] = ProtocolHandler.liquidate.selector;
        selectors[7] = ProtocolHandler.movePrice.selector;
        selectors[8] = ProtocolHandler.warpOnly.selector;
        selectors[9] = ProtocolHandler.refreshOracle.selector;
        selectors[10] = ProtocolHandler.setFundingRate.selector;
        selectors[11] = ProtocolHandler.claimDeferred.selector;

        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// Coverage guard: an invariant campaign that never opens a position
    /// proves nothing. This drives the handler through the trading path
    /// deterministically so a future bound change cannot silently make the
    /// whole suite vacuous.
    function test_handlerReachesTheTradingPath() public {
        handler.lpDeposit(0, 20_000_000);
        handler.refreshOracle(5);
        handler.openPosition(0, 0, true, 500_000, 6);
        assertGe(handler.nOpen(), 1, "handler must be able to open positions");

        handler.movePrice(0, 30, 500, true);
        handler.closePosition(0);
        assertGe(handler.nClose(), 1, "handler must be able to close positions");

        handler.openPosition(1, 1, false, 400_000, 10);
        handler.movePrice(1, 30, 2500, true); // short into a 25% rally: liquidatable
        handler.liquidate(0);
        assertGe(handler.nLiquidate(), 1, "handler must be able to liquidate positions");
    }

    /// Custody law (model \u00a73.3): the clearing house's token balance equals
    /// its internal ledger exactly - never approximately, in every state.
    function invariant_custodyLedgerExact() public view {
        assertEq(usdt0.balanceOf(address(ch)), ch.custodyLedgerE6(), "custody ledger != tokens held");
    }

    /// Conservation: no path mints, burns, or strands value. Every token
    /// ever minted is held by an actor, the clearing house, or the vault.
    function invariant_tokenConservation() public view {
        address[] memory actors = handler.allActors();
        uint256 sum = usdt0.balanceOf(address(ch)) + usdt0.balanceOf(address(vault))
            + usdt0.balanceOf(address(handler)) + usdt0.balanceOf(keeper);
        for (uint256 i = 0; i < actors.length; i++) {
            sum += usdt0.balanceOf(actors[i]);
        }
        assertEq(sum, handler.mintedTotal(), "tokens created or destroyed");
    }

    /// Aggregate integrity: the global OI counter is exactly the sum of the
    /// per-symbol aggregates it is derived from (capacity gates depend on it).
    function invariant_totalOiEqualsAggregateSum() public view {
        bytes32[] memory ks = ch.symbolKeys();
        uint256 sum;
        for (uint256 i = 0; i < ks.length; i++) {
            MidnatClearingHouse.SymbolAgg memory a = ch.getAgg(ks[i]);
            sum += a.longOiE6 + a.shortOiE6;
        }
        assertEq(sum, ch.totalOiE6(), "totalOi != sum of symbol aggregates");
    }

    /// Position collateral is fully accounted: the sum over live positions
    /// equals the posted-collateral counter that backs custody.
    function invariant_positionCollateralAccounted() public view {
        uint256 n = handler.openIdCount();
        uint256 sum;
        for (uint256 i = 0; i < n; i++) {
            MidnatClearingHouse.Position memory p = ch.getPosition(handler.openIds(i));
            sum += p.collateralE6;
        }
        assertEq(sum, ch.totalPositionCollateralE6(), "posted collateral counter drifted");
    }

    /// Free trader balances are always physically withdrawable: the clearing
    /// house holds at least what every trader could withdraw right now.
    function invariant_traderBalancesAreBacked() public view {
        assertGe(usdt0.balanceOf(address(ch)), ch.totalTraderAvailableE6(), "trader balances not fully backed");
    }

    /// Flat-book law: with no open interest there is no liability and no
    /// oracle dependency - NAV is exactly the tokens held. This is what makes
    /// the no-activity full-redemption gate oracle-independent.
    function invariant_flatBookHasNoLiability() public view {
        if (ch.totalOiE6() != 0) return;
        assertEq(ch.netTraderPnlMinusFundingE6(), 0, "flat book carries liability");
        assertEq(ch.requiredBackingE6(), 0, "flat book requires backing");
        uint256 bal = usdt0.balanceOf(address(vault));
        uint256 debt = ch.totalUnpaidClaimE6();
        assertEq(vault.totalAssets(), bal > debt ? bal - debt : 0, "flat-book NAV != tokens net of debt");
    }

    /// Withdrawable liquidity is never a promise the vault cannot keep, and
    /// never includes cash a settled trader is already owed: deferred claims
    /// rank ahead of LP equity (model \u00a713.9).
    function invariant_freeLiquidityIsHeldAndClaimsAreSenior() public view {
        try vault.freeLiquidity() returns (uint256 free) {
            uint256 bal = usdt0.balanceOf(address(vault));
            assertLe(free, bal, "free liquidity exceeds tokens held");
            assertLe(free + ch.totalUnpaidClaimE6(), bal, "LP liquidity overlaps a trader's claim");
        } catch {
            return; // stale NAV: refused, not mispriced
        }
    }

    /// The claim ledger is a real ledger: the aggregate is exactly the sum of
    /// the per-trader claims, so a partial collection can never leave the
    /// vault reserving cash for a debt that no longer exists.
    function invariant_claimLedgerSumsExactly() public view {
        address[] memory actors = handler.allActors();
        uint256 sum;
        for (uint256 i = 0; i < actors.length; i++) {
            sum += ch.unpaidClaimE6(actors[i]);
        }
        assertEq(sum, ch.totalUnpaidClaimE6(), "claim aggregate != sum of claims");

        // The FIFO queue is the same debt seen from the other side: entries
        // from the head onward must reconstruct the aggregate exactly, or
        // seniority is being enforced against a number nobody owes.
        uint256 queued;
        uint256 n = ch.claimQueueLength();
        for (uint256 i = ch.claimQueueHead(); i < n; i++) {
            queued += ch.claimQueueAt(i).amountE6;
        }
        assertEq(queued, ch.totalUnpaidClaimE6(), "queue tail != claim aggregate");
    }

    function afterInvariant() public view {
        console2.log("lpDeposit      ", handler.nLpDeposit());
        console2.log("lpRedeem       ", handler.nLpRedeem());
        console2.log("traderDeposit  ", handler.nTraderDeposit());
        console2.log("traderWithdraw ", handler.nTraderWithdraw());
        console2.log("open           ", handler.nOpen());
        console2.log("close          ", handler.nClose());
        console2.log("liquidate      ", handler.nLiquidate());
        console2.log("claim          ", handler.nClaim());
        console2.log("priceMove      ", handler.nPriceMove());
    }
}
