/**
 * Presentation-only live-candle motion (chart motion directive).
 *
 * The problem: every real tick used to land as `series.update(canonical)`,
 * so the live candle, price line and axis label teleported once per poll --
 * a slideshow. This class makes the LIVE bar's geometry travel to each new
 * authoritative state instead: fast (80-220ms), ease-out cubic, no
 * overshoot, and retargetable mid-flight so the chart always chases the
 * newest truth without queueing animations.
 *
 * NON-NEGOTIABLE CONTRACT (financial rule):
 * - Authoritative market state is NEVER touched here. The react-query data,
 *   header quote, order flow, PnL, receipts -- all read real engine values
 *   that update immediately when a tick arrives.
 * - Mid-flight bars pushed through `apply` are PIXELS ONLY, never market
 *   observations. Every animation converges EXACTLY on the canonical OHLC
 *   (the final frame applies the target values verbatim), so the chart is
 *   byte-identical to truth whenever it is at rest.
 * - Canonical candle storage lives server-side; nothing here is persisted.
 *
 * Motion design:
 * - The (high, low, close) triple travels together under one clock/easing;
 *   open is fixed at bar birth. Because start and target both satisfy
 *   high >= close >= low and the channels share the easing factor, every
 *   interpolated bar is a valid candle -- a belt clamp guards float grazes.
 *   A wick the body never visits (retarget skipped the trip) still travels
 *   to the true extreme: highs/lows are truth from real ticks, so they are
 *   always shown, just via the same fast transition.
 * - Any discontinuity (bar rollover, market switch, timeframe switch,
 *   reduced motion, non-finite input) SNAPS to canonical instantly.
 * - Duration adapts to travel distance relative to the visible price range
 *   (tiny moves ~80ms, large moves capped at 220ms) so small ticks feel
 *   immediate and big moves visibly travel without ever lagging truth.
 * - Chart-side observers (crosshair readout, autoscale) naturally see the
 *   rendered geometry; they are presentation consumers. Nothing routes the
 *   visual series back into authoritative or execution state.
 */
import type { CandlestickData } from 'lightweight-charts';

const MIN_MS = 80;
const MAX_MS = 220;
/** ms added per 100% of the visible range travelled (then capped). */
const RANGE_GAIN = 700;

/**
 * Bounded adaptive duration. `visibleRange` is the price span currently on
 * screen (native units, any scale mode); falls back to 1% of price when the
 * chart cannot report a range yet.
 */
export function motionDuration(
  absMove: number,
  visibleRange: number | null,
  price: number,
): number {
  const range =
    visibleRange !== null && Number.isFinite(visibleRange) && visibleRange > 0
      ? visibleRange
      : Math.max(Math.abs(price) * 0.01, 1e-9);
  const norm = Math.min(1, absMove / range);
  return Math.min(MAX_MS, MIN_MS + norm * RANGE_GAIN);
}

/** Fast initial response, clean convergence, zero overshoot. */
function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

let mql: MediaQueryList | null = null;
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  mql ??= window.matchMedia('(prefers-reduced-motion: reduce)');
  return mql.matches;
}

interface Triple {
  h: number;
  l: number;
  c: number;
}

export interface CandleMotionDeps {
  /** Pushes a bar into the chart series. Mid-flight bars are pixels only. */
  apply: (bar: CandlestickData) => void;
  /** Injectable for tests. Defaults: performance.now / window rAF / live media query. */
  now?: () => number;
  raf?: (cb: (t: number) => void) => number;
  caf?: (id: number) => void;
  reducedMotion?: () => boolean;
}

export class CandleMotion {
  private readonly applyBar: (bar: CandlestickData) => void;
  private readonly now: () => number;
  private readonly raf: (cb: (t: number) => void) => number;
  private readonly caf: (id: number) => void;
  private readonly reduced: () => boolean;

  private time: CandlestickData['time'] | null = null;
  private open = 0;
  private start: Triple = { h: 0, l: 0, c: 0 };
  private target: Triple = { h: 0, l: 0, c: 0 };
  private rendered: Triple = { h: 0, l: 0, c: 0 };
  private t0 = 0;
  private duration = 0;
  private rafId: number | null = null;

  constructor(deps: CandleMotionDeps) {
    this.applyBar = deps.apply;
    this.now = deps.now ?? (() => performance.now());
    this.raf = deps.raf ?? ((cb) => window.requestAnimationFrame(cb));
    this.caf = deps.caf ?? ((id) => window.cancelAnimationFrame(id));
    this.reduced = deps.reducedMotion ?? prefersReducedMotion;
  }

  /**
   * Immediate canonical apply; resets all motion state around `bar`.
   * Used at bar birth, market/timeframe switch, reduced motion, and any
   * other discontinuity -- never animate across contexts.
   */
  snap(bar: CandlestickData): void {
    this.stop();
    this.time = bar.time;
    this.open = bar.open;
    const t: Triple = { h: bar.high, l: bar.low, c: bar.close };
    this.start = { ...t };
    this.target = { ...t };
    this.rendered = { ...t };
    this.applyBar(bar);
  }

  /**
   * New authoritative state for the live bar. Same-bar changes travel;
   * a different bar time is a discontinuity and snaps. Calling this while
   * a previous travel is mid-flight retargets FROM the currently rendered
   * values -- no queue, no finishing the old animation first.
   */
  retarget(bar: CandlestickData, visibleRange: number | null): void {
    if (
      !Number.isFinite(bar.open) ||
      !Number.isFinite(bar.high) ||
      !Number.isFinite(bar.low) ||
      !Number.isFinite(bar.close)
    ) {
      // Invalid authoritative input: never forward it to the chart and
      // never keep flying toward a stale target. Deterministically rest
      // on the last ACCEPTED truth instead.
      this.finishAtTarget();
      return;
    }
    if (this.reduced() || this.time === null || this.time !== bar.time) {
      this.snap(bar);
      return;
    }
    const eps = Math.max(Math.abs(bar.close) * 1e-9, 1e-9);
    if (Math.abs(bar.open - this.open) >= eps) {
      // Same time but a different open: the bar was corrected or replayed
      // upstream. That is a discontinuity, not a price move -- birth open
      // is immutable inside an animation, so reinitialize around truth.
      this.snap(bar);
      return;
    }
    const next: Triple = { h: bar.high, l: bar.low, c: bar.close };
    if (
      Math.abs(next.c - this.rendered.c) < eps &&
      Math.abs(next.h - this.rendered.h) < eps &&
      Math.abs(next.l - this.rendered.l) < eps
    ) {
      // Nothing to travel (e.g. STALE reference holding flat): commit the
      // canonical bar exactly and stay idle -- zero RAF churn between ticks.
      this.stop();
      this.start = { ...next };
      this.target = { ...next };
      this.rendered = { ...next };
      this.applyBar(bar);
      return;
    }
    this.start = { ...this.rendered };
    this.target = next;
    this.duration = motionDuration(
      Math.abs(next.c - this.rendered.c),
      visibleRange,
      bar.close,
    );
    this.t0 = this.now();
    if (this.rafId === null) this.rafId = this.raf(this.frame);
  }

  /** Cancel any pending frame. Call on unmount/chart teardown. */
  dispose(): void {
    this.stop();
  }

  private stop(): void {
    if (this.rafId !== null) {
      this.caf(this.rafId);
      this.rafId = null;
    }
  }

  /** Cancel any flight and rest EXACTLY on the last accepted truth. */
  private finishAtTarget(): void {
    this.stop();
    if (this.time === null) return;
    this.rendered = { ...this.target };
    this.applyBar({
      time: this.time,
      open: this.open,
      high: this.target.h,
      low: this.target.l,
      close: this.target.c,
    });
  }

  private readonly frame = (): void => {
    this.rafId = null;
    if (this.time === null) return;
    const t = this.duration <= 0 ? 1 : (this.now() - this.t0) / this.duration;
    if (t >= 1) {
      // Converge EXACTLY on canonical -- the resting chart never drifts
      // from truth by even a float bit.
      this.finishAtTarget();
      return;
    }
    const e = easeOutCubic(Math.max(0, t));
    const h = this.start.h + (this.target.h - this.start.h) * e;
    const l = this.start.l + (this.target.l - this.start.l) * e;
    const c = this.start.c + (this.target.c - this.start.c) * e;
    // Candle validity belt: floats can graze; never paint an impossible bar.
    const high = Math.max(h, this.open, c);
    const low = Math.min(l, this.open, c);
    this.rendered = { h: high, l: low, c };
    this.applyBar({ time: this.time, open: this.open, high, low, close: c });
    this.rafId = this.raf(this.frame);
  };
}
