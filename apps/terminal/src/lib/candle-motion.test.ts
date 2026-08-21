import { describe, expect, it } from 'vitest';
import type { CandlestickData, UTCTimestamp } from 'lightweight-charts';
import { CandleMotion, motionDuration } from './candle-motion';

/**
 * Chart motion directive, section 22: controlled-input sequences.
 * The harness fakes the clock and rAF so travel is driven frame by frame;
 * `apply` output is the exact stream of bars the chart would paint.
 */
function makeHarness(opts?: { reduced?: boolean }) {
  const h = {
    now: 0,
    pending: new Map<number, (t: number) => void>(),
    nextId: 1,
    applied: [] as CandlestickData[],
    reduced: opts?.reduced ?? false,
    /** Advance the clock and fire the queued frame batch. */
    step(ms: number) {
      h.now += ms;
      const cbs = [...h.pending.values()];
      h.pending.clear();
      for (const cb of cbs) cb(h.now);
    },
    hasPending: () => h.pending.size > 0,
    lastBar: () => h.applied[h.applied.length - 1]!,
  };
  const motion = new CandleMotion({
    apply: (b) => h.applied.push(b),
    now: () => h.now,
    raf: (cb) => {
      const id = h.nextId++;
      h.pending.set(id, cb);
      return id;
    },
    caf: (id) => {
      h.pending.delete(id);
    },
    reducedMotion: () => h.reduced,
  });
  return { h, motion };
}

const bar = (t: number, o: number, hi: number, lo: number, c: number): CandlestickData => ({
  time: t as UTCTimestamp,
  open: o,
  high: hi,
  low: lo,
  close: c,
});

function assertValid(b: CandlestickData) {
  expect(b.high).toBeGreaterThanOrEqual(Math.max(b.open, b.close));
  expect(b.low).toBeLessThanOrEqual(Math.min(b.open, b.close));
}

describe('CandleMotion', () => {
  it('snap applies canonical immediately and schedules no frames', () => {
    const { h, motion } = makeHarness();
    const b = bar(60, 225.0, 225.2, 224.9, 225.1);
    motion.snap(b);
    expect(h.applied).toEqual([b]);
    expect(h.hasPending()).toBe(false);
  });

  it('same-bar uptick travels monotonically and converges EXACTLY on canonical', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.2, 224.9, 225.1));
    motion.retarget(bar(60, 225.0, 225.31, 224.9, 225.31), 10);
    let prev = 225.1;
    let guard = 0;
    while (h.hasPending() && guard++ < 100) {
      h.step(16);
      const b = h.lastBar();
      // no overshoot, monotone travel upward, always a valid candle
      expect(b.close).toBeGreaterThanOrEqual(prev);
      expect(b.close).toBeLessThanOrEqual(225.31);
      assertValid(b);
      prev = b.close;
    }
    const final = h.lastBar();
    expect(final.close).toBe(225.31);
    expect(final.high).toBe(225.31);
    expect(final.low).toBe(224.9);
    expect(final.open).toBe(225.0);
    expect(h.hasPending()).toBe(false);
  });

  it('downtick travels downward without overshoot', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.3, 225.35, 225.25, 225.31));
    motion.retarget(bar(60, 225.3, 225.35, 225.18, 225.18), 10);
    let prev = 225.31;
    let guard = 0;
    while (h.hasPending() && guard++ < 100) {
      h.step(16);
      const b = h.lastBar();
      expect(b.close).toBeLessThanOrEqual(prev);
      expect(b.close).toBeGreaterThanOrEqual(225.18);
      assertValid(b);
      prev = b.close;
    }
    expect(h.lastBar().close).toBe(225.18);
  });

  it('mid-flight retarget continues from the rendered value -- no queue, no restart', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    motion.retarget(bar(60, 225.0, 225.3, 224.9, 225.3), 10);
    h.step(30); // partway through the travel
    const mid = h.lastBar().close;
    expect(mid).toBeGreaterThan(225.1);
    expect(mid).toBeLessThan(225.3);

    // Newest truth arrives mid-flight: retarget 225.45 from wherever we are.
    motion.retarget(bar(60, 225.0, 225.45, 224.9, 225.45), 10);
    h.step(16);
    const afterRetarget = h.lastBar().close;
    // continuity: picks up from mid, never jumps back toward the old start
    expect(afterRetarget).toBeGreaterThanOrEqual(mid - 1e-9);
    let guard = 0;
    while (h.hasPending() && guard++ < 100) h.step(16);
    // one animation only: converged on the NEWEST target, nothing queued
    expect(h.lastBar().close).toBe(225.45);
    expect(h.hasPending()).toBe(false);
  });

  it('rapid sequence 225.10 -> 225.30 -> 225.18 -> 225.42 lands exactly on the last truth', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.1, 225.1, 225.1, 225.1));
    motion.retarget(bar(60, 225.1, 225.3, 225.1, 225.3), 10);
    h.step(20);
    motion.retarget(bar(60, 225.1, 225.3, 225.1, 225.18), 10);
    h.step(20);
    motion.retarget(bar(60, 225.1, 225.42, 225.1, 225.42), 10);
    let guard = 0;
    while (h.hasPending() && guard++ < 200) {
      h.step(16);
      assertValid(h.lastBar());
    }
    const final = h.lastBar();
    expect(final.close).toBe(225.42);
    expect(final.high).toBe(225.42);
  });

  it('a wick the body never visited still travels to the TRUE extreme (retarget down)', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    // tick A: new high 225.31
    motion.retarget(bar(60, 225.0, 225.31, 224.9, 225.31), 10);
    h.step(20); // body only partway up
    // tick B: price came back to 225.18 -- but the 225.31 print HAPPENED,
    // so canonical high stays 225.31 and the rendered wick must reach it.
    motion.retarget(bar(60, 225.0, 225.31, 224.9, 225.18), 10);
    let guard = 0;
    while (h.hasPending() && guard++ < 200) {
      h.step(16);
      assertValid(h.lastBar());
    }
    const final = h.lastBar();
    expect(final.high).toBe(225.31);
    expect(final.close).toBe(225.18);
  });

  it('a different bar time snaps instantly (rollover / market switch), cancelling flight', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    motion.retarget(bar(60, 225.0, 225.5, 224.9, 225.5), 10);
    h.step(16); // mid-flight
    const next = bar(120, 340.0, 340.2, 339.9, 340.1); // discontinuity
    motion.retarget(next, 10);
    expect(h.lastBar()).toEqual(next); // canonical, immediately
    expect(h.hasPending()).toBe(false); // old flight cancelled, none queued
  });

  it('reduced motion applies canonical instantly, never scheduling frames', () => {
    const { h, motion } = makeHarness({ reduced: true });
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    const b = bar(60, 225.0, 225.31, 224.9, 225.31);
    motion.retarget(b, 10);
    expect(h.lastBar()).toEqual(b);
    expect(h.hasPending()).toBe(false);
  });

  it('a flat tick (STALE reference) stays idle -- zero RAF churn', () => {
    const { h, motion } = makeHarness();
    const b = bar(60, 225.0, 225.2, 224.9, 225.1);
    motion.snap(b);
    motion.retarget(bar(60, 225.0, 225.2, 224.9, 225.1), 10);
    expect(h.lastBar().close).toBe(225.1);
    expect(h.hasPending()).toBe(false);
  });

  it('dispose cancels a pending flight; nothing paints afterwards', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    motion.retarget(bar(60, 225.0, 225.5, 224.9, 225.5), 10);
    expect(h.hasPending()).toBe(true);
    const painted = h.applied.length;
    motion.dispose();
    expect(h.hasPending()).toBe(false);
    h.step(16);
    expect(h.applied.length).toBe(painted);
  });

  it('a same-time OPEN change is a correction, not a price move -- it snaps', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    motion.retarget(bar(60, 225.0, 225.5, 224.9, 225.5), 10);
    h.step(16); // mid-flight
    const corrected = bar(60, 224.8, 225.5, 224.7, 225.4); // replayed bar
    motion.retarget(corrected, 10);
    expect(h.lastBar()).toEqual(corrected); // canonical, immediately
    expect(h.hasPending()).toBe(false); // flight cancelled, none queued
  });

  it('non-finite input mid-flight cancels the flight and rests on the last ACCEPTED truth', () => {
    const { h, motion } = makeHarness();
    motion.snap(bar(60, 225.0, 225.1, 224.9, 225.1));
    const truth = bar(60, 225.0, 225.5, 224.9, 225.5);
    motion.retarget(truth, 10);
    h.step(16); // mid-flight, rendered below 225.5
    motion.retarget(bar(60, 225.0, Number.NaN, 224.9, 225.6), 10);
    expect(h.lastBar()).toEqual(truth); // deterministic: last good truth
    expect(h.hasPending()).toBe(false);
    for (const b of h.applied) {
      expect(Number.isFinite(b.open)).toBe(true);
      expect(Number.isFinite(b.high)).toBe(true);
      expect(Number.isFinite(b.low)).toBe(true);
      expect(Number.isFinite(b.close)).toBe(true);
    }
  });

  it('retarget before any snap initializes via snap', () => {
    const { h, motion } = makeHarness();
    const b = bar(60, 225.0, 225.2, 224.9, 225.1);
    motion.retarget(b, 10);
    expect(h.applied).toEqual([b]);
    expect(h.hasPending()).toBe(false);
  });

  it('non-finite input before any state paints nothing', () => {
    const { h, motion } = makeHarness();
    motion.retarget(bar(60, Number.NaN, 225.2, 224.9, 225.1), 10);
    expect(h.applied).toEqual([]);
    expect(h.hasPending()).toBe(false);
  });
});

describe('motionDuration (adaptive, tightly bounded)', () => {
  it('tiny moves are near-immediate (~80ms floor)', () => {
    expect(motionDuration(0.01, 10, 225)).toBeLessThan(100);
    expect(motionDuration(0.01, 10, 225)).toBeGreaterThanOrEqual(80);
  });
  it('normal moves land in the 100-150ms band', () => {
    const d = motionDuration(0.5, 10, 225); // 5% of the visible range
    expect(d).toBeGreaterThan(100);
    expect(d).toBeLessThan(150);
  });
  it('large and abnormal moves cap at 220ms -- the chart never lags truth', () => {
    expect(motionDuration(2, 10, 225)).toBe(220);
    expect(motionDuration(500, 10, 225)).toBe(220); // huge legitimate gap
  });
  it('falls back to a 1%-of-price scale when the range is unknown', () => {
    expect(motionDuration(0.001, null, 100)).toBeLessThan(100);
    expect(motionDuration(5, null, 100)).toBe(220);
  });
});
