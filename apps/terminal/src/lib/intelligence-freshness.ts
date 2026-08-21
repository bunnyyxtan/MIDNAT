/**
 * Client mirror of the freshness law (Intelligence V3 P0, directive §3-§12).
 *
 * The server owns the law (api-server intelligence/freshness.ts). The client
 * NEVER invents its own staleness semantics: it re-evaluates the exact same
 * comparisons every second against live polls, using the policy echo and the
 * per-snapshot drift threshold that travel inside every intelligence
 * response. Reason names mirror the server enum VERBATIM so a reason logged
 * client-side means the same thing server-side.
 *
 * One client-only reason exists: ORDER_CHANGED. The server cannot know the
 * user is editing a ticket draft; the order-intelligence machine owns that
 * reason and prepends it. Everything else comes from this evaluator.
 */

/** Server enum, verbatim (api.schemas AnalysisSnapshot / freshness.ts). */
export type WorldFreshnessReason =
  | 'AGE_LIMIT'
  | 'PRICE_DRIFT'
  | 'QUALITY_CHANGED'
  | 'SENTINEL_CHANGED'
  | 'REGIME_CHANGED'
  | 'SOURCE_CHANGED'
  | 'REFERENCE_STATE_CHANGED'
  | 'CAP_CHANGED'
  | 'TRADABILITY_CHANGED';

/** Client-only: the ticket draft was edited under an ORDER analysis. */
export type FreshnessReason = WorldFreshnessReason | 'ORDER_CHANGED';

/**
 * The slice of the server AnalysisSnapshot the evaluator reads. Every
 * intelligence response (order intel, desk assessment, ask answer) carries
 * this snapshot; the client treats it as immutable.
 */
export interface AnalysisSnapshotLike {
  /** unix seconds */
  generatedAt: number;
  markAtAnalysis: number;
  /** volatility-aware threshold captured at analysis time, bps */
  driftThresholdBps: number;
  referenceState: string;
  /** feed class: EQUITY_SESSION | TOKENIZED_24_7 | SIM */
  referenceSourceKind: string;
  quality: string;
  sentinel: string;
  regime: string;
  effectiveMaxLeverage: number;
  canOpen: boolean;
}

/**
 * Live world at evaluation time, assembled from the terminal's polls. Every
 * field is optional ON PURPOSE: a poll gap (markets query midair, sentinel
 * fetch failed) must read as "unknown", never as "changed". Staleness is a
 * positive claim; absence of data cannot make it.
 */
export interface LiveWorld {
  markPrice?: number;
  referenceState?: string;
  referenceSourceKind?: string;
  quality?: string;
  sentinel?: string;
  regime?: string;
  effectiveMaxLeverage?: number;
  canOpen?: boolean;
}

/**
 * Mirrors server evaluateFreshness exactly, in the server's emission order:
 * age wall (strict >), drift (strict > threshold), then context equality
 * field by field. Undefined live fields are skipped (see LiveWorld).
 */
export function worldFreshnessReasons(
  snap: AnalysisSnapshotLike,
  outdatedAfterSec: number,
  live: LiveWorld,
  nowMs: number,
): WorldFreshnessReason[] {
  const reasons: WorldFreshnessReason[] = [];

  if (analysisAgeSec(snap.generatedAt, nowMs) > outdatedAfterSec) {
    reasons.push('AGE_LIMIT');
  }

  if (
    live.markPrice !== undefined &&
    snap.markAtAnalysis > 0 &&
    live.markPrice > 0
  ) {
    const driftBps =
      Math.abs((live.markPrice - snap.markAtAnalysis) / snap.markAtAnalysis) * 10_000;
    if (driftBps > snap.driftThresholdBps) reasons.push('PRICE_DRIFT');
  }

  if (live.quality !== undefined && live.quality !== snap.quality) {
    reasons.push('QUALITY_CHANGED');
  }
  if (live.sentinel !== undefined && live.sentinel !== snap.sentinel) {
    reasons.push('SENTINEL_CHANGED');
  }
  if (live.regime !== undefined && live.regime !== snap.regime) {
    reasons.push('REGIME_CHANGED');
  }
  if (
    live.referenceSourceKind !== undefined &&
    live.referenceSourceKind !== snap.referenceSourceKind
  ) {
    reasons.push('SOURCE_CHANGED');
  }
  if (
    live.referenceState !== undefined &&
    live.referenceState !== snap.referenceState
  ) {
    reasons.push('REFERENCE_STATE_CHANGED');
  }
  if (
    live.effectiveMaxLeverage !== undefined &&
    live.effectiveMaxLeverage !== snap.effectiveMaxLeverage
  ) {
    reasons.push('CAP_CHANGED');
  }
  if (live.canOpen !== undefined && live.canOpen !== snap.canOpen) {
    reasons.push('TRADABILITY_CHANGED');
  }

  return reasons;
}

/** Whole seconds since the snapshot was generated; never negative. */
export function analysisAgeSec(generatedAtSec: number, nowMs: number): number {
  return Math.max(0, Math.floor(nowMs / 1000 - generatedAtSec));
}

/**
 * Human copy for OUTDATED reasons (directive §7: staleness is named, never
 * mysterious). Short noun phrases; the UI joins them with " · ".
 */
export const REASON_LABELS: Record<FreshnessReason, string> = {
  ORDER_CHANGED: 'order changed',
  AGE_LIMIT: 'age limit',
  PRICE_DRIFT: 'price moved',
  QUALITY_CHANGED: 'feed quality changed',
  SENTINEL_CHANGED: 'sentinel changed',
  REGIME_CHANGED: 'session changed',
  SOURCE_CHANGED: 'price source changed',
  REFERENCE_STATE_CHANGED: 'reference state changed',
  CAP_CHANGED: 'leverage cap changed',
  TRADABILITY_CHANGED: 'tradability changed',
};

/** "price moved · sentinel changed" -- for OUTDATED badges and tooltips. */
export function staleReasonsLabel(reasons: readonly FreshnessReason[]): string {
  if (reasons.length === 0) return '';
  return reasons.map((r) => REASON_LABELS[r]).join(' \u00b7 ');
}

/** Order-sensitive equality; the evaluator's order is deterministic. */
export function sameReasons(
  a: readonly FreshnessReason[],
  b: readonly FreshnessReason[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
