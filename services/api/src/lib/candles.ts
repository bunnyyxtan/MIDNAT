/**
 * Pure candle math + invariant enforcement (Chart Integrity directive).
 *
 * Financial rule: a candle that reaches storage, aggregation or the wire is
 * either valid or it does not exist. Validity means finite positive numbers,
 * low <= min(open, close), high >= max(open, close), low <= high, and a
 * timestamp aligned to its bucket. Violations are never repaired silently:
 * they are dropped and reported loudly by the caller.
 *
 * Aggregation rule: a 5m/15m/1h/4h/1d bar is mathematically derived from the
 * SAME 1m series the 1m view renders -- open of the first child, close of
 * the last child, max high, min low, bucketed by t - (t % step). Gaps in
 * real history are allowed: a bucket opens on its first PRESENT child.
 */

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface CandleViolation {
  index: number;
  candle: Candle;
  reasons: string[];
}

/** Reasons this bar violates candle invariants; empty array = valid. */
export function candleViolations(c: Candle, stepSec?: number): string[] {
  const reasons: string[] = [];
  const fields = [
    ["t", c.t],
    ["o", c.o],
    ["h", c.h],
    ["l", c.l],
    ["c", c.c],
  ] as const;
  for (const [name, v] of fields) {
    if (typeof v !== "number" || !Number.isFinite(v)) reasons.push(`${name} not finite`);
  }
  if (reasons.length > 0) return reasons; // numeric garbage: no further checks
  if (!Number.isInteger(c.t) || c.t <= 0) {
    reasons.push("t not a positive integer");
  } else if (stepSec !== undefined && stepSec > 0 && c.t % stepSec !== 0) {
    reasons.push(`t not aligned to ${stepSec}s bucket`);
  }
  if (c.o <= 0 || c.h <= 0 || c.l <= 0 || c.c <= 0) reasons.push("non-positive price");
  if (c.h < Math.max(c.o, c.c)) reasons.push("high below body");
  if (c.l > Math.min(c.o, c.c)) reasons.push("low above body");
  if (c.l > c.h) reasons.push("low above high");
  return reasons;
}

export interface SanitizeResult {
  kept: Candle[];
  dropped: CandleViolation[];
}

/**
 * Order-preserving invariant scan for an ingested series. Invalid bars and
 * non-strictly-increasing timestamps are dropped and reported; valid bars
 * pass through untouched (never mutated, never "repaired").
 */
export function sanitizeSeries(series: Candle[], stepSec: number): SanitizeResult {
  const kept: Candle[] = [];
  const dropped: CandleViolation[] = [];
  for (let i = 0; i < series.length; i++) {
    const c = series[i]!;
    const reasons = candleViolations(c, stepSec);
    if (reasons.length === 0) {
      const prev = kept[kept.length - 1];
      if (prev && c.t <= prev.t) reasons.push("timestamp not strictly increasing");
    }
    if (reasons.length > 0) {
      dropped.push({ index: i, candle: c, reasons });
    } else {
      kept.push(c);
    }
  }
  return { kept, dropped };
}

/**
 * Exact aggregation of 1m bars into stepSec buckets. Pure, deterministic,
 * gap-tolerant. Input must be sorted ascending by t (engine storage order).
 * stepSec 60 returns a copy (identity view).
 */
export function aggregateCandles(oneMinute: Candle[], stepSec: number): Candle[] {
  if (stepSec === 60) return oneMinute.slice();
  const out: Candle[] = [];
  let cur: Candle | null = null;
  for (const c of oneMinute) {
    const bucket = c.t - (c.t % stepSec);
    if (!cur || cur.t !== bucket) {
      if (cur) out.push(cur);
      cur = { t: bucket, o: c.o, h: c.h, l: c.l, c: c.c };
    } else {
      cur.c = c.c;
      if (c.h > cur.h) cur.h = c.h;
      if (c.l < cur.l) cur.l = c.l;
    }
  }
  if (cur) out.push(cur);
  return out;
}
