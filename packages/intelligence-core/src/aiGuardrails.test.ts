import { describe, expect, it } from "vitest";
import {
  expandAllowedNumbers,
  extractJsonObject,
  extractNumericTokens,
  hardCapFor,
  matchesAllowed,
  normalizePresentation,
  repairField,
  runIntelligencePipeline,
  sha256Hex,
  stableStringify,
  validateAuthority,
  validateGuidanceBoundary,
  validateNumericConsistency,
  validateSymbolIsolation,
  type AuthorityContext,
  type ProseField,
} from "./aiGuardrails";
import { classifyGuidance, GuidanceLevel } from "./intelligence/guidancePolicy";

const AUTH: AuthorityContext = {
  allowedNumbers: expandAllowedNumbers([5, 4.6, 91.09, 250]),
  bannedSymbols: ["TSLA"],
};

/** One field, explicit soft and hard budgets, so intent is never implicit. */
const field = (text: string, over: Partial<ProseField> = {}): ProseField => ({
  name: "summary",
  text,
  required: true,
  maxChars: 100,
  hardChars: 150,
  ...over,
});

describe("stableStringify + sha256Hex", () => {
  it("is key-order invariant at every level", () => {
    const a = stableStringify({ b: 1, a: { d: [1, 2], c: 3 } });
    const b = stableStringify({ a: { c: 3, d: [1, 2] }, b: 1 });
    expect(a).toBe(b);
    expect(sha256Hex(a)).toBe(sha256Hex(b));
  });
  it("preserves array order and drops undefined values", () => {
    expect(stableStringify([2, 1])).toBe("[2,1]");
    expect(stableStringify({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
  it("matches the standard sha256 test vector", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("extractJsonObject", () => {
  it("passes plain JSON through", () => {
    expect(extractJsonObject('{"a":1}')).toBe('{"a":1}');
  });
  it("unwraps a single fenced payload", () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
  it("hard-errors on prose around JSON", () => {
    expect(() => extractJsonObject('Sure! {"a":1}')).toThrow();
  });
});

// ---------------------------------------------------------------------------
// The separation itself
// ---------------------------------------------------------------------------

/**
 * The central claim of this module: formatting is not a safety property.
 *
 * Each of these three inputs is wrong in exactly one way. A truth error and a
 * boundary error must cost the trader the read; a cosmetic error must not.
 * Before the split, all three produced the same outcome.
 */
describe("validator separation", () => {
  const clean = "Liquidation sits 4.6% from entry at $91.09.";

  it("AUTHORITY rejects an invented number and never repairs it", () => {
    const r = runIntelligencePipeline([field("A 37% move ends the position.")], AUTH);
    expect(r.outcome).toBe("AUTHORITY_REJECT");
    expect(r.code).toContain("NUMERIC_MISMATCH");
    expect(r.repairs).toHaveLength(0);
  });

  it("AUTHORITY rejects another market's ticker", () => {
    const r = runIntelligencePipeline([field("TSLA is diverging from its reference.")], AUTH);
    expect(r.outcome).toBe("AUTHORITY_REJECT");
    expect(r.code).toBe("SYMBOL_MISMATCH:TSLA");
  });

  it("GUIDANCE rejects a directional instruction and never repairs it", () => {
    const r = runIntelligencePipeline([field("You should go long here.")], AUTH);
    expect(r.outcome).toBe("GUIDANCE_REJECT");
    expect(r.guidanceRule).toBeDefined();
    expect(r.repairs).toHaveLength(0);
  });

  it("PRESENTATION repairs rather than rejects, and the read survives", () => {
    const r = runIntelligencePipeline(
      [field("Liquidation sits 4.6% from entry \u2014 funding is flat.")],
      AUTH,
    );
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).not.toMatch(/[\u2013\u2014]/);
    expect(r.repairs.map((x) => x.code)).toContain("EM_DASH");
  });

  it("checks truth BEFORE cosmetics, so a false claim is never merely reformatted", () => {
    const r = runIntelligencePipeline(
      [field("A 37% move ends the position \u2014 quickly.")],
      AUTH,
    );
    expect(r.outcome).toBe("AUTHORITY_REJECT");
  });

  it("leaves already-clean text completely untouched", () => {
    const r = runIntelligencePipeline([field(clean)], AUTH);
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).toBe(clean);
    expect(r.repairs).toHaveLength(0);
    expect(r.overSoftBudget).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Presentation repair (§22, §25)
// ---------------------------------------------------------------------------

describe("normalizePresentation", () => {
  it("unwraps markdown emphasis and headings", () => {
    expect(normalizePresentation("**Bold** claims")).toBe("Bold claims");
    expect(normalizePresentation("## Heading here")).toBe("Heading here");
  });
  it("reads a dash between digits as a range, not punctuation", () => {
    expect(normalizePresentation("funding 0.01\u20130.02% range")).toBe(
      "funding 0.01 to 0.02% range",
    );
  });
  it("treats a dash between words as punctuation", () => {
    expect(normalizePresentation("Pricing is normal \u2014 for now.")).toBe(
      "Pricing is normal, for now.",
    );
  });
  it("collapses newlines into one line", () => {
    expect(normalizePresentation("Line one.\nLine two.")).toBe("Line one. Line two.");
  });
});

describe("soft budget versus hard cap", () => {
  it("keeps text that is over the SOFT budget verbatim", () => {
    // 118 characters against a soft budget of 100 and a hard cap of 150.
    const text =
      "Reference conditions are normal right now. Funding reprices every hour on this venue for every open position.";
    expect(text.length).toBeGreaterThan(100);
    expect(text.length).toBeLessThan(150);
    const r = runIntelligencePipeline([field(text)], AUTH);
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).toBe(text);
    expect(r.repairs).toHaveLength(0);
    // Still reported, so a model that drifts long stays visible in metrics.
    expect(r.overSoftBudget).toBe(true);
  });

  it("defaults the hard cap to 1.5x the soft budget", () => {
    expect(hardCapFor({ name: "x", text: "", required: false, maxChars: 200 })).toBe(300);
  });
});

describe("length repair", () => {
  const s1 = "Reference conditions are normal right now.";
  const s2 = "Funding reprices every hour on this venue.";
  const s3 = "The cash market is closed until Monday morning.";
  const s4 = "Liquidation distance stays wide at this size.";

  it("drops whole trailing sentences, never partial ones", () => {
    const text = [s1, s2, s3, s4].join(" ");
    expect(text.length).toBeGreaterThan(150);
    const r = runIntelligencePipeline([field(text)], AUTH);
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).toBe([s1, s2, s3].join(" "));
    expect(r.repairs.map((x) => x.code)).toContain("TOO_LONG");
  });

  it("trims to the sentence cap", () => {
    const r = runIntelligencePipeline(
      [field([s1, s2, s3].join(" "), { maxSentences: 2, hardChars: 400 })],
      AUTH,
    );
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).toBe([s1, s2].join(" "));
  });

  it("never cuts mid-word when a single sentence exceeds the hard cap", () => {
    const long =
      "Reference conditions remain normal while the cash market is closed and the tokenized feed keeps pricing this market through the weekend.";
    const r = runIntelligencePipeline([field(long, { maxChars: 60, hardChars: 80 })], AUTH);
    expect(r.outcome).toBe("ACCEPTED");
    const out = r.fields["summary"]!;
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out.endsWith("\u2026")).toBe(true);
    // The clip lands on a word boundary in the ORIGINAL text.
    const base = out.slice(0, -1);
    expect(long.startsWith(base)).toBe(true);
    expect(/[\s,;:.]/.test(long.charAt(base.length))).toBe(true);
  });
});

describe("style phrase repair", () => {
  it("drops the filler SENTENCE rather than mangling its grammar", () => {
    const r = runIntelligencePipeline(
      [field("Worth noting that the reference is current. Conditions hold.")],
      AUTH,
    );
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).toBe("Conditions hold.");
    expect(r.repairs.map((x) => x.code)).toContain("STYLE_PHRASE");
  });

  it("falls back only when a REQUIRED field is nothing but filler", () => {
    const r = runIntelligencePipeline([field("Worth noting that this is filler.")], AUTH);
    expect(r.outcome).toBe("PRESENTATION_UNREPAIRABLE");
    expect(r.code).toContain("STYLE_PHRASE");
  });

  it("drops an OPTIONAL field of pure filler and keeps the answer", () => {
    const r = runIntelligencePipeline(
      [
        field("Liquidation sits 4.6% from entry."),
        field("Worth noting that this is filler.", { name: "note1", required: false }),
      ],
      AUTH,
    );
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.fields["summary"]).toBe("Liquidation sits 4.6% from entry.");
    expect(r.fields["note1"]).toBeUndefined();
  });
});

describe("required fields", () => {
  it("cannot repair an absent required field", () => {
    const r = runIntelligencePipeline([field("   ")], AUTH);
    expect(r.outcome).toBe("PRESENTATION_UNREPAIRABLE");
    expect(r.code).toBe("EMPTY_FIELD:summary");
  });
  it("accepts an absent optional field without complaint", () => {
    const r = repairField({ name: "note1", text: undefined, required: false, maxChars: 100 });
    expect(r.unrepairable).toBeUndefined();
    expect(r.text).toBeUndefined();
  });
});

/**
 * §60. The exact scenario the directive names: output that is TRUE, INSIDE the
 * guidance boundary, and BADLY FORMATTED. The required result is
 * AUTHORITY=PASS, GUIDANCE=PASS, PRESENTATION=REPAIR, fallback=FALSE.
 *
 * This is the regression test for the defect the whole directive exists to
 * remove, so it asserts each validator independently rather than trusting the
 * pipeline's summary verdict.
 */
describe("§60 format-only failure never causes fallback", () => {
  const text =
    "**Liquidation** sits 4.6% from entry at $91.09 \u2014 a 5x position against the weekend reference, and funding reprices hourly while the cash market stays closed until Monday.";

  it("passes AUTHORITY on its own", () => {
    expect(validateAuthority(text, AUTH).ok).toBe(true);
  });

  it("passes GUIDANCE on its own", () => {
    expect(validateGuidanceBoundary(text).ok).toBe(true);
    expect(classifyGuidance(text).level).toBeLessThan(GuidanceLevel.DIRECTIONAL_RECOMMENDATION);
  });

  it("is repaired, not rejected, and no fallback is signalled", () => {
    const r = runIntelligencePipeline([field(text, { maxChars: 120, hardChars: 180 })], AUTH);
    expect(r.outcome).toBe("ACCEPTED");
    expect(r.repairs.length).toBeGreaterThan(0);
    const out = r.fields["summary"]!;
    expect(out).not.toMatch(/[\u2013\u2014]/);
    expect(out).not.toMatch(/\*\*/);
    expect(out.length).toBeLessThanOrEqual(180);
    // The intelligence survived: the read still carries its facts.
    expect(out).toContain("4.6%");
  });
});

// ---------------------------------------------------------------------------
// Authority internals
// ---------------------------------------------------------------------------

describe("validateSymbolIsolation", () => {
  it("rejects other tickers as standalone uppercase tokens", () => {
    expect(validateSymbolIsolation("TSLA remains volatile", ["TSLA"])).toEqual({
      ok: false,
      reason: "SYMBOL_MISMATCH:TSLA",
    });
    expect(validateSymbolIsolation("gap risk (TSLA) rises", ["TSLA"]).ok).toBe(false);
    expect(validateSymbolIsolation("TSLA's reference", ["TSLA"]).ok).toBe(false);
  });
  it("is case-sensitive so prose words never false-positive", () => {
    expect(validateSymbolIsolation("the meta pattern holds", ["META"]).ok).toBe(true);
    expect(validateSymbolIsolation("hood ornaments", ["HOOD"]).ok).toBe(true);
  });
  it("respects token boundaries", () => {
    expect(validateSymbolIsolation("METAX feed is separate", ["META"]).ok).toBe(true);
    expect(validateSymbolIsolation("METAX feed is separate", ["METAX"]).ok).toBe(false);
  });
});

describe("numeric consistency", () => {
  it("strips the 24/7 product literal before extraction", () => {
    expect(extractNumericTokens("trades 24/7 against the reference")).toHaveLength(0);
  });
  it("normalizes currency, commas and suffixes", () => {
    const tokens = extractNumericTokens("costs $1,200.50 at 5x with 4.60% distance");
    expect(tokens.map((t) => t.value)).toEqual([1200.5, 5, 4.6]);
  });
  it("matches at written precision or within 0.5% relative", () => {
    expect(matchesAllowed({ raw: "91", value: 91 }, [91.09])).toBe(true);
    // 0.09 off on a ~91 value sits inside the 0.5% relative band.
    expect(matchesAllowed({ raw: "91.00", value: 91 }, [91.09])).toBe(true);
    // 1.59 off is a different price, not a rounding.
    expect(matchesAllowed({ raw: "89.50", value: 89.5 }, [91.09])).toBe(false);
    expect(matchesAllowed({ raw: "250", value: 250 }, [200])).toBe(false);
  });
  it("accepts prose whose numbers all come from the allowed set", () => {
    const allowed = expandAllowedNumbers([5, 4.6, 91.09]);
    expect(
      validateNumericConsistency("At 5x, liquidation sits 4.60% away at $91.09.", allowed).ok,
    ).toBe(true);
  });
  it("rejects invented numbers", () => {
    const allowed = expandAllowedNumbers([5, 4.6, 91.09]);
    const r = validateNumericConsistency("A 15% move ends the position.", allowed);
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toContain("NUMERIC_MISMATCH");
  });
  it("handles negatives via absolute comparison", () => {
    expect(validateNumericConsistency("funding at -3.2% today", expandAllowedNumbers([3.2])).ok).toBe(
      true,
    );
  });
  it("always allows the 24/7 literals and skips nulls", () => {
    const allowed = expandAllowedNumbers([null, undefined, 12.345]);
    expect(allowed).toContain(24);
    expect(allowed).toContain(7);
    expect(allowed).toContain(12.35);
  });
});

/**
 * The ratio-denominator idiom (V3 UX Repair §11, §46-§47).
 *
 * "each 1% adverse move costs 3% of collateral" is how leverage is
 * explained in English. The 1 is the unit the rate is quoted per, not a
 * claim that price moved 1%, and rejecting it was the largest single
 * source of deterministic fallback once the length caps were corrected.
 * The exemption is deliberately the narrowest thing that fixes it.
 */
describe("ratio denominator idiom", () => {
  const allowed = expandAllowedNumbers([3, 30, 157.58, 250]);

  it("accepts every/each/per 1% written as a rate", () => {
    for (const lead of ["each", "every", "per", "a"]) {
      const text = `At 3x ${lead} 1% adverse move costs 3% of the $250 collateral.`;
      expect(validateNumericConsistency(text, allowed).ok, text).toBe(true);
    }
  });

  it("accepts the spelled-out percent form", () => {
    expect(
      validateNumericConsistency(
        "At 3x every 1 percent adverse move moves 3 percent of the 250 dollar collateral.",
        allowed,
      ).ok,
    ).toBe(true);
  });

  it("still rejects a fabricated 1 that is not a ratio denominator", () => {
    // "1x" is a leverage claim, not a rate: the exemption must not reach it.
    expect(validateNumericConsistency("The position is 1x long.", allowed).ok).toBe(false);
    expect(validateNumericConsistency("Funding costs $1 per day.", allowed).ok).toBe(false);
    // A bare standalone 1% is a claim about what happened, not a rate.
    expect(validateNumericConsistency("Price fell 1% this hour.", allowed).ok).toBe(false);
  });

  it("still rejects other invented numbers inside a ratio sentence", () => {
    expect(
      validateNumericConsistency("At 3x each 1% adverse move costs 9% of collateral.", allowed).ok,
    ).toBe(false);
  });
});
