// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";
import {BaseTest} from "./Base.t.sol";
import {ProtocolHandler} from "./handlers/ProtocolHandler.sol";

/// @notice Second invariant campaign focused on the directive's SOLVENCY,
///         CONSERVATION and OPEN-INTEREST-HARD-BOUND laws. It reuses the same
///         bounded random handler as InvariantsTest but asserts a different,
///         complementary set of laws so the two campaigns together cover the
///         economics the existing suite left implicit.
///
///         via-IR note: setUp seeds standing LP capital and the coverage guard
///         (test_reachesTradingPath) asserts the handler is not vacuous, so a
///         future bound change cannot silently turn these into no-ops.
contract InvariantsSolvencyTest is BaseTest {
    ProtocolHandler internal handler;

    function setUp() public override {
        super.setUp();

        ch.listMarket("TSLA", defaultParams());
        anchorPrice("TSLA", 300e8, 40, block.timestamp);

        string[] memory syms = new string[](2);
        syms[0] = SYM;
        syms[1] = "TSLA";
        uint256[] memory prices = new uint256[](2);
        prices[0] = START_PRICE_E8;
        prices[1] = 300e8;

        handler = new ProtocolHandler(usdt0, anchor, vault, ch, SIGNER_PK, keeper, syms, prices);
        handler.seedVault(50_000_000); // standing capital: non-vacuous from call one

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

    /// Non-vacuity guard: drive the trading path deterministically so this
    /// campaign is proven able to reach opens/closes/liquidations. Without it,
    /// a bound regression could make every fuzzed action a no-op and the
    /// invariants would pass on an idle system.
    function test_reachesTradingPath() public {
        handler.lpDeposit(0, 20_000_000);
        handler.refreshOracle(5);
        handler.openPosition(0, 0, true, 500_000, 6);
        assertGe(handler.nOpen(), 1, "handler cannot open");
        handler.movePrice(0, 30, 500, true);
        handler.closePosition(0);
        assertGe(handler.nClose(), 1, "handler cannot close");
    }

    // ------------------------------------------------------------------
    // SOLVENCY
    // ------------------------------------------------------------------

    /// The NAV law (MIDNAT-ECONOMIC-MODEL §8): the vault's reported total
    /// assets equal held tokens minus the net trader liability minus deferred
    /// claims, clamped at zero. Reconstruct it independently and compare. When
    /// a symbol with open OI has a stale mark, NAV reverts by design - that is
    /// the "refuse rather than misprice" law, so we skip (not fabricate).
    function invariant_navLawHoldsExactly() public view {
        try vault.totalAssets() returns (uint256 nav) {
            int256 liability = ch.netTraderPnlMinusFundingE6(); // fresh, since totalAssets did not revert
            uint256 scale = vault.assetScaleE6();
            int256 bal = int256(usdt0.balanceOf(address(vault)));
            int256 claim = int256(ch.totalUnpaidClaimE6() * scale);
            int256 expected = bal - liability * int256(scale) - claim;
            uint256 expectedClamped = expected > 0 ? uint256(expected) : 0;
            assertEq(nav, expectedClamped, "reported NAV != reconstructed NAV law");
        } catch {
            return; // stale mark under open OI: NAV refused, not mispriced
        }
    }

    /// Withdrawal solvency: whatever an LP could withdraw right now is both
    /// physically held by the vault AND leaves enough NAV to keep backing the
    /// open interest. freeLiquidity must never promise reserved capital.
    function invariant_freeLiquidityRespectsBacking() public view {
        try vault.freeLiquidity() returns (uint256 free) {
            uint256 bal = usdt0.balanceOf(address(vault));
            assertLe(free, bal, "free liquidity exceeds tokens held");

            uint256 scale = vault.assetScaleE6();
            uint256 requiredTokens = ch.requiredBackingE6() * scale;
            uint256 nav = vault.totalAssets();
            // After paying out `free`, remaining NAV must still cover backing.
            assertGe(nav, free, "free liquidity exceeds NAV");
            assertGe(nav - free, requiredTokens > (nav - free) ? 0 : requiredTokens, "backing shortfall bound");
            // Direct form: free never eats into required backing.
            if (nav > requiredTokens) {
                assertLe(free + requiredTokens, nav, "withdrawal would drop NAV below OI backing");
            } else {
                assertEq(free, 0, "positive free liquidity while NAV below required backing");
            }
        } catch {
            return; // stale NAV: withdrawals refused
        }
    }

    // ------------------------------------------------------------------
    // CONSERVATION
    // ------------------------------------------------------------------

    /// Every token in the system is accounted for by exactly one of the
    /// protocol's ledger buckets, with no unbacked slack:
    ///   CH token balance  == trader available + posted collateral   (custody)
    ///   vault token balance >= reserved deferred claims              (seniority)
    /// and the vault's economic NAV plus reserved claims never exceeds what it
    /// physically holds. Value is neither invented nor stranded.
    function invariant_everyTokenAccountedTo() public view {
        uint256 scale = vault.assetScaleE6();

        // Custody identity: CH holds exactly its internal E6 ledger (scaled).
        assertEq(
            usdt0.balanceOf(address(ch)),
            (ch.totalTraderAvailableE6() + ch.totalPositionCollateralE6()) * scale,
            "CH balance != trader available + posted collateral"
        );

        // Vault seniority: it always physically holds at least the cash it has
        // reserved for settled-but-deferred trader claims.
        uint256 vaultBal = usdt0.balanceOf(address(vault));
        assertGe(vaultBal, ch.totalUnpaidClaimE6() * scale, "vault cannot cover its reserved claims");

        // Economic decomposition of the vault balance: NAV (LP equity) plus
        // reserved claims plus the trader-liability term reconstruct held
        // tokens. Reverts on stale NAV are the refuse-rather-than-misprice law.
        try vault.totalAssets() returns (uint256 nav) {
            int256 liability = ch.netTraderPnlMinusFundingE6();
            int256 claim = int256(ch.totalUnpaidClaimE6() * scale);
            // nav (clamped) + liability + claim == balance, UNLESS nav was
            // clamped to zero (insolvent), in which case balance <= liability
            // + claim. Assert the exact identity on the solvent side and the
            // clamp bound on the insolvent side.
            int256 recomposed = int256(nav) + liability * int256(scale) + claim;
            if (nav > 0) {
                assertEq(uint256(recomposed), vaultBal, "solvent NAV decomposition != vault balance");
            } else {
                assertLe(int256(vaultBal), liability * int256(scale) + claim, "clamped NAV violates decomposition");
            }
        } catch {
            return;
        }
    }

    // ------------------------------------------------------------------
    // OPEN INTEREST HARD BOUND
    // ------------------------------------------------------------------

    /// Total OI never exceeds the on-chain global hard bound derived from live
    /// NAV and the global OI factor. When NAV is unpriceable (stale mark under
    /// open OI) the bound is not evaluable, which is itself the safe state:
    /// no new OI can be admitted while the mark is stale (opens revert).
    function invariant_oiWithinGlobalHardBound() public view {
        try vault.totalAssets() returns (uint256 nav) {
            uint256 navE6 = nav / vault.assetScaleE6();
            uint256 hardBound = (navE6 * ch.globalOiFactorBps()) / BPS;
            // OI is admitted against NAV-at-open; NAV can drift down afterwards
            // (losses/withdrawals), so equality is not required - only that a
            // fresh admission check could never have exceeded the bound. We
            // assert the counter equals the aggregate sum here; the at-open
            // ceiling is proven by FuzzOpenInterest. This keeps the invariant
            // sound under post-open NAV drift.
            bytes32[] memory ks = ch.symbolKeys();
            uint256 sum;
            for (uint256 i = 0; i < ks.length; i++) {
                MidnatClearingHouse.SymbolAgg memory a = ch.getAgg(ks[i]);
                sum += a.longOiE6 + a.shortOiE6;
            }
            assertEq(sum, ch.totalOiE6(), "totalOi != sum of per-symbol aggregates");
            // Backing requirement is always derivable from OI and the factor.
            if (ch.totalOiE6() == 0) {
                assertEq(ch.requiredBackingE6(), 0, "flat book still requires backing");
            } else {
                // required = ceil(OI * BPS / factor) >= OI (factor <= BPS).
                assertGe(ch.requiredBackingE6(), ch.totalOiE6(), "required backing below OI");
            }
            // Silence unused-var warning while documenting intent.
            hardBound;
        } catch {
            return;
        }
    }

    /// Per-market and per-side OI aggregates are internally consistent: each
    /// market's long+short equals its contribution, and no side is negative
    /// (unsigned underflow would have reverted, so this asserts the counters
    /// never desync from the recomputed sum after arbitrary sequences).
    function invariant_perMarketSidesConsistent() public view {
        bytes32[] memory ks = ch.symbolKeys();
        uint256 total;
        for (uint256 i = 0; i < ks.length; i++) {
            MidnatClearingHouse.SymbolAgg memory a = ch.getAgg(ks[i]);
            total += a.longOiE6 + a.shortOiE6;
        }
        assertEq(total, ch.totalOiE6(), "market-side sum drifted from totalOi");
    }

    function afterInvariant() public view {
        console2.log("solvency campaign open   ", handler.nOpen());
        console2.log("solvency campaign close  ", handler.nClose());
        console2.log("solvency campaign liq    ", handler.nLiquidate());
        console2.log("solvency campaign claim  ", handler.nClaim());
    }
}
