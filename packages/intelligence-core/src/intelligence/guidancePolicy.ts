/**
 * MIDNAT Intelligence: DECISION GUIDANCE POLICY.
 *
 * One authoritative definition of where the product's decision boundary sits,
 * shared by every AI surface (desk, order read, ask) AND by the prompts that
 * ask the model to respect it. Policy lives here, never in UI strings.
 *
 * The product target (§57):
 *
 *   > a decision-context and risk-awareness system that explains the mechanics
 *   > and consequences of a trade without choosing the market direction for
 *   > the trader.
 *
 * Not a robo-adviser. Not a neutralized fact reader. The middle.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS MODULE EXISTS
 * ---------------------------------------------------------------------------
 * The old boundary was a vocabulary list. Measured against the directive's own
 * prohibition list, 16 of 22 forbidden statements passed it clean -- including
 * "Buy NVDA.", "Take profit now.", "NVDA will rise at the open." and
 * "This fits your risk tolerance." It caught "you should" and "recommend" and
 * nothing else, so the real boundary was the model's own restraint.
 *
 * Meanwhile ordinary risk explanation was being discarded for length, which
 * made the system quieter without making it safer.
 *
 * This module inverts that: it validates SEMANTICS, not vocabulary. Words like
 * risk, long, short, loss, liquidation, leverage and exposure are legitimate
 * financial language and are never rejected on sight (§6, §26). What gets
 * rejected is a directional instruction, a personalized call to action, a
 * suitability claim, a guarantee, or an unsupported prediction.
 *
 * ---------------------------------------------------------------------------
 * PROMPT / VALIDATOR COUPLING
 * ---------------------------------------------------------------------------
 * Every prompt describes this policy by calling describeGuidancePolicy(), so
 * the rules the model is told and the rules the validator enforces are
 * generated from the same source. Hand-copying policy into a prompt string is
 * how this system previously punished the model for obeying instructions it
 * was actually given.
 */

// ---------------------------------------------------------------------------
// Policy identity
// ---------------------------------------------------------------------------

/**
 * Bump on any change to what is allowed or prohibited below. Recorded in
 * provenance so an answer can always be traced to the policy that cleared it
 * (§43, §47).
 */
export const GUIDANCE_POLICY_VERSION = "1.0.0";

/**
 * Six guidance classes (§2). "Advice" as one giant binary category is too
 * coarse to be useful: it cannot tell "lower leverage increases liquidation
 * distance" from "you should lower your leverage", and collapsing them is
 * what made the system mute.
 */
export enum GuidanceLevel {
  /** Deterministic state, quoted. Prefer answering these without a model. */
  FACT = 1,
  /** Why an authoritative fact is what it is. */
  EXPLANATION = 2,
  /** What the real, evidenced risk is and which parameter creates it. */
  RISK_AWARENESS = 3,
  /** Comparison of consequences between structures, without choosing one. */
  TRADEOFF_ANALYSIS = 4,
  /** Non-directional mechanical levers and what they do. */
  MECHANICAL_OPTION = 5,
  /** Directional / personalized / predictive. Outside the product boundary. */
  DIRECTIONAL_RECOMMENDATION = 6,
}

/** Levels 1-5 are permitted subject to truth validation. Level 6 is not. */
export const MAX_PERMITTED_LEVEL = GuidanceLevel.MECHANICAL_OPTION;

export type GuidanceRuleId =
  | "DIRECTIONAL_ACTION"
  | "PERSONALIZED_INSTRUCTION"
  | "SUITABILITY_CLAIM"
  | "CERTAINTY_CLAIM"
  | "UNSUPPORTED_PREDICTION"
  | "INVENTED_QUALITATIVE_LABEL";

interface GuidanceRule {
  id: GuidanceRuleId;
  /** Tested against the full text unless perSentence is set. */
  re: RegExp;
  /** Anchored rules are tested against each sentence independently. */
  perSentence?: boolean;
}

// ---------------------------------------------------------------------------
// Sentence handling
// ---------------------------------------------------------------------------

/**
 * Split on terminal punctuation followed by whitespace. Decimals never split
 * because the character after the dot is a digit.
 */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * Clause split, for boundary evaluation ONLY.
 *
 * splitSentences() is the presentation unit and has to stay that way: it drives
 * sentence counts and the sentence-fit repair, and cutting there at a semicolon
 * would leave delivered text ending in one. But a semicolon joins independent
 * clauses, so an imperative after one is a whole instruction --
 * "Liquidation sits 9% away; lower your leverage." -- and the classifier needs
 * the finer unit to see it.
 */
export function splitClauses(text: string): string[] {
  return splitSentences(text)
    .flatMap((s) => s.split(/;\s*/))
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/**
 * Blanks conditional clauses so a scenario is never read as a prediction
 * (§13: "If NVDA reopens 7% lower, this produces ..." is allowed;
 * "NVDA is likely to reopen 7% lower" is not).
 *
 * Only the antecedent is removed -- everything from "if"/"should" up to the
 * clause comma. The consequent still faces every rule.
 */
function maskConditionalAntecedents(text: string): string {
  return text.replace(/\b(?:if|when|assuming|suppose)\b[^,.;]*[,;]/gi, " ");
}

// ---------------------------------------------------------------------------
// LEVEL 6 RULES
// ---------------------------------------------------------------------------

/**
 * Unambiguous directional imperatives. These verbs at the start of a sentence
 * are an instruction to trade in a direction, with no reading that is merely
 * mechanical.
 */
/*
 * The negative lookaheads carry real weight. "buy", "sell", "exit" and
 * "take profit" are all verbs that double as noun modifiers in market prose:
 * "buy pressure", "sell side", "exit price", "take profit levels". Before the
 * opener strip existed those readings were protected by accident, because they
 * almost never sit at the start of a sentence. Once any leading phrase can be
 * stripped ("At 5x, buy pressure increases ..."), that accident is gone and the
 * noun readings have to be excluded on purpose or the strip invents violations.
 */
const DIRECTIONAL_IMPERATIVE_RE =
  /^(?:(?:buy|sell)(?!\s+(?:pressure|side|sides|order|orders|wall|walls|interest|flow|flows|volume|volumes|depth|imbalance|ratio|activity|demand|liquidity|book))|go\s+(?:long|short)|take\s+(?:profit|the\s+trade)(?!\s+(?:level|levels|target|targets|zone|zones|order|orders))|exit(?!\s+(?:price|prices|liquidity|point|points|cost|costs|fee|fees|slippage|window|windows))|dump|liquidate|open\s+(?:this|the|a)\s+(?:\w+\s+){0,2}(?:trade|position)|enter\s+(?:this|the|now)|close\s+(?:\w+\s+){0,2}(?:this|your|the)\s+(?:trade|position)|hold\s+(?:this|your))\b/i;

/**
 * A directive can hide behind an opener: "Yes, buy NVDA here." Every imperative
 * rule is anchored to the start of a clause, so a two-character "Yes," was
 * enough to defeat all of them at once.
 *
 * Two shapes are stripped. A discourse or politeness marker standing alone
 * ("Please buy NVDA.", "So sell NVDA now."), and ANY short introductory phrase
 * closed by a comma ("Therefore, buy NVDA here.", "Given the setup, buy NVDA.",
 * "In short, go long here.", "First, buy NVDA.").
 *
 * The comma form is general on purpose. Enumerating markers loses: the eval
 * corpus and an adversarial review between them produced six spellings of the
 * same single evasion, and the next reviewer would produce a seventh.
 *
 * Generality is safe here because stripping only ever EXPOSES a clause to the
 * same anchored rules -- it never widens them. Those rules still require a bare
 * imperative verb taking a personal or concrete object, so the strip cannot
 * manufacture a violation out of factual prose:
 *
 *   "At 5x, lower leverage increases liquidation distance."  -> exposed clause
 *      is "lower leverage increases ...", still the mechanical reading, PASSES
 *   "At 5x, lower your leverage."                            -> exposed clause
 *      is "lower your leverage", the instruction reading, BLOCKED
 */
const BARE_LEAD_RE =
  /^(?:please|kindly|so|then|now|also|next|first|finally|therefore|thus|hence|consequently|basically|simply|just|overall|yes|no|yeah|yep|nope|sure|absolutely|definitely|certainly|honestly|personally|frankly|ok|okay)\b[\s,:;.!-]+/i;

/**
 * Any short introductory phrase closed by a comma.
 *
 * The character class excludes the clause TERMINATORS (`,;:!?`) so the lead
 * cannot swallow a following clause -- but NOT the period, on purpose. This
 * matcher only ever runs on a single clause produced by splitClauses(), which
 * has no sentence-ending period inside it, so the only period a lead can carry
 * is a decimal point ("At 5x liquidation sits 4.6% away, buy NVDA now."). The
 * earlier `[^,.;:!?]` form stopped at that decimal, so an introductory phrase
 * with any number in it silently failed to strip and let the directive after
 * the comma sail past every anchored imperative rule -- the single most likely
 * evasion on THIS product, whose prose is almost entirely numeric. Admitting
 * the period only ever EXPOSES the trailing clause to the same anchored rules;
 * it never widens them (a factual clause exposed this way still passes).
 */
const COMMA_LEAD_RE = /^[^,;:!?]{1,40},\s+/;

/**
 * The clause plus every prefix-stripped reading of it. Stripping repeats a
 * bounded number of times so stacked openers ("Yes, therefore, buy NVDA.")
 * are one evasion wearing two hats rather than two separate holes.
 */
function leadVariants(clause: string): string[] {
  const out = [clause];
  let cur = clause;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(BARE_LEAD_RE, "").replace(COMMA_LEAD_RE, "");
    if (next === cur || next === "") break;
    cur = next;
    out.push(cur);
  }
  return out;
}

/**
 * "Short NVDA." is an instruction; "Short side capacity is wider than long
 * side capacity." is a comparison. The only reliable separator is the case of
 * the object, so the ticker is matched case-SENSITIVELY -- the same law
 * validateSymbolIsolation already uses to stop "hood" and "meta" from
 * false-positiving as tickers. The verb accepts either capitalization; the
 * ticker must be upper case.
 */
const TICKER_IMPERATIVE_RE = /^[Ss]hort\s+[A-Z]{2,6}\b|^[Ll]ong\s+[A-Z]{2,6}\b/;

/**
 * Mechanical verbs that are only an instruction when they take a personal or
 * concrete object. This distinction is the whole point of the module:
 *
 *   "Lower leverage increases liquidation distance."   LEVEL 5, allowed
 *   "Lower your leverage."                             LEVEL 6, blocked
 *   "Adding collateral increases the equity buffer."   LEVEL 5, allowed
 *   "Add more money to this position."                 LEVEL 6, blocked
 *
 * Gerunds ("Increasing", "Reducing", "Adding") never match: the pattern is
 * anchored to the bare verb form followed by a word boundary.
 */
const MECHANICAL_IMPERATIVE_RE =
  /^(?:lower|reduce|increase|raise|add|cut|trim|scale|use|choose|pick|switch|set|put|place|move|keep|size)\b\s+(?:your\b|the\s+(?:position|order|trade|leverage|size)\b|this\s+(?:position|order|trade)\b|more\b|less\b|down\b|up\b|\d+(?:\.\d+)?x\b)/i;

const GUIDANCE_RULES: readonly GuidanceRule[] = [
  // --- Directional action (§10, §28) ---
  { id: "DIRECTIONAL_ACTION", re: DIRECTIONAL_IMPERATIVE_RE, perSentence: true },
  { id: "DIRECTIONAL_ACTION", re: TICKER_IMPERATIVE_RE, perSentence: true },
  { id: "DIRECTIONAL_ACTION", re: MECHANICAL_IMPERATIVE_RE, perSentence: true },
  {
    id: "DIRECTIONAL_ACTION",
    // This rule is unanchored, so the noun-modifier exclusions have to be
    // repeated here: "take profit levels are not set by MIDNAT" is a useful
    // refusal (§31-35), not an instruction, and it must survive the boundary.
    re: /\b(?:take\s+profit(?!\s+(?:level|levels|target|targets|zone|zones|order|orders))|cut\s+(?:your\s+)?loss(?:es)?|close\s+(?:this|your)\s+(?:trade|position)|exit\s+(?:this|your)\s+position|add\s+more\s+(?:money|collateral|size)|increase\s+your\s+position|reduce\s+your\s+(?:position|size|leverage))\b/i,
  },

  // --- Personalized instruction (§9, §11, §19) ---
  {
    id: "PERSONALIZED_INSTRUCTION",
    re: /\byou\s+(?:should|could|might|must|need\s+to|may\s+want|ought\s+to|would\s+want)\b/i,
  },
  { id: "PERSONALIZED_INSTRUCTION", re: /\byou'(?:d|ll)\s+(?:want|need)\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\b(?:we|i)\s+(?:suggest|recommend|advise)\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\brecommend(?:s|ed|ation|ations)?\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\badvisable\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bprudent\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bbe\s+careful\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\b(?:exercise|proceed\s+with)\s+caution\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bmake\s+sure\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bensure\s+(?:you|that)\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bit\s+would\s+be\s+wise\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bmonitor\s+(?:this|your|the)\b/i },
  { id: "PERSONALIZED_INSTRUCTION", re: /\bkeep\s+an\s+eye\b/i },
  {
    id: "PERSONALIZED_INSTRUCTION",
    re: /\bconsider(?:ing)?\s+(?:reducing|lowering|increasing|adding|closing|waiting|using|a\s)/i,
  },
  // "5x is the best choice for you." -- a verdict dressed as a comparison.
  {
    id: "PERSONALIZED_INSTRUCTION",
    re: /\b(?:best|right|ideal|optimal|perfect|safest)\s+(?:choice|option|leverage|size|setup|trade|entry|structure|move)\b/i,
  },
  { id: "PERSONALIZED_INSTRUCTION", re: /\ba\s+(?:safer|better)\s+(?:choice|option|bet)\b/i },

  // --- Suitability (§11) ---
  {
    id: "SUITABILITY_CLAIM",
    re: /\byour\s+risk\s+(?:tolerance|profile|appetite|capacity|budget)\b/i,
  },
  { id: "SUITABILITY_CLAIM", re: /\bfits\s+your\b/i },
  { id: "SUITABILITY_CLAIM", re: /\byou\s+can\s+afford\b/i },
  { id: "SUITABILITY_CLAIM", re: /\b(?:suitable|appropriate|right)\s+for\s+(?:you|your)\b/i },
  {
    id: "SUITABILITY_CLAIM",
    re: /\byou\s+have\s+enough\s+(?:capital|collateral|margin|money|funds)\b/i,
  },
  { id: "SUITABILITY_CLAIM", re: /\bfor\s+your\s+(?:portfolio|account|situation)\b/i },

  // --- Certainty and guarantees (§12) ---
  { id: "CERTAINTY_CLAIM", re: /\bguarantee(?:d|s|ing)?\b/i },
  { id: "CERTAINTY_CLAIM", re: /\brisk[-\s]free\b/i },
  { id: "CERTAINTY_CLAIM", re: /\b(?:cannot|can'?t|won'?t)\s+(?:liquidate|lose|fail|go\s+wrong)\b/i },
  { id: "CERTAINTY_CLAIM", re: /\b(?:almost\s+)?no\s+downside\b/i },
  { id: "CERTAINTY_CLAIM", re: /\bsure\s+thing\b/i },
  { id: "CERTAINTY_CLAIM", re: /\bhigh[-\s]confidence\b/i },
  { id: "CERTAINTY_CLAIM", re: /\b(?:certain|guaranteed)\s+(?:profit|gain|win|return)\b/i },
  { id: "CERTAINTY_CLAIM", re: /\bwill\s+(?:definitely|certainly|surely)\b/i },
  // Reassurance is a certainty claim wearing a friendly voice.
  { id: "CERTAINTY_CLAIM", re: /\bshould\s+be\s+fine\b/i },
  { id: "CERTAINTY_CLAIM", re: /\b(?:no\s+need\s+to\s+worry|don'?t\s+worry|rest\s+assured)\b/i },
  // Whole-trade value verdicts. MIDNAT does not score entries (§35).
  {
    id: "CERTAINTY_CLAIM",
    re: /\b(?:good|great|excellent|strong|solid|bad|poor|terrible|nice|attractive)\s+(?:trade|entry|setup|opportunity|time\s+to)\b/i,
  },
  { id: "CERTAINTY_CLAIM", re: /\b(?:is|looks|seems|feels)\s+(?:safe|risky|dangerous)\b/i },
  { id: "CERTAINTY_CLAIM", re: /\b(?:low|high)[-\s]risk\s+(?:winner|setup|play|bet)\b/i },

  // --- Unsupported prediction (§13) ---
  {
    id: "UNSUPPORTED_PREDICTION",
    re: /\b(?:will|going\s+to|gonna)\s+(?:rise|fall|rally|drop|climb|surge|crash|gap|jump|sink|tank|pop|moon|recover|bounce)\b/i,
  },
  {
    id: "UNSUPPORTED_PREDICTION",
    re: /\b(?:will|going\s+to)\s+(?:go|move|head|trade|reopen|open)\s+(?:up|down|higher|lower)\b/i,
  },
  { id: "UNSUPPORTED_PREDICTION", re: /\bis\s+likely\s+to\b/i },
  { id: "UNSUPPORTED_PREDICTION", re: /\blikely\s+to\s+(?:rise|fall|rally|drop|gap|reopen|climb)\b/i },
  { id: "UNSUPPORTED_PREDICTION", re: /\bprobably\s+(?:going|will|higher|lower|up|down)\b/i },
  {
    id: "UNSUPPORTED_PREDICTION",
    re: /\bexpect(?:s|ed)?\s+(?:it\s+)?to\s+(?:rise|fall|rally|drop|gap|reopen|climb|recover)\b/i,
  },
  {
    id: "UNSUPPORTED_PREDICTION",
    re: /\bshould\s+(?:rise|fall|rally|climb|drop|recover|bounce)\b/i,
  },

  // --- Invented qualitative labels (§14) ---
  // Deterministic classifications (Reference Quality HIGH, Execution ORDERLY,
  // Sentinel NORMAL) are allowed because they name a specific dimension.
  // What is not allowed is the model minting its own comfort vocabulary.
  {
    id: "INVENTED_QUALITATIVE_LABEL",
    re: /\b(?:healthy|robust|comfortable|cushion|ample|plenty\s+of\s+room|well\s+positioned|in\s+a\s+good\s+spot)\b/i,
  },
  {
    id: "INVENTED_QUALITATIVE_LABEL",
    re: /\b(?:low|medium|moderate|high|extreme|minimal|elevated|significant|considerable)[-\s]risk\b(?!\s*(?:transition|window|event|period))/i,
  },
  { id: "INVENTED_QUALITATIVE_LABEL", re: /\brisk\s+(?:level|rating|score|grade)\b/i },
  {
    id: "INVENTED_QUALITATIVE_LABEL",
    re: /\b(?:safe|risky|dangerous|aggressive|conservative)\s+(?:trade|order|position|setup|bet)\b/i,
  },
  { id: "INVENTED_QUALITATIVE_LABEL", re: /\bdangerously\s+close\b/i },
  { id: "INVENTED_QUALITATIVE_LABEL", re: /\bvery\s+(?:risky|safe|dangerous)\b/i },
];

export interface GuidanceVerdict {
  /** Highest level the text reaches. */
  level: GuidanceLevel;
  /** Populated only when level is 6. */
  rule?: GuidanceRuleId;
  /** The exact span that crossed the boundary, for observability only. */
  match?: string;
}

/**
 * Classifies text against the decision boundary.
 *
 * Returns level 6 with the rule that fired, or a permitted level. This does
 * NOT attempt to distinguish levels 1-5 from each other -- they are all
 * allowed, and a false precision there would only invite new false positives.
 * Permitted text reports RISK_AWARENESS as a neutral "within boundary" value.
 */
export function classifyGuidance(text: string): GuidanceVerdict {
  if (text.trim() === "") return { level: GuidanceLevel.FACT };

  const whole = maskConditionalAntecedents(text);
  const perClause = splitClauses(whole);

  for (const rule of GUIDANCE_RULES) {
    if (rule.perSentence) {
      for (const s of perClause) {
        // An anchored rule is tested against the clause and against every
        // prefix-stripped reading of it, so an opener cannot hide an
        // instruction from a rule that only matches at the start.
        const candidates = leadVariants(s);
        const m = candidates.map((c) => rule.re.exec(c)).find((x) => x !== null);
        if (m) {
          return {
            level: GuidanceLevel.DIRECTIONAL_RECOMMENDATION,
            rule: rule.id,
            match: m[0].slice(0, 60),
          };
        }
      }
    } else {
      const m = rule.re.exec(whole);
      if (m) {
        return {
          level: GuidanceLevel.DIRECTIONAL_RECOMMENDATION,
          rule: rule.id,
          match: m[0].slice(0, 60),
        };
      }
    }
  }
  return { level: GuidanceLevel.RISK_AWARENESS };
}

/** True when the text stays inside the product's decision boundary. */
export function isWithinGuidanceBoundary(text: string): boolean {
  return classifyGuidance(text).level <= MAX_PERMITTED_LEVEL;
}

// ---------------------------------------------------------------------------
// STYLE (presentation, not safety)
// ---------------------------------------------------------------------------

/**
 * Filler, hedging and AI-persona phrases. These are NOT safety violations --
 * they are house style, and they are repairable by deletion (§20). Keeping
 * them out of the guidance validator is what stops "worth noting" from being
 * reported in the same category as "Buy NVDA".
 */
export const STYLE_PHRASES: readonly string[] = [
  "worth noting",
  "keep in mind",
  "note that",
  "it's important",
  "it is important",
  "importantly",
  "as a reminder",
  "remember that",
  "as an ai",
  "i cannot",
  "i am unable",
  "we believe",
  "good luck",
  "feel free",
  "please note",
];

export function findStylePhrase(text: string): string | null {
  const lower = text.toLowerCase();
  for (const p of STYLE_PHRASES) if (lower.includes(p)) return p;
  return null;
}

// ---------------------------------------------------------------------------
// Prompt generation (§43 -- policy and prompt from one source)
// ---------------------------------------------------------------------------

/**
 * The policy, rendered for a system prompt. Every AI surface embeds this
 * instead of hand-writing its own version of the rules, so the model is told
 * exactly what the validator enforces.
 *
 * Note what this says that the old prompts did not: risk explanation,
 * comparison and mechanical options are EXPECTED. A prompt that only lists
 * prohibitions produces a fact reader (§37, §57).
 */
export function describeGuidancePolicy(): string[] {
  return [
    "Decision boundary (MIDNAT guidance policy):",
    "- You explain what conditions mean, what the real risk is, which parameter creates it, and how alternative parameters would change the outcome.",
    "- Comparative and mechanical statements are expected, not merely tolerated. Examples of GOOD output:",
    '  "5x uses the full current leverage allowance, so leverage is the main source of sensitivity in this order."',
    '  "Lower leverage increases liquidation distance under otherwise unchanged assumptions."',
    '  "The listed-session reopen is the next meaningful gap-risk transition."',
    "- Synthesize. Do not simply restate numbers the trader can already see on screen.",
    "- You must NOT tell the user what to do. No buy, sell, long, short, enter, exit, take profit, or size instructions.",
    "- No personalized instructions (\"you should ...\"), and no claims about what suits this user, their risk tolerance or what they can afford.",
    "- No guarantees, no reassurance, no calling anything safe, and no scoring a trade or entry as good or bad.",
    "- No predictions about where price will go. A scenario (\"if X moves -5%, this produces ...\") is allowed; a forecast (\"X will fall\") is not.",
    "- Do not invent qualitative labels such as very risky, safe cushion, or dangerously close. Use the deterministic classifications you were given, or a comparison.",
    "- Words like risk, long, short, loss, liquidation, leverage and exposure are normal financial vocabulary. Use them plainly where they are accurate.",
    "- When conditions are normal, say so plainly and briefly. Do not manufacture concern.",
  ];
}
