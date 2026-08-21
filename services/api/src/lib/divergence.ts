/**
 * Mark-vs-reference divergence tracker (Reference Engine V2 P1, directive
 * section 12). Deterministic, fed once per engine tick for every REAL
 * market that has both a mark and a reference. Tracks the live gap, its
 * direction, how long it has persisted above the sustained threshold, and
 * a rolling EWMA so a brief spike and a chronic drift are distinguishable.
 *
 * Consumers: Reference Quality (demotion input), Sentinel (persistent
 * divergence finding), reference-health observability. AI only explains
 * these numbers; nothing here predicts price.
 */

/** |divergence| above this counts toward the sustained counter. */
export const DIVERGENCE_SUSTAIN_BPS = 50;
/** EWMA smoothing factor per tick (2s cadence -> ~20s half-life). */
export const DIVERGENCE_EWMA_ALPHA = 0.1;

export interface DivergenceSnapshot {
  /** signed bps, positive = mark above reference */
  bps: number;
  /** signed dollars, positive = mark above reference */
  usd: number;
  direction: "MARK_ABOVE" | "MARK_BELOW" | "CONVERGED";
  /** consecutive ticks with |bps| >= DIVERGENCE_SUSTAIN_BPS */
  sustainedTicks: number;
  /** EWMA of |bps| -- chronic drift detector */
  rollingAbsBps: number;
  /** EWMA of SIGNED bps -- the funding premium input (V2 P2): persistent
      premium stays positive, persistent discount negative, noise nets out */
  rollingSignedBps: number;
  /** unix ms of the last update */
  updatedAtMs: number;
}

const trackers = new Map<string, DivergenceSnapshot>();

/** Called once per engine tick per REAL market. Pure math + map write. */
export function observeDivergence(
  symbol: string,
  markUsd: number,
  refUsd: number,
  nowMs: number,
): DivergenceSnapshot {
  const prev = trackers.get(symbol);
  const usd = Math.round((markUsd - refUsd) * 100) / 100;
  // Round to 0.1bps FIRST and decide on the rounded value: the reported
  // number and the sustain/direction decisions share one truth (a raw
  // 49.9999999 from float noise must count as the 50.0 it displays as).
  const bpsRaw = refUsd > 0 ? ((markUsd - refUsd) / refUsd) * 10000 : 0;
  const bps = Math.round(bpsRaw * 10) / 10;
  const absBps = Math.abs(bps);
  const snap: DivergenceSnapshot = {
    bps,
    usd,
    direction:
      absBps < 1 ? "CONVERGED" : bps > 0 ? "MARK_ABOVE" : "MARK_BELOW",
    sustainedTicks:
      absBps >= DIVERGENCE_SUSTAIN_BPS ? (prev?.sustainedTicks ?? 0) + 1 : 0,
    rollingAbsBps:
      Math.round(
        (prev
          ? prev.rollingAbsBps * (1 - DIVERGENCE_EWMA_ALPHA) +
            absBps * DIVERGENCE_EWMA_ALPHA
          : absBps) * 10,
      ) / 10,
    rollingSignedBps:
      Math.round(
        (prev
          ? prev.rollingSignedBps * (1 - DIVERGENCE_EWMA_ALPHA) +
            bps * DIVERGENCE_EWMA_ALPHA
          : bps) * 10,
      ) / 10,
    updatedAtMs: nowMs,
  };
  trackers.set(symbol, snap);
  return snap;
}

export function getDivergence(symbol: string): DivergenceSnapshot | null {
  return trackers.get(symbol) ?? null;
}

/** Test seam. */
export function resetDivergence(symbol?: string): void {
  if (symbol) trackers.delete(symbol);
  else trackers.clear();
}
