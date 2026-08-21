import { describe, expect, it } from "vitest";
import {
  aggregateCandles,
  candleViolations,
  sanitizeSeries,
  type Candle,
} from "./candles";

const T0 = 1_755_302_400; // aligned to 1d, so aligned to every smaller step

function bar(t: number, o: number, h: number, l: number, c: number): Candle {
  return { t, o, h, l, c };
}

/** Deterministic rng for the property test. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Random VALID 1m walk with occasional gaps, like real Benchmarks history. */
function randomSeries(seed: number, n: number): Candle[] {
  const rng = mulberry32(seed);
  const out: Candle[] = [];
  let price = 190;
  let t = T0;
  for (let i = 0; i < n; i++) {
    if (rng() < 0.07) t += 60 * (1 + Math.floor(rng() * 5)); // gap
    const o = price;
    const c = round2(o * (1 + (rng() - 0.5) * 0.004));
    const h = round2(Math.max(o, c) * (1 + rng() * 0.001));
    const l = round2(Math.min(o, c) * (1 - rng() * 0.001));
    out.push(bar(t, round2(o), h, l, c));
    price = c;
    t += 60;
  }
  return out;
}

describe("candleViolations", () => {
  it("accepts a valid bar", () => {
    expect(candleViolations(bar(T0, 190, 191, 189.5, 190.4), 60)).toEqual([]);
  });

  it("rejects every non-finite field", () => {
    for (const patch of [
      { o: Number.NaN },
      { h: Number.POSITIVE_INFINITY },
      { l: Number.NEGATIVE_INFINITY },
      { c: Number.NaN },
      { t: Number.NaN },
    ]) {
      const v = candleViolations({ ...bar(T0, 190, 191, 189, 190), ...patch }, 60);
      expect(v.length).toBeGreaterThan(0);
    }
  });

  it("rejects non-positive prices", () => {
    expect(candleViolations(bar(T0, 0, 1, 0.5, 1), 60)).toContain("non-positive price");
    expect(candleViolations(bar(T0, -5, 1, 0.5, 1), 60)).toContain("non-positive price");
  });

  it("rejects high below body and low above body", () => {
    expect(candleViolations(bar(T0, 190, 189.9, 189, 190.5), 60)).toContain(
      "high below body",
    );
    expect(candleViolations(bar(T0, 190, 191, 190.2, 190.1), 60)).toContain(
      "low above body",
    );
  });

  it("rejects low above high on a degenerate bar", () => {
    // o == c so body checks alone would pass a crossed wick pair
    const v = candleViolations({ t: T0, o: 190, h: 189, l: 191, c: 190 }, 60);
    expect(v).toContain("high below body");
    expect(v).toContain("low above body");
    expect(v).toContain("low above high");
  });

  it("rejects misaligned and non-integer timestamps", () => {
    expect(candleViolations(bar(T0 + 7, 190, 191, 189, 190), 60)).toContain(
      "t not aligned to 60s bucket",
    );
    expect(candleViolations(bar(T0 + 0.5, 190, 191, 189, 190), 60)).toContain(
      "t not a positive integer",
    );
  });
});

describe("sanitizeSeries", () => {
  it("drops invalid bars and keeps valid ones in order", () => {
    const good1 = bar(T0, 190, 191, 189, 190.5);
    const badNaN = bar(T0 + 60, Number.NaN, 191, 189, 190);
    const good2 = bar(T0 + 120, 190.5, 192, 190, 191.8);
    const { kept, dropped } = sanitizeSeries([good1, badNaN, good2], 60);
    expect(kept).toEqual([good1, good2]);
    expect(dropped).toHaveLength(1);
    expect(dropped[0]!.index).toBe(1);
    expect(dropped[0]!.reasons[0]).toMatch(/not finite/);
  });

  it("drops duplicate and regressing timestamps", () => {
    const a = bar(T0, 190, 191, 189, 190.5);
    const dup = bar(T0, 190.5, 191, 190, 190.7);
    const back = bar(T0 - 60, 189, 190, 188, 189.5);
    const b = bar(T0 + 60, 190.5, 191.2, 190.1, 191);
    const { kept, dropped } = sanitizeSeries([a, dup, back, b], 60);
    expect(kept).toEqual([a, b]);
    expect(dropped.map((d) => d.reasons[0])).toEqual([
      "timestamp not strictly increasing",
      "timestamp not strictly increasing",
    ]);
  });

  it("never mutates surviving bars", () => {
    const src = randomSeries(7, 500);
    const snapshot = JSON.parse(JSON.stringify(src)) as Candle[];
    const { kept, dropped } = sanitizeSeries(src, 60);
    expect(dropped).toHaveLength(0);
    expect(kept).toEqual(snapshot);
  });
});

describe("aggregateCandles", () => {
  it("returns a copy for the 1m identity step", () => {
    const src = randomSeries(1, 50);
    const out = aggregateCandles(src, 60);
    expect(out).toEqual(src);
    expect(out).not.toBe(src);
  });

  it("aggregates a hand-built 5m bucket exactly", () => {
    const src = [
      bar(T0 + 0, 100, 101, 99.5, 100.5),
      bar(T0 + 60, 100.5, 102, 100.4, 101.9),
      bar(T0 + 120, 101.9, 101.9, 100.8, 101),
      bar(T0 + 180, 101, 101.4, 99.2, 99.4),
      bar(T0 + 240, 99.4, 100.1, 99.3, 100),
    ];
    expect(aggregateCandles(src, 300)).toEqual([bar(T0, 100, 102, 99.2, 100)]);
  });

  it("opens a bucket on its first PRESENT child across gaps", () => {
    // 5m bucket where minutes 0-1 are missing: open must be minute 2's open.
    const src = [
      bar(T0 + 120, 55.5, 56, 55.2, 55.9),
      bar(T0 + 240, 55.9, 56.4, 55.8, 56.1),
    ];
    expect(aggregateCandles(src, 300)).toEqual([bar(T0, 55.5, 56.4, 55.2, 56.1)]);
  });

  it("matches a brute-force recompute on a random gapped series (5m/15m/1h)", () => {
    const src = randomSeries(42, 3000);
    for (const step of [300, 900, 3600]) {
      const got = aggregateCandles(src, step);
      // brute force: group by bucket
      const groups = new Map<number, Candle[]>();
      for (const c of src) {
        const b = c.t - (c.t % step);
        const g = groups.get(b) ?? [];
        g.push(c);
        groups.set(b, g);
      }
      const want = [...groups.entries()]
        .sort((x, y) => x[0] - y[0])
        .map(([t, g]) => ({
          t,
          o: g[0]!.o,
          h: Math.max(...g.map((c) => c.h)),
          l: Math.min(...g.map((c) => c.l)),
          c: g[g.length - 1]!.c,
        }));
      expect(got).toEqual(want);
      // every output bar itself satisfies candle invariants
      for (const c of got) expect(candleViolations(c, step)).toEqual([]);
    }
  });

  it("is consistent across chained aggregation (1m->5m->15m equals 1m->15m)", () => {
    const src = randomSeries(9, 2000);
    const via5 = aggregateCandles(aggregateCandles(src, 300), 900);
    const direct = aggregateCandles(src, 900);
    expect(via5).toEqual(direct);
  });

  it("preserves totals: first open, last close, global high/low per bucket set", () => {
    const src = randomSeries(3, 600);
    const agg = aggregateCandles(src, 900);
    expect(agg[0]!.o).toBe(src[0]!.o);
    expect(agg[agg.length - 1]!.c).toBe(src[src.length - 1]!.c);
    expect(Math.max(...agg.map((c) => c.h))).toBe(Math.max(...src.map((c) => c.h)));
    expect(Math.min(...agg.map((c) => c.l))).toBe(Math.min(...src.map((c) => c.l)));
  });
});
