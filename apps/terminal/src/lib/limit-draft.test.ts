import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canSeedFromMark, markSeed } from "./limit-draft";

/**
 * A price field may only be seeded from a price the app actually read.
 *
 * The ticket used to seed the limit field with `(markPrice ?? 0).toFixed(2)`.
 * When the mark was unreadable that wrote "0.00" into the input and the "use
 * mark" button re-inserted it on demand, next to a label that honestly read
 * "mark --". The app was showing a dash and handing over a zero.
 */
describe("seeding a limit draft from the mark", () => {
  it("seeds from a real mark", () => {
    expect(markSeed(310.98)).toBe("310.98");
    expect(markSeed(1)).toBe("1.00");
  });

  it("rounds to the two decimals the field accepts", () => {
    expect(markSeed(310.984)).toBe("310.98");
    expect(markSeed(310.985)).toBe("310.99");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["NaN", Number.NaN],
    ["infinity", Number.POSITIVE_INFINITY],
    ["negative infinity", Number.NEGATIVE_INFINITY],
  ])("refuses to invent a price from %s", (_label, value) => {
    expect(markSeed(value as number | null | undefined)).toBe("");
  });

  it("never yields zero, which is a wrong price rather than a blank one", () => {
    expect(markSeed(0)).toBe("");
    expect(markSeed(-0)).toBe("");
    expect(markSeed(-5)).toBe("");
  });

  it("agrees with itself about whether a seed exists", () => {
    for (const v of [310.98, 1, 0, -1, null, undefined, Number.NaN]) {
      expect(canSeedFromMark(v as number | null | undefined)).toBe(
        markSeed(v as number | null | undefined) !== "",
      );
    }
  });

  it("produces something the field can parse back", () => {
    for (const v of [0.01, 1, 310.98, 99999.994]) {
      const seed = markSeed(v);
      expect(seed).not.toBe("");
      expect(Number.isFinite(Number.parseFloat(seed))).toBe(true);
      expect(Number.parseFloat(seed)).toBeGreaterThan(0);
    }
  });
});

/**
 * The rule is only worth anything if the ticket actually obeys it. A future
 * edit that reaches for `?? 0` on a price is the exact regression this module
 * exists to prevent, so it is pinned at the source.
 */
describe("the order ticket seeds its price field through this module", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "components", "order-ticket.tsx"),
    "utf8",
  );

  it("never coerces a missing price to zero", () => {
    expect(src).not.toMatch(/markPrice\s*\?\?\s*0/);
    expect(src).not.toMatch(/\?\?\s*0\s*\)\s*\.toFixed/);
  });

  it("seeds the limit draft from this module", () => {
    expect(src).toMatch(/markSeed\(market\.markPrice\)/);
  });

  it("withholds the use-mark action when there is no mark to copy", () => {
    expect(src).toMatch(/disabled=\{!canSeedFromMark\(market\.markPrice\)\}/);
  });
});

/**
 * Rounding is the back door. The guard was written against the number that was
 * read, but the field receives the string, and a positive mark below half a
 * cent renders as exactly the "0.00" this module exists to keep out.
 */
describe("a mark too small to render is not a seed", () => {
  it("refuses a sub-cent mark rather than rounding it to zero", () => {
    for (const mark of [0.001, 0.0001, 0.004, Number.MIN_VALUE]) {
      expect(markSeed(mark), `markSeed(${mark})`).toBe("");
      expect(canSeedFromMark(mark), `canSeedFromMark(${mark})`).toBe(false);
    }
  });

  it("still seeds a mark that reaches one cent", () => {
    expect(markSeed(0.01)).toBe("0.01");
    expect(markSeed(0.006)).toBe("0.01");
  });

  it("never returns a seed that parses to zero or less", () => {
    const marks = [
      0, -1, 0.0001, 0.001, 0.005, 0.006, 0.01, 1, 9.994, 310.98, 1e-9, 1e6,
      Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined,
    ];
    for (const mark of marks) {
      const seed = markSeed(mark as number | null | undefined);
      if (seed === "") continue;
      expect(Number.parseFloat(seed), `markSeed(${String(mark)}) returned ${seed}`).toBeGreaterThan(0);
    }
  });
});
