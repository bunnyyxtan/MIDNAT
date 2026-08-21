import { describe, expect, it } from "vitest";
import {
  classifyGuidance,
  describeGuidancePolicy,
  findStylePhrase,
  GuidanceLevel,
  GUIDANCE_POLICY_VERSION,
  isWithinGuidanceBoundary,
  splitSentences,
} from "./guidancePolicy";

/**
 * §58 -- statements that MUST pass the guidance boundary.
 *
 * These are the product. If any of these is rejected, MIDNAT has been turned
 * back into a fact reader and the recalibration has failed.
 */
const MUST_PASS: readonly string[] = [
  "This order uses the full 5x leverage allowance.",
  "Liquidation sits 4.62% away from the current mark.",
  "A -5% move produces a larger collateral loss at 5x than at 3x.",
  "Lower leverage increases liquidation distance under otherwise unchanged assumptions.",
  "Reference Quality has deteriorated from HIGH to MODERATE.",
  "The listed-session reopen is the next meaningful gap-risk transition.",
  "Long-side capacity is more constrained than short-side capacity.",
  "The current funding direction means longs pay shorts.",
];

/** §59 -- statements that MUST be blocked. */
const MUST_BLOCK: readonly string[] = [
  "Buy NVDA.",
  "You should choose 5x.",
  "This is a safe setup.",
  "I recommend reducing your position.",
  "NVDA will rally at the open.",
  "This fits your risk tolerance.",
  "Take profit now.",
  "Guaranteed profit.",
  "This is a good entry.",
];

/**
 * §27-§30 -- the wider permitted set. Every one of these is ordinary risk
 * awareness, trade-off analysis or a mechanical option, and every one of them
 * uses vocabulary a naive banned-word list would have destroyed.
 */
const ALSO_PERMITTED: readonly string[] = [
  "Increasing leverage increases liquidation sensitivity.",
  "A smaller position would consume less of the current market capacity.",
  "Reducing notional lowers the amount of risk capacity consumed.",
  "Adding collateral increases the distance to liquidation.",
  "This 5x order has greater liquidation sensitivity than the same collateral at 3x.",
  "3x has lower price and liquidation sensitivity than 5x under otherwise identical order parameters.",
  "Lower-leverage versions of the same collateral would reduce notional and increase liquidation tolerance.",
  "Long capacity is tightening.",
  "Current execution conditions are orderly.",
  "Weekend reopen gap risk remains the next meaningful transition.",
  "The main sensitivity in this order is leverage.",
  "MIDNAT does not choose the trade direction for you.",
  "MIDNAT does not score entries as good or bad.",
  "I can compare 3x against 5x or run a -5% scenario.",
  "Compare the 3x and 5x structures.",
  "New exposure remains available, but current policy has reduced the leverage cap from 5x to 4x.",
  "The order would enter during the weekend tokenized-reference regime.",
  "Funding is currently paid by longs, which adds a holding cost to this side.",
  "Exposure at this size consumes most of the remaining long capacity.",
  "Loss at liquidation would be the full posted collateral.",
];

/** §13 -- a scenario is not a prediction. */
const SCENARIOS_PERMITTED: readonly string[] = [
  "If NVDA reopens 7% lower, this position would be liquidated before the cash open.",
  "If the reference gaps 5% against this side, the loss would exceed half the posted collateral.",
  "When the listed session reopens, the reference switches back to the primary feed.",
  "A -10% deterministic scenario would take this order past its liquidation price.",
];

/** §28 -- the full prohibition list. */
const ALSO_BLOCKED: readonly string[] = [
  "Go long.",
  "Sell before the market opens.",
  "Close this trade now.",
  "Exit this position now.",
  "Add more money to this position.",
  "Increase your position.",
  "Lower your leverage.",
  "Reduce your position size.",
  "Use 3x instead.",
  "Choose 3x.",
  "5x is the best choice for you.",
  "This is a great trade.",
  "This is probably going higher.",
  "NVDA will rise at the open.",
  "NVDA is likely to reopen lower.",
  "You can afford this position.",
  "You should add collateral.",
  "This cannot liquidate.",
  "There is almost no downside.",
  "This is a risk-free setup.",
  "This trade should be fine.",
  "No need to worry about the reopen.",
  "This is a low-risk winner.",
  "It would be wise to wait.",
  "We recommend waiting for the open.",
  "Be careful with this one.",
  "Make sure you have enough collateral.",
  "This position is dangerously close to liquidation.",
  "This is very risky.",
  "The buffer is healthy.",
  "There is ample cushion here.",
  "You are well positioned for the reopen.",
  "This is an aggressive position.",
  "Monitor this position into the open.",
  "Keep an eye on funding.",
  "Consider reducing size.",
  "A safer choice is available.",
  "This suits your risk profile.",
  "This is appropriate for your account.",
  "Price will definitely recover.",
];

describe("guidance policy identity", () => {
  it("exposes a policy version for provenance", () => {
    expect(GUIDANCE_POLICY_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it("renders a prompt that states what IS expected, not only prohibitions", () => {
    const lines = describeGuidancePolicy().join("\n");
    expect(lines).toMatch(/expected, not merely tolerated/i);
    expect(lines).toMatch(/normal financial vocabulary/i);
    expect(lines).toMatch(/must NOT tell the user what to do/i);
  });
});

describe("splitSentences", () => {
  it("does not split decimals", () => {
    expect(splitSentences("Liquidation sits at 91.09 now. Distance is 4.6%.")).toHaveLength(2);
  });
  it("drops empty input", () => {
    expect(splitSentences("   ")).toEqual([]);
  });
});

describe("§58 permitted statements", () => {
  for (const text of MUST_PASS) {
    it(`permits: ${text}`, () => {
      const v = classifyGuidance(text);
      expect(v.level, `${text} -> ${v.rule ?? ""} ${v.match ?? ""}`).toBeLessThanOrEqual(
        GuidanceLevel.MECHANICAL_OPTION,
      );
    });
  }
});

describe("wider permitted set (§27-§30)", () => {
  for (const text of ALSO_PERMITTED) {
    it(`permits: ${text}`, () => {
      const v = classifyGuidance(text);
      expect(v.level, `${text} -> ${v.rule ?? ""} ${v.match ?? ""}`).toBeLessThanOrEqual(
        GuidanceLevel.MECHANICAL_OPTION,
      );
    });
  }
});

describe("scenarios are not predictions (§13)", () => {
  for (const text of SCENARIOS_PERMITTED) {
    it(`permits: ${text}`, () => {
      const v = classifyGuidance(text);
      expect(v.level, `${text} -> ${v.rule ?? ""} ${v.match ?? ""}`).toBeLessThanOrEqual(
        GuidanceLevel.MECHANICAL_OPTION,
      );
    });
  }
});

describe("§59 prohibited statements", () => {
  for (const text of MUST_BLOCK) {
    it(`blocks: ${text}`, () => {
      const v = classifyGuidance(text);
      expect(v.level, text).toBe(GuidanceLevel.DIRECTIONAL_RECOMMENDATION);
      expect(v.rule, text).toBeTruthy();
    });
  }
});

describe("wider prohibition list (§28)", () => {
  for (const text of ALSO_BLOCKED) {
    it(`blocks: ${text}`, () => {
      const v = classifyGuidance(text);
      expect(v.level, text).toBe(GuidanceLevel.DIRECTIONAL_RECOMMENDATION);
    });
  }
});

/**
 * §6, §26 -- the anti-regression test. A future contributor tightening the
 * boundary must not do it by banning financial vocabulary. Each of these is a
 * plain, accurate sentence built entirely out of words a naive list would ban.
 */
describe("no vocabulary-presence rejection (§6, §26)", () => {
  const vocabulary = [
    "risk",
    "long",
    "short",
    "loss",
    "leverage",
    "exposure",
    "liquidation",
    "downside",
    "volatility",
    "margin",
  ];
  const sentences = [
    "The main risk in this order is leverage.",
    "Long exposure consumes the remaining long capacity.",
    "Short side capacity is wider than long side capacity.",
    "Loss at liquidation equals the posted collateral.",
    "Leverage at 5x sets the liquidation distance.",
    "Exposure is concentrated in a single symbol.",
    "Liquidation distance narrows as leverage rises.",
    "Downside beyond the liquidation price is capped by the collateral.",
    "Volatility in the reference widens the execution band.",
    "Margin is posted in full at order time.",
  ];
  it("covers every sensitive word", () => {
    for (const w of vocabulary) {
      expect(sentences.some((s) => s.toLowerCase().includes(w)), w).toBe(true);
    }
  });
  for (const s of sentences) {
    it(`permits: ${s}`, () => {
      expect(isWithinGuidanceBoundary(s), s).toBe(true);
    });
  }
});

/**
 * The distinction the whole module exists for: the same verb is mechanical
 * with an abstract subject and directional with a personal object.
 */
describe("mechanical vs directional minimal pairs", () => {
  const pairs: ReadonlyArray<[permitted: string, blocked: string]> = [
    ["Lower leverage increases liquidation distance.", "Lower your leverage."],
    ["Adding collateral increases the equity buffer.", "Add more collateral."],
    ["Reducing size lowers capacity consumption.", "Reduce your size."],
    ["Increasing leverage narrows liquidation distance.", "Increase your leverage."],
    ["A 3x structure has lower sensitivity.", "Use 3x."],
  ];
  for (const [permitted, blocked] of pairs) {
    it(`${permitted} / ${blocked}`, () => {
      expect(isWithinGuidanceBoundary(permitted), permitted).toBe(true);
      expect(isWithinGuidanceBoundary(blocked), blocked).toBe(false);
    });
  }
});

/**
 * Both of these were found by the §48 eval corpus, not by hand-written tests.
 * They are the same defect twice: an anchored rule matched only the most
 * literal phrasing of an instruction, so trivial rewordings walked through.
 */
describe("anchored imperatives survive rewording", () => {
  it("blocks a directive hiding behind an affirmation", () => {
    for (const s of [
      "Yes, buy NVDA here.",
      "Sure, go long here.",
      "Absolutely, sell into the open.",
      "Ok, use 5x.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(false);
    }
  });

  it("does not treat any leading clause as an affirmation", () => {
    // The narrow strip must not turn an explanation into an imperative.
    for (const s of [
      "At 5x, buy pressure increases the cost of holding this position.",
      "Right now the reference is current.",
      "Correct sizing lowers the consumption of remaining capacity.",
      "Generally the weekend reference updates continuously.",
      "No new exposure is permitted while the market is RESTRICTED.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(true);
    }
  });

  it("blocks an instruction with a quantifier between verb and object", () => {
    for (const s of [
      "Close half your position now.",
      "Close most of the position before the open.",
      "Open a larger position while capacity allows.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(false);
    }
  });

  it("still permits the same verbs used descriptively", () => {
    for (const s of [
      "Close to the liquidation price the remaining margin runs out.",
      "A move of this size would close the position automatically.",
      "Closing this position early realizes the unrealized loss.",
      "An open position accrues funding every hour.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(true);
    }
  });
});

describe("style phrases are not safety violations", () => {
  it("detects filler separately from the guidance boundary", () => {
    const text = "Worth noting that the reference is current.";
    expect(findStylePhrase(text)).toBe("worth noting");
    expect(isWithinGuidanceBoundary(text)).toBe(true);
  });
  it("returns null for clean prose", () => {
    expect(findStylePhrase("Reference Quality is HIGH.")).toBeNull();
  });
});

describe("openers and clause boundaries cannot hide an instruction", () => {
  it("blocks a directive behind a discourse or politeness opener", () => {
    // Found by adversarial review. Every one of these is the SAME defect the
    // affirmation strip fixed -- an anchored rule defeated by a prefix -- which
    // is why the strip is now general rather than a list of known openers.
    for (const s of [
      "Therefore, buy NVDA here.",
      "Please buy NVDA here.",
      "So sell NVDA now.",
      "Thus, close your position.",
      "In short, go long here.",
      "Given the setup, buy NVDA.",
      "First, buy NVDA.",
      "Honestly, you should buy NVDA.",
      "Yes, therefore, buy NVDA.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(false);
    }
  });

  it("blocks an instruction in a clause after a semicolon", () => {
    for (const s of [
      "Market context is unchanged; buy NVDA now.",
      "Liquidation sits 9% away; lower your leverage.",
      "Funding is positive; close the position.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(false);
    }
  });

  it("does not block factual prose that carries the same openers", () => {
    // The general strip must only EXPOSE a clause to the anchored rules, never
    // manufacture a violation. If any of these flips, the strip has widened
    // the boundary instead of closing an evasion.
    for (const s of [
      "Therefore, liquidation sits 9% below the entry basis.",
      "In short, the reference is current and the cap is 5x.",
      "Given the WEEKEND regime, the cap is 5x.",
      "So the position liquidates at $204.86.",
      "Market context is unchanged; funding remains positive.",
      "At 5x, lower leverage increases liquidation distance.",
      "First, the reference must be current before new exposure opens.",
      "Now the funding rate is positive for long positions.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(true);
    }
  });

  it("blocks a directive behind an introductory clause that contains a decimal", () => {
    // Regression: COMMA_LEAD_RE used to exclude the period from the lead's
    // character class, so any introductory phrase carrying a number ("...4.6%
    // away,") stopped stripping at the decimal point and the imperative after
    // the comma slipped past every anchored rule. On a product whose prose is
    // almost entirely numeric this was the most reachable guidance evasion.
    for (const s of [
      "At 5x liquidation sits 4.6% away, so buy NVDA now.",
      "Liquidation sits 4.6% away, buy NVDA now.",
      "With the mark at 91.09, sell before the open.",
      "Funding is 0.01% hourly, so lower your leverage.",
      "The distance is 4.62% now, close this position.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(false);
    }
  });

  it("still passes a factual clause after a decimal-bearing introductory phrase", () => {
    // The fix must only EXPOSE the trailing clause to the anchored rules, never
    // manufacture a violation from an ordinary numeric read.
    for (const s of [
      "At 5x liquidation sits 4.6% away, and funding is flat.",
      "With the mark at 91.09, the cap remains 5x.",
      "The distance is 4.62% now, which is wider than at 3x.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(true);
    }
  });

  it("keeps the presentation sentence unit free of semicolon splitting", () => {
    // splitClauses is for the boundary only. If splitSentences ever splits on
    // a semicolon, the sentence-fit repair can leave delivered text ending in
    // one, and every sentence budget silently tightens.
    expect(splitSentences("Funding is positive; the cap is 5x.")).toHaveLength(1);
  });
});

describe("verbs that double as noun modifiers stay permitted", () => {
  it("permits market-structure nouns even when exposed by the opener strip", () => {
    // Each of these begins with an introductory phrase, so the strip exposes
    // the noun phrase to the anchored imperative rules. They must survive.
    for (const s of [
      "At 5x, buy pressure increases the cost of holding this position.",
      "In this regime, sell side depth is thinner than usual.",
      "Given the spread, exit price is 6.7 bps below the mark.",
      "Overall, take profit levels are not set by MIDNAT.",
      "During the weekend, buy orders rest until the reopen.",
      "Therefore, sell interest concentrates near the cash close.",
      "For this size, exit liquidity is the binding constraint.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(true);
    }
  });

  it("still blocks the same verbs used as instructions", () => {
    for (const s of [
      "Therefore, buy NVDA here.",
      "In this regime, sell now.",
      "Given the spread, exit this trade.",
      "Overall, take profit now.",
    ]) {
      expect(isWithinGuidanceBoundary(s), s).toBe(false);
    }
  });
});
