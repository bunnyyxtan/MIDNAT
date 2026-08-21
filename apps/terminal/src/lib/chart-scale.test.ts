import { describe, expect, it } from 'vitest';
import {
  ScaleGovernor,
  atrFromCandles,
  computeMinDisplayRange,
  expandRange,
  floorBpsForInterval,
  type CandleLike,
} from './chart-scale';

const T0 = 1_755_302_400;

/** Build a 1m series around $190 where each bar moves by `move` total. */
function series(move: number, bars = 30, price = 190): CandleLike[] {
  const out: CandleLike[] = [];
  let p = price;
  for (let i = 0; i < bars; i++) {
    const o = p;
    const c = Math.round((o + (i % 2 === 0 ? move : -move)) * 100) / 100;
    out.push({
      t: T0 + i * 60,
      o,
      h: Math.max(o, c),
      l: Math.min(o, c),
      c,
    });
    p = c;
  }
  return out;
}

describe('floorBpsForInterval', () => {
  it('maps each timeframe to its documented floor', () => {
    expect(floorBpsForInterval(60)).toBe(10);
    expect(floorBpsForInterval(300)).toBe(15);
    expect(floorBpsForInterval(900)).toBe(20);
    expect(floorBpsForInterval(3600)).toBe(30);
    expect(floorBpsForInterval(14400)).toBe(45);
    expect(floorBpsForInterval(86400)).toBe(60);
  });
  it('falls back sanely between and below known steps', () => {
    expect(floorBpsForInterval(120)).toBe(10);
    expect(floorBpsForInterval(30)).toBe(10);
  });
});

describe('atrFromCandles', () => {
  it('returns null with too little history', () => {
    expect(atrFromCandles(undefined)).toBeNull();
    expect(atrFromCandles(series(0.05, 4))).toBeNull();
  });
  it('excludes the live bar from the statistic', () => {
    const s = series(0.02, 30);
    // Give the LIVE bar an absurd wobble; ATR must not move.
    const spiked = [...s.slice(0, -1), { ...s[s.length - 1]!, h: 400, l: 1 }];
    expect(atrFromCandles(spiked)).toBeCloseTo(atrFromCandles(s)!, 10);
  });
  it('measures the move scale of completed bars', () => {
    const atr = atrFromCandles(series(0.02, 30));
    expect(atr).not.toBeNull();
    expect(atr!).toBeGreaterThan(0.015);
    expect(atr!).toBeLessThan(0.05);
  });
});

describe('computeMinDisplayRange -- controlled prices at $190 (directive section 26)', () => {
  const cases: Array<{ move: number }> = [
    { move: 0.001 },
    { move: 0.01 },
    { move: 0.02 },
    { move: 0.12 },
    { move: 1.12 },
  ];

  it('never zooms into micro-noise: every 1m window shows at least the bps floor', () => {
    for (const { move } of cases) {
      const atr = atrFromCandles(series(move));
      const range = computeMinDisplayRange({ price: 190, atr, intervalSec: 60 });
      // 1m floor: max($0.12 tick term, 190 x 10bps = $0.19)
      expect(range).toBeGreaterThanOrEqual(0.19);
    }
  });

  it('is monotonic: larger true movement never yields a smaller window', () => {
    let prev = 0;
    for (const { move } of cases) {
      const atr = atrFromCandles(series(move));
      const range = computeMinDisplayRange({ price: 190, atr, intervalSec: 60 });
      expect(range).toBeGreaterThanOrEqual(prev);
      prev = range;
    }
  });

  it('lets real volatility dominate the floors', () => {
    const atr = atrFromCandles(series(1.12));
    const range = computeMinDisplayRange({ price: 190, atr, intervalSec: 60 });
    expect(range).toBeGreaterThan(2); // ~2.5 x ATR(~1.12)
    expect(range).toBeLessThan(6); // restrained: not a canyon
  });

  it('flat market (zero movement) still gets the static floor, not a microscope', () => {
    const flat: CandleLike[] = Array.from({ length: 30 }, (_, i) => ({
      t: T0 + i * 60,
      o: 190,
      h: 190,
      l: 190,
      c: 190,
    }));
    const range = computeMinDisplayRange({
      price: 190,
      atr: atrFromCandles(flat),
      intervalSec: 60,
    });
    expect(range).toBeCloseTo(0.19, 10); // 190 x 10bps beats the $0.12 tick term
  });

  it('scales the safety floor with the timeframe', () => {
    const r1m = computeMinDisplayRange({ price: 190, atr: null, intervalSec: 60 });
    const r1h = computeMinDisplayRange({ price: 190, atr: null, intervalSec: 3600 });
    const r1d = computeMinDisplayRange({ price: 190, atr: null, intervalSec: 86400 });
    expect(r1m).toBeCloseTo(0.19, 10);
    expect(r1h).toBeCloseTo(0.57, 10);
    expect(r1d).toBeCloseTo(1.14, 10);
  });
});

describe('expandRange', () => {
  it('passes a satisfying range through bit-exact (animation contamination guard)', () => {
    // Data high is EXACTLY 101; a window already wide enough must not touch it.
    const w = expandRange(99.0, 101.0, 0.5);
    expect(w.minValue).toBe(99.0);
    expect(w.maxValue).toBe(101.0);
  });

  it('expands symmetrically around the data midpoint', () => {
    const w = expandRange(189.99, 190.01, 0.19);
    expect(w.maxValue - w.minValue).toBeCloseTo(0.19, 10);
    expect((w.minValue + w.maxValue) / 2).toBeCloseTo(190.0, 10);
    // the true extremes stay inside the window
    expect(w.minValue).toBeLessThanOrEqual(189.99);
    expect(w.maxValue).toBeGreaterThanOrEqual(190.01);
  });

  it('handles a degenerate flat window (doji stays truthful, axis does not)', () => {
    const w = expandRange(190, 190, 0.19);
    expect(w.maxValue - w.minValue).toBeCloseTo(0.19, 10);
    expect((w.minValue + w.maxValue) / 2).toBeCloseTo(190, 10);
  });

  it('never crosses zero (shift preserves the span exactly)', () => {
    const w = expandRange(0.02, 0.03, 1);
    expect(w.minValue).toBe(0);
    expect(w.maxValue - w.minValue).toBeCloseTo(1, 10);
    // true extremes remain inside the window
    expect(w.maxValue).toBeGreaterThanOrEqual(0.03);
  });
});

describe('ScaleGovernor -- hysteresis', () => {
  it('expands promptly mid-bar', () => {
    const g = new ScaleGovernor();
    expect(g.apply('NVDA|1m', 0.19, false)).toBeCloseTo(0.19, 10);
    expect(g.apply('NVDA|1m', 0.5, false)).toBeCloseTo(0.5, 10);
  });

  it('never contracts mid-bar (no per-tick breathing)', () => {
    const g = new ScaleGovernor();
    g.apply('NVDA|1m', 0.5, false);
    expect(g.apply('NVDA|1m', 0.19, false)).toBeCloseTo(0.5, 10);
    expect(g.apply('NVDA|1m', 0.3, false)).toBeCloseTo(0.5, 10);
  });

  it('contracts on bar rollover', () => {
    const g = new ScaleGovernor();
    g.apply('NVDA|1m', 0.5, false);
    expect(g.apply('NVDA|1m', 0.19, true)).toBeCloseTo(0.19, 10);
  });

  it('resets on market switch -- no cross-market leak', () => {
    const g = new ScaleGovernor();
    g.apply('NVDA|1m', 5.0, false);
    expect(g.apply('HOOD|1m', 0.19, false)).toBeCloseTo(0.19, 10);
  });

  it('resets on timeframe switch', () => {
    const g = new ScaleGovernor();
    g.apply('NVDA|1d', 3.0, false);
    expect(g.apply('NVDA|1m', 0.19, false)).toBeCloseTo(0.19, 10);
  });
});
