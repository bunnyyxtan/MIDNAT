// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/console2.sol";
import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "./../src/MidnatClearingHouse.sol";
import {InsuranceHandler} from "./handlers/InsuranceHandler.sol";

/// @notice CONSERVATION + SOLVENCY under the insurance backstop and bad-debt
///         paths. The campaign funds the ring-fenced reserve, opens both sides
///         at up to 20x, drives prices into winners and wipeouts, liquidates,
///         and recapitalizes bad debt - then asserts:
///
///         CONSERVATION: no token is ever created or destroyed. The sum of
///         every balance that can hold collateral (clearing house, vault,
///         insurance fund, keeper and every actor) equals exactly the ghost
///         total ever minted. Insurance draws and recapitalizations only MOVE
///         tokens between these buckets.
///
///         SOLVENCY: the custody identity holds exactly; the vault always
///         physically holds at least its reserved deferred claims; bad debt is
///         never re-subtracted from NAV (no double count) and is only ever
///         reduced by tokens that actually landed in the vault - captured by
///         conservation, since a phantom reduction would need phantom tokens.
contract InvariantsInsuranceTest is BaseTest {
    InsuranceHandler internal handler;

    function setUp() public override {
        super.setUp();

        handler = new InsuranceHandler(
            usdt0, anchor, vault, ch, insurance, SIGNER_PK, keeper, SYM, START_PRICE_E8
        );
        handler.seedVault(50_000_000);

        bytes4[] memory selectors = new bytes4[](10);
        selectors[0] = InsuranceHandler.fundInsurance.selector;
        selectors[1] = InsuranceHandler.open.selector;
        selectors[2] = InsuranceHandler.close.selector;
        selectors[3] = InsuranceHandler.liquidate.selector;
        selectors[4] = InsuranceHandler.movePrice.selector;
        selectors[5] = InsuranceHandler.warp.selector;
        selectors[6] = InsuranceHandler.applyInsurance.selector;
        selectors[7] = InsuranceHandler.recapitalize.selector;
        selectors[8] = InsuranceHandler.claim.selector;
        selectors[9] = InsuranceHandler.fundInsurance.selector; // weight funding

        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// Non-vacuity: prove the campaign can reach a liquidation that books bad
    /// debt with NO reserve, then recapitalize it away - so the conservation
    /// and solvency invariants are proven while a bad-debt state exists and
    /// while it is being paid down. The accounting must hold at each step.
    function test_reachesBadDebtAndRecap() public {
        // No reserve funded: an underwater wipeout must book bad debt in full.
        // Open a 15x short at the base mark, then rally hard to wipe it.
        handler.warp(1); // fresh mark at base price
        handler.open(0, false, 500_000, 15); // 15x short -> wiped by a rally
        assertGe(handler.nOpen(), 1, "handler cannot open");
        // Rally hard: repeatedly push toward the +40% band ceiling.
        for (uint256 i = 0; i < 4; i++) {
            handler.movePrice(type(uint256).max);
        }
        handler.liquidate(0);
        assertGt(insurance.totalBadDebtE6(), 0, "guard must create bad debt");
        assertConservation();
        assertSolvency();

        // Now fund insurance and pay the bad debt down; both moves conserve.
        handler.fundInsurance(type(uint256).max); // ample reserve
        handler.applyInsurance(0); // full debt
        assertConservation();
        assertSolvency();

        // Any residual is recapitalized by a donor transfer.
        if (insurance.totalBadDebtE6() > 0) {
            handler.recapitalize(type(uint256).max);
        }
        assertConservation();
        assertSolvency();
    }

    // ------------------------------------------------------------------
    // Conservation
    // ------------------------------------------------------------------

    function invariant_tokensConservedIncludingInsurance() public view {
        assertConservation();
    }

    function assertConservation() internal view {
        uint256 sum = usdt0.balanceOf(address(ch)) + usdt0.balanceOf(address(vault))
            + usdt0.balanceOf(address(insurance)) + usdt0.balanceOf(keeper);
        address[] memory actors = handler.allActors();
        for (uint256 i = 0; i < actors.length; i++) {
            sum += usdt0.balanceOf(actors[i]);
        }
        assertEq(sum, handler.mintedTotal(), "tokens created or destroyed");
        assertEq(usdt0.totalSupply(), handler.mintedTotal(), "supply drifted from minted ghost");
    }

    // ------------------------------------------------------------------
    // Solvency
    // ------------------------------------------------------------------

    function invariant_custodyAndSeniorityHold() public view {
        assertSolvency();
    }

    function assertSolvency() internal view {
        uint256 scale = vault.assetScaleE6();

        // Custody identity: CH holds exactly its internal ledger.
        assertEq(
            usdt0.balanceOf(address(ch)),
            ch.custodyLedgerE6() * scale,
            "custody ledger != CH token balance"
        );

        // The vault always physically holds at least the cash reserved for its
        // settled-but-deferred senior trader claims.
        assertGe(
            usdt0.balanceOf(address(vault)),
            ch.totalUnpaidClaimE6() * scale,
            "vault cannot cover its reserved claims"
        );

        // NAV never double-counts bad debt: it is the pure balance/liability/
        // claim decomposition and reverts only on a stale mark. Bad debt is a
        // separate counter that is NOT re-subtracted here.
        try vault.totalAssets() returns (uint256 nav) {
            int256 liability = ch.netTraderPnlMinusFundingE6();
            int256 claim = int256(ch.totalUnpaidClaimE6() * scale);
            int256 recomposed = int256(nav) + liability * int256(scale) + claim;
            uint256 vaultBal = usdt0.balanceOf(address(vault));
            if (nav > 0) {
                assertEq(uint256(recomposed), vaultBal, "NAV decomposition drifted (bad debt double counted?)");
            } else {
                assertLe(int256(vaultBal), liability * int256(scale) + claim, "clamped NAV violated");
            }
        } catch {
            return;
        }
    }

    function afterInvariant() public view {
        console2.log("insurance campaign open      ", handler.nOpen());
        console2.log("insurance campaign close     ", handler.nClose());
        console2.log("insurance campaign liq       ", handler.nLiquidate());
        console2.log("insurance campaign fund      ", handler.nFundInsurance());
        console2.log("insurance campaign applyIns  ", handler.nApplyInsurance());
        console2.log("insurance campaign recap     ", handler.nRecap());
        console2.log("insurance campaign badDebtE6 ", insurance.totalBadDebtE6());
    }
}
