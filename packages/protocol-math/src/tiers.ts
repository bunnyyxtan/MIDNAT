/**
 * Deployed risk-tier parameters that the liquidation law consumes.
 *
 * These are NOT a second opinion about protocol configuration: they are a
 * typed mirror of what is listed on chain. `contracts/scripts/markets.mjs`
 * writes these values into the clearing house at listing time and
 * `contracts/deployments/<chainId>.json` records what was actually
 * accepted. A conformance test pins this table against BOTH of those files,
 * so drift fails the build instead of silently changing displayed risk.
 *
 * Only the parameters the liquidation law reads live here. Execution
 * parameters (spread, impact, OI factors) are deliberately absent: this
 * module answers exactly one question, "when is a position liquidated".
 */

/** Risk tiers as listed on chain. */
export type RiskTier = 'STANDARD' | 'ELEVATED' | 'HIGH';

export interface TierRiskParams {
  /** Maximum leverage the market accepts at open. */
  readonly maxLeverageX: number;
  /** Maintenance requirement, bps of the position notional fixed at open. */
  readonly maintenanceMarginBps: number;
  /** Liquidation fee, bps of the position notional, taken from residual equity. */
  readonly liqFeeBps: number;
}

/**
 * Tier -> deployed risk parameters (X Layer Testnet, chain 1952).
 * Pinned by the conformance test against the deployment record.
 */
export const RISK_TIERS: Readonly<Record<RiskTier, TierRiskParams>> = {
  STANDARD: { maxLeverageX: 25, maintenanceMarginBps: 100, liqFeeBps: 20 },
  ELEVATED: { maxLeverageX: 20, maintenanceMarginBps: 125, liqFeeBps: 25 },
  HIGH: { maxLeverageX: 15, maintenanceMarginBps: 150, liqFeeBps: 30 },
};

export function isRiskTier(value: string): value is RiskTier {
  return value === 'STANDARD' || value === 'ELEVATED' || value === 'HIGH';
}

/** Deployed maintenance requirement (bps of open notional) for a tier. */
export function maintenanceMarginBpsForTier(tier: RiskTier): number {
  return RISK_TIERS[tier].maintenanceMarginBps;
}

/** Deployed liquidation fee (bps of open notional) for a tier. */
export function liqFeeBpsForTier(tier: RiskTier): number {
  return RISK_TIERS[tier].liqFeeBps;
}
