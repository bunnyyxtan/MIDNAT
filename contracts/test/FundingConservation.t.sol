// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./Base.t.sol";
import {MidnatClearingHouse} from "../src/MidnatClearingHouse.sol";

/// @notice FUNDING CONSERVATION: WHERE THE PAYER'S MONEY ACTUALLY GOES.
///
///         Funding.t.sol proves the index: sign, clamp, lazy accrual, dust
///         direction. This suite proves the CASH. For every settlement it
///         follows the micro-units: what the payer is debited, what the
///         recipient is credited, and which balance absorbs the difference.
///
///         The counterparty in this design is the VAULT, not the opposite
///         side of the book. Funding is booked into a per-symbol index while
///         a position is open, is carried in NAV as an unrealised liability
///         or receivable, and becomes cash only at close or liquidation via
///         one net transfer per settlement.
///
///         Every test here runs on a market listed with zero fees, zero
///         spread and zero impact, and holds the mark constant, so funding is
///         the only economic term in the settlement and the numbers below are
///         exact rather than approximate.
contract FundingConservationTest is BaseTest {
    string internal constant ZSYM = "ZERO";
    bytes32 internal zKey;
    uint256 internal constant ZPRICE = 100e8;

    function setUp() public override {
        super.setUp();
        MidnatClearingHouse.MarketParams memory p = defaultParams();
        p.openFeeBps = 0;
        p.closeFeeBps = 0;
        p.liqFeeBps = 0;
        p.baseSpreadBps = 0;
        p.impactScaleBps = 0;
        p.impactMaxBps = 0;
        zKey = keccak256(bytes(ZSYM));
        ch.listMarket(ZSYM, p);
        anchorPrice(ZSYM, ZPRICE, 40, block.timestamp);
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    function openZ(address who, bool isLong, uint256 collE6, uint256 sizeE6) internal returns (uint256 id) {
        vm.prank(who);
        id = ch.openPosition(zKey, isLong, collE6, sizeE6, isLong ? type(uint256).max : 0, block.timestamp + 60);
    }

    function closeZ(address who, uint256 id) internal {
        MidnatClearingHouse.Position memory p = ch.getPosition(id);
        vm.prank(who);
        ch.closePosition(id, p.isLong ? 0 : type(uint256).max, block.timestamp + 60);
    }

    function setRate(int64 rateMilliBpsPerHour) internal {
        vm.prank(keeper);
        ch.setFundingRate(zKey, rateMilliBpsPerHour);
    }

    /// @dev Warp to an absolute timestamp and re-anchor at the same price, so
    ///      elapsed time moves but the mark does not.
    function warpFlat(uint256 absTs) internal {
        vm.warp(absTs);
        anchorPrice(ZSYM, ZPRICE, 40, absTs);
    }

    function warpTo(uint256 absTs, uint256 priceE8) internal {
        vm.warp(absTs);
        anchorPrice(ZSYM, priceE8, 40, absTs);
    }

    function vaultTokens() internal view returns (uint256) {
        return usdt0.balanceOf(address(vault));
    }

    // ------------------------------------------------------------------
    // 1. The payer's debit: where does it land?
    // ------------------------------------------------------------------

    /// A long pays funding. The exact micro-units debited from its collateral
    /// arrive in the vault - not in a fee sink, not in another trader's
    /// balance, not nowhere.
    function test_longFundingDebit_landsInTheVaultExactly() public {
        uint256 minted = systemBalance();
        lpDeposit(lp, 20_000_000);
        traderDeposit(trader, 5_000_000);

        uint256 id = openZ(trader, true, 1_000_000, 2_000_000);
        setRate(1000); // +1000 milli-bps/hour: longs pay

        warpFlat(START_TS + 3600);

        int256 funding = ch.fundingOwedE6(id);
        int256 pnl = ch.equityE6(id) - int256(uint256(1_000_000)) + funding;
        assertEq(funding, 200, "2.0 notional x 1000 milli-bps for 1h = 0.000200 owed");
        assertEq(pnl, 0, "flat mark and no spread: funding is the only economics");

        uint256 vaultBefore = vaultTokens();
        uint256 availBefore = ch.availableE6(trader);

        closeZ(trader, id);

        assertEq(vaultTokens() - vaultBefore, 200, "every micro the payer lost arrived in the vault");
        assertEq(ch.availableE6(trader), availBefore + 1_000_000 - 200, "payer credited collateral minus the funding");
        assertEq(ch.unpaidClaimE6(trader), 0);
        assertEq(systemBalance(), minted + 25_000_000, "no token created or destroyed");
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // 2. The recipient's credit: where does it come from?
    // ------------------------------------------------------------------

    /// A short receives funding with no long on the book. The credit is real
    /// money and it comes out of the vault's own balance: the LPs are the
    /// counterparty of record, and the payment is not conjured.
    function test_shortFundingCredit_isPaidOutOfTheVaultExactly() public {
        uint256 minted = systemBalance();
        lpDeposit(lp, 20_000_000);
        traderDeposit(trader, 5_000_000);

        uint256 id = openZ(trader, false, 1_000_000, 2_000_000);
        setRate(1000); // longs pay, shorts receive

        warpFlat(START_TS + 3600);

        int256 funding = ch.fundingOwedE6(id);
        assertEq(funding, -200, "the short is the receiver");

        uint256 vaultBefore = vaultTokens();
        uint256 availBefore = ch.availableE6(trader);

        closeZ(trader, id);

        assertEq(vaultBefore - vaultTokens(), 200, "the credit came out of the vault, not from thin air");
        assertEq(ch.availableE6(trader), availBefore + 1_000_000 + 200, "receiver credited collateral plus funding");
        assertEq(systemBalance(), minted + 25_000_000, "no token created or destroyed");
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // 3. Payer and recipient together
    // ------------------------------------------------------------------

    /// Long and short of equal size over the same interval: the payer's
    /// debit funds the recipient's credit exactly, and the only residue is
    /// the documented rounding dust, which always favours the vault and is
    /// never taken from the recipient.
    function test_pairedFunding_isZeroSum_andDustFavoursTheVault() public {
        uint256 minted = systemBalance();
        lpDeposit(lp, 20_000_000);
        traderDeposit(trader, 3_000_000);
        traderDeposit(trader2, 3_000_000);

        uint256 idLong = openZ(trader, true, 1_000_000, 2_000_000);
        uint256 idShort = openZ(trader2, false, 1_000_000, 2_000_000);
        setRate(1000);

        warpFlat(START_TS + 3601); // one second past the hour: 200.055... micro

        assertEq(ch.fundingOwedE6(idLong), 201, "payer rounds up");
        assertEq(ch.fundingOwedE6(idShort), -200, "receiver truncates");

        uint256 vaultBefore = vaultTokens();
        uint256 availLong = ch.availableE6(trader);
        uint256 availShort = ch.availableE6(trader2);

        closeZ(trader, idLong);
        assertEq(vaultTokens() - vaultBefore, 201, "the payer's debit lands in the vault first");

        closeZ(trader2, idShort);
        assertEq(vaultTokens() - vaultBefore, 1, "the vault kept exactly the 1-micro rounding dust");

        assertEq(ch.availableE6(trader), availLong + 1_000_000 - 201, "payer debited exactly what it owed");
        assertEq(ch.availableE6(trader2), availShort + 1_000_000 + 200, "receiver credited exactly what it was owed");
        assertEq(systemBalance(), minted + 26_000_000, "conservation across the whole system");
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // 4. Asymmetric open interest: the vault as net payer
    // ------------------------------------------------------------------

    /// One-sided book. Shorts collect funding that no long is paying, so the
    /// vault pays it. This is designed LP exposure, not a leak: the debt is
    /// already in NAV and already out of LP withdrawable liquidity BEFORE the
    /// position settles, so no LP can withdraw money that funding has
    /// promised to a trader.
    function test_oneSidedBook_vaultIsTheCounterparty_navPricesItBeforeSettlement() public {
        lpDeposit(lp, 20_000_000);
        traderDeposit(trader, 3_000_000);

        uint256 id = openZ(trader, false, 1_000_000, 2_000_000);
        setRate(1000);

        uint256 navBefore = vault.totalAssets();
        uint256 freeBefore = vault.freeLiquidity();
        assertEq(navBefore, 20_000_000, "fee-free market: NAV starts at the LP deposit");

        warpFlat(START_TS + 3600);

        assertEq(vault.totalAssets(), navBefore - 200, "accrued funding owed to a trader is already a liability");
        assertEq(vault.freeLiquidity(), freeBefore - 200, "and is already out of LP withdrawable liquidity");
        assertEq(vaultTokens(), 20_000_000, "no cash has moved yet: it is an accrual, not a payment");

        closeZ(trader, id);

        assertEq(vaultTokens(), 20_000_000 - 200, "at settlement the LPs really do pay it");
        assertEq(vault.totalAssets(), 20_000_000 - 200, "NAV unchanged by settlement: accrual became cash");
    }

    // ------------------------------------------------------------------
    // 5. The liquidation route settles funding the same way
    // ------------------------------------------------------------------

    /// Closing is not the only settlement path. A liquidated position's
    /// funding must reach the same destination, or a trader could escape a
    /// funding debt by letting the position die.
    function test_liquidationRoute_settlesFundingIntoTheVaultToo() public {
        lpDeposit(lp, 100_000_000);
        traderDeposit(trader, 2_000_000);

        uint256 id = openZ(trader, false, 1_000_000, 20_000_000); // 20x short
        setRate(-1000); // negative rate: shorts pay

        warpTo(START_TS + 3600, 104_05_000_000); // 100 -> 104.05: the short is under water

        int256 funding = ch.fundingOwedE6(id);
        assertEq(funding, 2000, "the short owes 20.0 x 1000 milli-bps for 1h");
        int256 equity = ch.equityE6(id);
        assertLt(equity, int256(ch.maintenanceMarginE6(id)), "position is liquidatable");
        assertGt(equity, 0, "but not yet bankrupt: there is a residual payout");

        uint256 vaultBefore = vaultTokens();
        uint256 availBefore = ch.availableE6(trader);
        uint256 keeperBefore = usdt0.balanceOf(keeper);

        vm.prank(keeper);
        ch.liquidate(id);

        // liqFeeBps is zero on this market, so the fixed reward floor applies.
        // Funding still reaches the vault in full; the keeper reward is a
        // separate, explicit settlement leg.
        uint256 reward = ch.MIN_LIQUIDATOR_REWARD_E6();
        assertEq(
            int256(vaultTokens()) - int256(vaultBefore),
            int256(uint256(1_000_000)) - equity,
            "the vault received the funding-inclusive loss"
        );
        assertEq(
            int256(ch.availableE6(trader)),
            int256(availBefore) + equity - int256(reward),
            "trader keeps equity net of the liquidation reward"
        );
        assertEq(usdt0.balanceOf(keeper) - keeperBefore, reward, "keeper receives the reward floor");
        assertCustodyExact();
    }

    // ------------------------------------------------------------------
    // 6. Fuzz: no unexplained creation or destruction, ever
    // ------------------------------------------------------------------

    /// Random rate, random elapsed time, random sizes on both sides. The
    /// vault's balance change across both settlements must equal the sum of
    /// the two positions' funding to the micro, and the total token supply in
    /// the system must not move at all.
    function testFuzz_fundingNeitherCreatesNorDestroysValue(int64 rate, uint32 dt, uint96 longSize, uint96 shortSize)
        public
    {
        int64 r = int64(bound(int256(rate), -1250, 1250)); // the on-chain clamp
        uint256 elapsed = bound(uint256(dt), 1, 30 days);
        uint256 lSize = bound(uint256(longSize), 1_000_000, 4_000_000);
        uint256 sSize = bound(uint256(shortSize), 1_000_000, 4_000_000);

        uint256 minted = systemBalance();
        lpDeposit(lp, 50_000_000);
        traderDeposit(trader, 10_000_000);
        traderDeposit(trader2, 10_000_000);

        // 1x leverage: at the clamp, 30 days of funding is 0.9% of notional,
        // comfortably above the 1% maintenance margin, so nothing here can be
        // liquidated and both positions settle by closing.
        uint256 idL = openZ(trader, true, lSize, lSize);
        uint256 idS = openZ(trader2, false, sSize, sSize);
        setRate(r);

        warpFlat(START_TS + elapsed);

        int256 fL = ch.fundingOwedE6(idL);
        int256 fS = ch.fundingOwedE6(idS);
        // A flat mark does not mean zero pnl: unit truncation at open leaves a
        // fixed sub-unit residue for sizes that are not a whole number of
        // units. The identity therefore carries both terms explicitly, and
        // there is no third term - that is the whole claim.
        int256 pnlL = ch.equityE6(idL) - int256(lSize) + fL;
        int256 pnlS = ch.equityE6(idS) - int256(sSize) + fS;

        uint256 vaultBefore = vaultTokens();
        closeZ(trader, idL);
        closeZ(trader2, idS);

        assertEq(
            int256(vaultTokens()) - int256(vaultBefore),
            (fL - pnlL) + (fS - pnlS),
            "vault balance moved by exactly funding net of pnl: nothing unexplained"
        );
        assertEq(systemBalance(), minted + 70_000_000, "not one micro created or destroyed");
        assertEq(ch.unpaidClaimE6(trader) + ch.unpaidClaimE6(trader2), 0, "both settled in cash");
        assertCustodyExact();
    }
}
