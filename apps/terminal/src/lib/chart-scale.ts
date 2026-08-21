/**
 * Smart price scale (Chart Integrity & Smart Scaling directive).
 *
 * Problem being solved: on quiet ranges (weekend holds, 2dp tick staircase)
 * native autoscale acts as a microscope -- a $0.02 wobble on a $190 stock
 * fills the whole pane and reads like a crash. The fix is VIEWPORT-ONLY:
 * a minimum display range for the price axis. Candle DATA is never touched;
 * a doji stays a doji (~1px), the axis around it just refuses to zoom into
 * noise.
 *
 * minimumDisplayRange = max(
 *   tick term:  tickSize x TICK_MULT          (2dp staircase relief),
 *   ATR term:   ATR(completed bars) x ATR_MULT (data-calibrated),
 *   bps floor:  price x floorBps(timeframe)    (safety net),
 * )
 *
 * Hysteresis (ScaleGovernor): expansion applies immediately (a real move
 * must never be visually clipped); contraction waits for a bar rollover so
 * the axis never breathes tick-by-tick. Stats reset on symbol|interval
 * switch -- no cross-market leaks.
 */

export const TICK_SIZE = 0.01;
/** Ticks of staircase relief: 12 ticks = $0.12 at the 2dp tick. */
const TICK_MULT = 12;
/** Multiple of ATR the window must show. */
const ATR_MULT = 2.5;
/** Minimum completed bars before the ATR term participates. */
const ATR_MIN_BARS = 5;
const ATR_WINDOW = 20;

/** Per-timeframe minimum range as basis points of price (safety net). */
const FLOOR_BPS: ReadonlyArray<readonly [number, number]> = [
  [60, 10],
  [300, 15],
  [900, 20],
  [3600, 30],
  [14400, 45],
  [86400, 60],
];

export function floorBpsForInterval(intervalSec: number): number {
  let bps = FLOOR_BPS[0]![1];
  for (const [sec, b] of FLOOR_BPS) {
    if (intervalSec >= sec) bps = b;
  }
  return bps;
}

export interface CandleLike {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * Mean true range over the last `n` COMPLETED bars. The final array element
 * is the LIVE bar and is excluded -- the scale statistic must come from
 * canonical closed bars only (animation/live wobble never feeds the scale).
 * Returns null below ATR_MIN_BARS completed bars.
 */
export function atrFromCandles(
  candles: readonly CandleLike[] | undefined,
  n: number = ATR_WINDOW,
): number | null {
  if (!candles || candles.length < ATR_MIN_BARS + 1) return null;
  const completed = candles.slice(0, -1);
  const start = Math.max(1, completed.length - n);
  let sum = 0;
  let count = 0;
  for (let i = start; i < completed.length; i++) {
    const cur = completed[i]!;
    const prevClose = completed[i - 1]!.c;
    const tr = Math.max(
      cur.h - cur.l,
      Math.abs(cur.h - prevClose),
      Math.abs(cur.l - prevClose),
    );
    if (Number.isFinite(tr) && tr >= 0) {
      sum += tr;
      count += 1;
    }
  }
  if (count < ATR_MIN_BARS - 1) return null;
  return sum / count;
}

export interface MinRangeInputs {
  /** Last canonical close (reference magnitude for the bps floor). */
  price: number;
  /** Mean true range of completed bars; null when history is too short. */
  atr: number | null;
  intervalSec: number;
  tickSize?: number;
}

/** The minimum price span the viewport may display (native price units). */
export function computeMinDisplayRange(i: MinRangeInputs): number {
  const tick = i.tickSize ?? TICK_SIZE;
  const price = Number.isFinite(i.price) && i.price > 0 ? i.price : 0;
  const tickTerm = tick * TICK_MULT;
  const atrTerm = i.atr !== null && Number.isFinite(i.atr) && i.atr > 0 ? i.atr * ATR_MULT : 0;
  const bpsTerm = price * (floorBpsForInterval(i.intervalSec) / 10000);
  return Math.max(tickTerm, atrTerm, bpsTerm);
}

export interface PriceWindow {
  minValue: number;
  maxValue: number;
}

/**
 * Expand [min, max] symmetrically to at least minRange. When the data span
 * already satisfies the floor the ORIGINAL values pass through bit-exact:
 * a real range (say a high of exactly 101) is never nudged, scaled or
 * "improved". Guard clamps keep the window above zero for degenerate input.
 */
export function expandRange(min: number, max: number, minRange: number): PriceWindow {
  const span = max - min;
  if (!Number.isFinite(span) || span >= minRange) return { minValue: min, maxValue: max };
  const pad = (minRange - span) / 2;
  let lo = min - pad;
  let hi = max + pad;
  if (lo < 0) {
    hi -= lo;
    lo = 0;
  }
  return { minValue: lo, maxValue: hi };
}

/**
 * Hysteresis for the minimum display range.
 * - key change (symbol|interval): full reset to the fresh requirement.
 * - mid-bar: only expansion is adopted (never contract while ticks stream).
 * - bar rollover: contraction allowed, straight to the fresh requirement.
 */
export class ScaleGovernor {
  private key: string | null = null;
  private minRange = 0;

  apply(key: string, needed: number, isRollover: boolean): number {
    const safe = Number.isFinite(needed) && needed > 0 ? needed : 0;
    if (this.key !== key) {
      this.key = key;
      this.minRange = safe;
    } else if (safe > this.minRange) {
      this.minRange = safe;
    } else if (isRollover) {
      this.minRange = safe;
    }
    return this.minRange;
  }

  get current(): number {
    return this.minRange;
  }
}
