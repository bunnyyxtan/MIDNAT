export const FRESHNESS_VERSION = "midnat-freshness/1.0.0";

export interface FreshnessPolicy {
  currentWindowSec: number;
  outdatedAfterSec: number;
  minDriftBps: number;
  volDriftMult: number;
  maxDriftBps: number;
  version: string;
}

export const DEFAULT_FRESHNESS_POLICY: Readonly<FreshnessPolicy> = {
  currentWindowSec: 60,
  outdatedAfterSec: 150,
  minDriftBps: 8,
  volDriftMult: 3,
  maxDriftBps: 120,
  version: FRESHNESS_VERSION,
};

export const DRIFT_FALLBACK_BPS = 25;

/**
 * The production service reads candle closes from its engine. The public
 * boundary accepts those closes explicitly so this law stays deterministic and
 * carries no market-runtime dependency.
 */
export function driftThresholdBpsFromCloses(
  closes: readonly number[],
  policy: FreshnessPolicy = DEFAULT_FRESHNESS_POLICY,
): number {
  const returns: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    const previous = closes[i - 1]!;
    const current = closes[i]!;
    if (previous > 0 && current > 0) {
      returns.push(((current - previous) / previous) * 10_000);
    }
  }
  if (returns.length < 5) {
    return Math.min(
      policy.maxDriftBps,
      Math.max(policy.minDriftBps, DRIFT_FALLBACK_BPS),
    );
  }
  const meanSquare =
    returns.reduce((sum, value) => sum + value * value, 0) / returns.length;
  return Math.min(
    policy.maxDriftBps,
    Math.max(
      policy.minDriftBps,
      Math.round(policy.volDriftMult * Math.sqrt(meanSquare)),
    ),
  );
}

export interface AnalysisSnapshot {
  generatedAt: number;
  dataThrough: number;
  markAtAnalysis: number;
  driftThresholdBps: number;
  referenceState: string;
  referenceSourceKind: string;
  quality: string;
  sentinel: string;
  regime: string;
  effectiveMaxLeverage: number;
  canOpen: boolean;
}

export interface LiveFreshnessContext {
  markPrice: number;
  referenceState: string;
  referenceSourceKind: string;
  quality: string;
  sentinel: string;
  regime: string;
  effectiveMaxLeverage: number;
  canOpen: boolean;
}

export type FreshnessReason =
  | "AGE_LIMIT"
  | "PRICE_DRIFT"
  | "QUALITY_CHANGED"
  | "SENTINEL_CHANGED"
  | "REGIME_CHANGED"
  | "SOURCE_CHANGED"
  | "REFERENCE_STATE_CHANGED"
  | "CAP_CHANGED"
  | "TRADABILITY_CHANGED";

export interface FreshnessResult {
  status: "CURRENT" | "OUTDATED";
  ageSec: number;
  reasons: FreshnessReason[];
  driftBps: number | null;
}

export function evaluateFreshness(
  snapshot: AnalysisSnapshot,
  live: LiveFreshnessContext,
  nowSec: number,
  policy: FreshnessPolicy = DEFAULT_FRESHNESS_POLICY,
): FreshnessResult {
  const ageSec = Math.max(0, nowSec - snapshot.generatedAt);
  const reasons: FreshnessReason[] = [];
  if (ageSec > policy.outdatedAfterSec) reasons.push("AGE_LIMIT");

  let driftBps: number | null = null;
  if (snapshot.markAtAnalysis > 0 && live.markPrice > 0) {
    driftBps =
      Math.abs(
        (live.markPrice - snapshot.markAtAnalysis) /
          snapshot.markAtAnalysis,
      ) * 10_000;
    if (driftBps > snapshot.driftThresholdBps) {
      reasons.push("PRICE_DRIFT");
    }
  }
  if (live.quality !== snapshot.quality) reasons.push("QUALITY_CHANGED");
  if (live.sentinel !== snapshot.sentinel) reasons.push("SENTINEL_CHANGED");
  if (live.regime !== snapshot.regime) reasons.push("REGIME_CHANGED");
  if (live.referenceSourceKind !== snapshot.referenceSourceKind) {
    reasons.push("SOURCE_CHANGED");
  }
  if (live.referenceState !== snapshot.referenceState) {
    reasons.push("REFERENCE_STATE_CHANGED");
  }
  if (
    live.effectiveMaxLeverage !== snapshot.effectiveMaxLeverage
  ) {
    reasons.push("CAP_CHANGED");
  }
  if (live.canOpen !== snapshot.canOpen) {
    reasons.push("TRADABILITY_CHANGED");
  }

  return {
    status: reasons.length === 0 ? "CURRENT" : "OUTDATED",
    ageSec,
    reasons,
    driftBps: driftBps === null ? null : Math.round(driftBps * 10) / 10,
  };
}