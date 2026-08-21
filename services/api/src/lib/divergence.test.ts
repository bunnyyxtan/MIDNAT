/**
 * Divergence tracker (V2 P1, directive section 12): signed bps/dollars,
 * direction, sustained counter, rolling EWMA. Deterministic -- explicit
 * clocks, explicit resets.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  DIVERGENCE_EWMA_ALPHA,
  DIVERGENCE_SUSTAIN_BPS,
  getDivergence,
  observeDivergence,
  resetDivergence,
} from "./divergence";

const T0 = 1_800_000_000_000;

beforeEach(() => resetDivergence());

describe("signed measurement", () => {
  it("mark above reference is positive bps/usd with MARK_ABOVE", () => {
    const s = observeDivergence("NVDA", 226, 225, T0);
    expect(s.bps).toBeCloseTo(44.4, 1);
    expect(s.usd).toBe(1);
    expect(s.direction).toBe("MARK_ABOVE");
  });

  it("mark below reference mirrors the sign", () => {
    const s = observeDivergence("NVDA", 224, 225, T0);
    expect(s.bps).toBeLessThan(0);
    expect(s.direction).toBe("MARK_BELOW");
  });

  it("sub-1bps gap reads CONVERGED", () => {
    const s = observeDivergence("NVDA", 225.001, 225, T0);
    expect(s.direction).toBe("CONVERGED");
  });
});

describe("sustained counter", () => {
  it("counts consecutive ticks at/above the threshold and resets below it", () => {
    const wide = 225 * (1 + DIVERGENCE_SUSTAIN_BPS / 10000);
    observeDivergence("NVDA", wide, 225, T0);
    observeDivergence("NVDA", wide, 225, T0 + 2000);
    const s3 = observeDivergence("NVDA", wide, 225, T0 + 4000);
    expect(s3.sustainedTicks).toBe(3);
    const s4 = observeDivergence("NVDA", 225.01, 225, T0 + 6000);
    expect(s4.sustainedTicks).toBe(0);
  });
});

describe("rolling EWMA", () => {
  it("first observation seeds the EWMA; later ones smooth toward the input", () => {
    const s1 = observeDivergence("NVDA", 226, 225, T0); // ~44.4bps
    expect(s1.rollingAbsBps).toBeCloseTo(Math.abs(s1.bps), 0);
    const s2 = observeDivergence("NVDA", 225, 225, T0 + 2000); // 0bps input
    const expected = s1.rollingAbsBps * (1 - DIVERGENCE_EWMA_ALPHA);
    expect(s2.rollingAbsBps).toBeCloseTo(expected, 0);
  });

  it("per-symbol isolation", () => {
    observeDivergence("NVDA", 230, 225, T0);
    const t = observeDivergence("TSLA", 100, 100, T0);
    expect(t.rollingAbsBps).toBe(0);
    expect(getDivergence("NVDA")!.rollingAbsBps).toBeGreaterThan(0);
  });
});

describe("rolling signed EWMA (V2 P2 funding premium input)", () => {
  it("tracks sign: persistent premium positive, discount pulls it down", () => {
    resetDivergence();
    const T0 = 1_700_000_000_000;
    let s = observeDivergence("NVDA", 226.125, 225, T0); // +50bps
    expect(s.rollingSignedBps).toBeCloseTo(50, 0);
    s = observeDivergence("NVDA", 226.125, 225, T0 + 2000);
    expect(s.rollingSignedBps).toBeCloseTo(50, 0);
    s = observeDivergence("NVDA", 223.875, 225, T0 + 4000); // -50bps tick
    expect(s.rollingSignedBps).toBeLessThan(50);
    expect(s.bps).toBeCloseTo(-50, 0);
  });
});
