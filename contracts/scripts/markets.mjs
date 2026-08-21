/**
 * Committed on-chain market listing configuration.
 *
 * The symbols and risk tiers here mirror the product registry
 * (services/api/src/lib/registry.ts). Only symbols whose reference
 * coverage is 24/7 may be listed on chain: the protocol trades around the
 * clock, so a market whose reference dies at the closing bell would spend most
 * of its life refusing to price.
 *
 * Parameters are derived from the risk tier rather than chosen per symbol, so
 * a new listing cannot invent its own risk posture. Every field is validated
 * on chain by MidnatClearingHouse._validateParams; the tiers below are inside
 * those bounds by construction:
 *   maintenanceMarginBps * maxLeverageX < 10_000  (liquidation before bankruptcy)
 *   openFee/closeFee <= 100 bps, liqFee <= 200 bps, baseSpread <= 50 bps
 *   impactScale <= 1000 bps, impactMax <= 200 bps, 15 <= maxPriceAgeSec <= 900
 *   100 <= stressMove <= 50_000 bps, stressFunding <= 10_000 bps
 */

/** Risk-tier parameter sets. Leverage caps match the registry's LIVE caps. */
export const TIER_PARAMS = {
  STANDARD: {
    maxLeverageX: 25,
    maintenanceMarginBps: 100, // 1.00% of notional
    openFeeBps: 8,
    closeFeeBps: 8,
    liqFeeBps: 20,
    baseSpreadBps: 2,
    impactScaleBps: 50,
    impactMaxBps: 25,
    marketOiFactorBps: 4000, // market cap = 40% of NAV
    sideOiFactorBps: 6000, // side cap = 60% of the market cap
    maxConfidenceBps: 500,
    maxPriceAgeSec: 120,
    stressMoveBps: 3000, // 30% adverse move on the dominant side
    stressFundingBps: 100, // 1% funding drain across gross OI
  },
  ELEVATED: {
    maxLeverageX: 20,
    maintenanceMarginBps: 125,
    openFeeBps: 10,
    closeFeeBps: 10,
    liqFeeBps: 25,
    baseSpreadBps: 3,
    impactScaleBps: 70,
    impactMaxBps: 30,
    marketOiFactorBps: 3000,
    sideOiFactorBps: 6000,
    maxConfidenceBps: 400,
    maxPriceAgeSec: 120,
    stressMoveBps: 4000,
    stressFundingBps: 150,
  },
  HIGH: {
    maxLeverageX: 15,
    maintenanceMarginBps: 150,
    openFeeBps: 12,
    closeFeeBps: 12,
    liqFeeBps: 30,
    baseSpreadBps: 5,
    impactScaleBps: 100,
    impactMaxBps: 40,
    marketOiFactorBps: 2000,
    sideOiFactorBps: 6000,
    maxConfidenceBps: 300,
    maxPriceAgeSec: 120,
    stressMoveBps: 5000,
    stressFundingBps: 200,
  },
};

/**
 * Markets listed at deployment. Five is deliberate: enough to prove
 * per-market capacity and correlation behaviour, few enough that every one of
 * them has a live 24/7 reference behind it.
 */
export const MARKETS = [
  { symbol: "AAPL", tier: "STANDARD" },
  { symbol: "GOOGL", tier: "STANDARD" },
  { symbol: "NVDA", tier: "ELEVATED" },
  { symbol: "TSLA", tier: "ELEVATED" },
  { symbol: "HOOD", tier: "HIGH" },
];

/** Protocol-wide risk configuration set in the clearing house constructor. */
export const GLOBALS = {
  /** Total OI ceiling as a fraction of NAV: 80%. */
  globalOiFactorBps: 8000,
  /**
   * Dust floor for a position's collateral: 1.000000 units.
   *
   * Originally 10.000000. On X Layer Testnet that made the protocol unusable by
   * the people it is for: capacity is derived from live vault NAV, and the
   * binding per-side ceiling (NAV x 40% x 60%) means a 10.000000 position needs
   * a vault holding 41.666668 before anyone can open anything. A visitor with a
   * typical faucet balance was refused by the protocol itself. At 1.000000 the
   * same ceiling needs 4.166668 of NAV, which a single faucet claim covers.
   *
   * The floor exists to stop dust positions whose liquidation is not worth the
   * gas; on this chain a full deployment costs ~0.00013 OKB, so 1.000000 is
   * still far above that threshold. Recalibrated 2026-08-17 by owner decision.
   */
  minCollateralE6: 1_000_000n,
  /** Dust floor for a position's notional: 1.000000 units (1x minimum). */
  minSizeE6: 1_000_000n,
};

export function paramsForTier(tier) {
  const p = TIER_PARAMS[tier];
  if (!p) throw new Error(`unknown risk tier: ${tier}`);
  return p;
}

/** Ordered tuple form expected by listMarket(string,MarketParams). */
export function paramsTuple(tier) {
  const p = paramsForTier(tier);
  return [
    p.maxLeverageX,
    p.maintenanceMarginBps,
    p.openFeeBps,
    p.closeFeeBps,
    p.liqFeeBps,
    p.baseSpreadBps,
    p.impactScaleBps,
    p.impactMaxBps,
    p.marketOiFactorBps,
    p.sideOiFactorBps,
    p.maxConfidenceBps,
    p.maxPriceAgeSec,
    p.stressMoveBps,
    p.stressFundingBps,
  ];
}
