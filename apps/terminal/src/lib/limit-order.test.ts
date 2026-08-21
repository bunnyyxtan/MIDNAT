import { describe, expect, it } from "vitest";
import { expiryTimestamp, GTC, limitPriceToE8 } from "./limit-order";

describe("limitPriceToE8", () => {
  it("scales a plain decimal exactly", () => {
    expect(limitPriceToE8("218.74")).toBe(21_874_000_000n);
    expect(limitPriceToE8("218")).toBe(21_800_000_000n);
    expect(limitPriceToE8("0.00000001")).toBe(1n);
  });

  it("scales a price that a float multiply would not land on", () => {
    // 1e8 * 1.1 is 110000000.00000001 in float64. Reading the digits as
    // integers is the only way this comes back exact.
    expect(limitPriceToE8("1.1")).toBe(110_000_000n);
    expect(limitPriceToE8("8.7")).toBe(870_000_000n);
    expect(limitPriceToE8("90071992.5474099")).toBe(9_007_199_254_740_990n);
  });

  it("accepts a trailing point, which is a price mid-typing", () => {
    expect(limitPriceToE8("218.")).toBe(21_800_000_000n);
  });

  it("refuses precision the venue cannot price rather than rounding it", () => {
    expect(limitPriceToE8("1.123456789")).toBeNull();
  });

  it("refuses a price too large to display and submit as one number", () => {
    // Number.MAX_SAFE_INTEGER in E8 is 90071992.54740992. One tick past it the
    // float the ticket prints stops matching the bigint the contract gets.
    expect(limitPriceToE8("90071992.54740991")).toBe(900_719_925_474_0991n);
    expect(limitPriceToE8("90071992.54740992")).toBeNull();
    expect(limitPriceToE8("1000000000000000000000")).toBeNull();
  });

  it("refuses anything that is not a plain positive decimal", () => {
    for (const bad of [
      "",
      " ",
      "0",
      "0.00",
      "-1",
      "1e9",
      "1,000",
      "1 000",
      "abc",
      ".5",
      "1.2.3",
      "NaN",
      "Infinity",
      "٢١٨",
    ]) {
      expect(limitPriceToE8(bad), bad).toBeNull();
    }
  });

  it("ignores surrounding whitespace only", () => {
    expect(limitPriceToE8("  218.74  ")).toBe(21_874_000_000n);
  });
});

describe("expiryTimestamp", () => {
  // A round wall-clock second, so the arithmetic below is readable.
  const NOW = 1_787_000_000;

  it("turns every offered lifetime into a stamp in the future", () => {
    // The whole defect this function exists to prevent: the ticket offers
    // lifetimes, the contract stores absolute seconds, and placeLimitOrder
    // refuses anything at or before the current block. Handing it the raw
    // chip value reverts BadExpiry on all three timed options while GTC
    // keeps working, so the bug hides behind the one choice a demo makes.
    for (const [label, lifetime] of [
      ["1h", 3600],
      ["1d", 86_400],
      ["1w", 604_800],
    ] as const) {
      const stamp = expiryTimestamp(lifetime, NOW);
      expect(stamp, label).toBe(BigInt(NOW + lifetime));
      expect(stamp > BigInt(NOW), label).toBe(true);
    }
  });

  it("keeps good-till-cancelled as the contract's zero", () => {
    expect(expiryTimestamp(GTC, NOW)).toBe(0n);
  });

  it("measures from the clock it is given, not from when the draft was written", () => {
    const later = NOW + 10_000;
    expect(expiryTimestamp(3600, later)).toBe(BigInt(later + 3600));
  });

  it("floors a fractional clock rather than handing the contract a fraction", () => {
    // Date.now() / 1000 is not an integer, and BigInt() of a fraction throws.
    expect(expiryTimestamp(3600, NOW + 0.789)).toBe(BigInt(NOW + 3600));
  });

  it("reads anything that is not a positive lifetime as cancel-only", () => {
    // A negative or unparseable lifetime must never become a past stamp: a
    // past stamp is a placement that always reverts, which is worse than an
    // order that simply rests until the trader cancels it.
    for (const bad of [-1, -3600, Number.NaN, Number.POSITIVE_INFINITY * 0]) {
      expect(expiryTimestamp(bad, NOW)).toBe(0n);
    }
    expect(expiryTimestamp(Number.POSITIVE_INFINITY, NOW)).toBe(0n);
  });
});
