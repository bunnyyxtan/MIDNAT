/**
 * MIDNAT AI validation pipeline.
 *
 * Every piece of AI prose that reaches a trading surface passes through this
 * module. Pure functions, no IO, fully unit-tested. The same pipeline guards
 * the desk, order intelligence and ask, so there is exactly ONE definition of
 * acceptable output on this exchange.
 *
 * ---------------------------------------------------------------------------
 * THREE VALIDATORS, THREE DIFFERENT POWERS (§17-§21)
 * ---------------------------------------------------------------------------
 * The previous design had ONE reject function. A field that ran four
 * characters over its budget came back as a rejection indistinguishable from
 * an invented price, and the caller did the only thing it could: threw away a
 * correct, safe, useful read and rendered deterministic copy instead. A
 * cosmetic problem was being punished with a capability loss.
 *
 * Formatting is not a safety property. The two are now separated:
 *
 *   1. AUTHORITY   Is every number and symbol true to the fact pack?
 *                  STRICT. Never weakened. Failure -> deterministic fallback.
 *
 *   2. GUIDANCE    Does this stay inside the product's decision boundary?
 *                  SEMANTIC, not vocabulary. Failure -> deterministic fallback.
 *                  (See ./intelligence/guidancePolicy.ts.)
 *
 *   3. PRESENTATION Does this fit the space and the house style?
 *                  REPAIRABLE. Failure -> fix the text, keep the intelligence.
 *                  Fallback only when no clean presentation can be produced.
 *
 * Ordering matters and is enforced by runIntelligencePipeline: truth first,
 * boundary second, cosmetics last. Repaired text is re-validated for truth and
 * guidance, because a repair that changed meaning would otherwise bypass the
 * two validators that matter.
 *
 * Directive grounding:
 *  - §6, §26 no vocabulary-presence checks; risk/long/short/loss are normal words
 *  - §21     never one combined reject function
 *  - §22     presentation recovery order; never discard intelligence for length
 *  - §25     soft budget plus a generous hard cap, not one brittle cap
 *  - §33     output must never reference another configured market
 *  - §34     every number in prose must match the fact pack within tolerance
 *  - §45     only authority, guidance and provider failures may cause fallback
 */
import { createHash } from "node:crypto";
import { logger } from "./logger";
import {
  classifyGuidance,
  findStylePhrase,
  GuidanceLevel,
  splitSentences,
  type GuidanceRuleId,
} from "./intelligence/guidancePolicy";

// ---------------------------------------------------------------------------
// Canonical serialization + hashing
// ---------------------------------------------------------------------------

/**
 * Deterministic JSON: object keys sorted at every level. The analysis
 * context hash must not depend on property insertion order, only on values.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// ---------------------------------------------------------------------------
// Model transport helper
// ---------------------------------------------------------------------------

/**
 * Claude family models wrap JSON in markdown code fences despite
 * response_format json_object. Output hashes always cover the exact raw
 * completion text; this only unwraps a single complete fenced payload.
 * Anything else (prose around JSON, partial output) stays a hard error so
 * model-format failures remain visible.
 */
export function extractJsonObject(raw: string): string {
  let text = raw.trim();
  const fence = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?\s*```$/.exec(text);
  if (fence?.[1]) text = fence[1].trim();
  if (!text.startsWith("{") || !text.endsWith("}")) {
    throw new Error("model returned non-JSON output");
  }
  return text;
}

// ---------------------------------------------------------------------------
// Presentation rules (cosmetic, repairable)
// ---------------------------------------------------------------------------

/** En dash and em dash are banned everywhere, including deterministic copy. */
export const EM_DASH_RE = /[\u2013\u2014]/;

/** Markdown or structural noise has no place in a one-card readout. */
export const MARKDOWN_RE = /```|\*\*|__|^#{1,6}\s|^[-*]\s/m;

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Sentence terminators followed by a capital letter or end of text.
 * Decimal points inside numbers (91.09) never match because the character
 * after the dot is a digit, not whitespace.
 */
export function countSentences(text: string): number {
  const trimmed = text.trim();
  if (trimmed === "") return 0;
  const matches = trimmed.match(/[.!?]+(?=\s+\p{Lu}|\s*$)/gu);
  // Text without terminal punctuation still reads as one sentence.
  return Math.max(1, matches?.length ?? 1);
}

/**
 * One prose field's contract.
 *
 * maxChars is a SOFT budget: it is what the prompt asks for and what the
 * model is measured against. hardChars is the point at which the text no
 * longer fits its UI space and must be repaired. Keeping them separate is
 * what stops a 4-character overrun from costing a whole read (§25).
 */
export interface ProseField {
  name: string;
  text: string | undefined;
  required: boolean;
  maxSentences?: number;
  maxWords?: number;
  /** Soft budget. Stated in the prompt, tracked as a metric. */
  maxChars: number;
  /** Absolute ceiling. Defaults to 1.5x the soft budget. */
  hardChars?: number;
}

/** The ceiling a field is actually repaired against. */
export function hardCapFor(f: ProseField): number {
  return f.hardChars ?? Math.round(f.maxChars * 1.5);
}

// ---------------------------------------------------------------------------
// Result types (§44)
// ---------------------------------------------------------------------------

export type ValidationResult = { ok: true } | { ok: false; reason: string };

export type PresentationCode =
  | "TOO_LONG"
  | "TOO_MANY_SENTENCES"
  | "TOO_MANY_WORDS"
  | "NEWLINE"
  | "MARKDOWN"
  | "EM_DASH"
  | "STYLE_PHRASE";

/** A repair that was applied to one field, for observability (§47). */
export interface PresentationRepair {
  field: string;
  code: PresentationCode;
  detail?: string;
  beforeChars: number;
  afterChars: number;
}

export type PipelineOutcome =
  | "ACCEPTED"
  | "AUTHORITY_REJECT"
  | "GUIDANCE_REJECT"
  | "PRESENTATION_UNREPAIRABLE";

export interface PipelineResult {
  outcome: PipelineOutcome;
  /** Field text after any repair. Only meaningful when outcome is ACCEPTED. */
  fields: Record<string, string | undefined>;
  /** Empty when nothing needed fixing. */
  repairs: readonly PresentationRepair[];
  /** Machine reason for a reject, e.g. NUMERIC_MISMATCH:15 or SUITABILITY_CLAIM. */
  code?: string;
  /** Set when outcome is GUIDANCE_REJECT. */
  guidanceRule?: GuidanceRuleId;
  /** True when the model exceeded a SOFT budget, whether or not it was repaired. */
  overSoftBudget: boolean;
}

// ---------------------------------------------------------------------------
// VALIDATOR 2: GUIDANCE BOUNDARY (§19)
// ---------------------------------------------------------------------------

/**
 * Semantic decision-boundary check. Delegates to the guidance policy so that
 * the rules enforced here are the same object the prompts are generated from.
 *
 * This deliberately performs NO vocabulary-presence testing. "risk", "long",
 * "short", "loss", "leverage" and "exposure" are ordinary financial words and
 * their presence is never a violation (§6, §26).
 */
export function validateGuidanceBoundary(text: string): ValidationResult {
  const v = classifyGuidance(text);
  if (v.level === GuidanceLevel.DIRECTIONAL_RECOMMENDATION) {
    return { ok: false, reason: v.rule ?? "GUIDANCE_BOUNDARY" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// VALIDATOR 3: PRESENTATION (§20) + REPAIR (§22)
// ---------------------------------------------------------------------------

/**
 * Non-destructive normalization: fixes house-style problems without removing
 * any claim. Markdown emphasis is unwrapped, dashes are resolved by context
 * (a dash between digits is a range and becomes "to"; anywhere else it is
 * punctuation and becomes a comma), and newlines collapse to spaces.
 */
export function normalizePresentation(text: string): string {
  return text
    .replace(/```+/g, " ")
    .replace(/\*\*|__/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*]\s+/gm, "")
    // A dash between two numbers is a range, not punctuation.
    .replace(/(\d)\s*[\u2013\u2014]\s*(\d)/g, "$1 to $2")
    .replace(/\s*[\u2013\u2014]\s*/g, ", ")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:%])/g, "$1")
    .replace(/,\s*,/g, ",")
    .trim();
}

/**
 * Drops whole sentences from the end until the text fits.
 *
 * Sentences are the unit because a sentence is the smallest span that is
 * still a complete claim. Dropping half a sentence produces text that reads
 * as a statement but is not one.
 */
function fitBySentence(text: string, maxChars: number, maxSentences?: number): string {
  const parts = splitSentences(text);
  if (parts.length === 0) return "";
  let kept = parts;
  if (maxSentences !== undefined && kept.length > maxSentences) {
    kept = kept.slice(0, maxSentences);
  }
  while (kept.length > 1 && kept.join(" ").length > maxChars) {
    kept = kept.slice(0, -1);
  }
  return kept.join(" ");
}

/**
 * Last resort for a single sentence that alone exceeds the hard cap: clip at
 * the last WORD boundary that fits and mark the cut with an ellipsis.
 *
 * Never cuts mid-word (§22). A partial sentence is worse than a whole one,
 * which is why this only runs when there is no earlier sentence boundary to
 * cut at, and why the marker is visible rather than silent.
 */
function clipAtWord(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const budget = Math.max(1, maxChars - 1);
  const slice = text.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  const base = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).replace(/[\s,;:.]+$/, "");
  return `${base}\u2026`;
}

/**
 * PRESENTATION validator + repair for one field.
 *
 * Returns the repaired text and the list of repairs applied. A field that was
 * already clean returns unchanged with no repairs, which is the common case.
 */
export function repairField(f: ProseField): {
  text: string | undefined;
  repairs: PresentationRepair[];
  overSoft: boolean;
  unrepairable?: string;
} {
  const repairs: PresentationRepair[] = [];
  if (f.text === undefined) {
    if (f.required) return { text: undefined, repairs, overSoft: false, unrepairable: `EMPTY_FIELD:${f.name}` };
    return { text: undefined, repairs, overSoft: false };
  }
  if (typeof f.text !== "string") {
    return { text: undefined, repairs, overSoft: false, unrepairable: `NOT_TEXT:${f.name}` };
  }

  const original = f.text;
  let text = original;
  const overSoft = original.length > f.maxChars;
  const hard = hardCapFor(f);

  const record = (code: PresentationCode, before: string, after: string, detail?: string): void => {
    repairs.push({
      field: f.name,
      code,
      ...(detail === undefined ? {} : { detail }),
      beforeChars: before.length,
      afterChars: after.length,
    });
  };

  // 1. Style-level noise that does not change any claim.
  if (/[\r\n]/.test(text)) {
    const next = normalizePresentation(text);
    record("NEWLINE", text, next);
    text = next;
  }
  if (MARKDOWN_RE.test(text)) {
    const next = normalizePresentation(text);
    record("MARKDOWN", text, next);
    text = next;
  }
  if (EM_DASH_RE.test(text)) {
    const next = normalizePresentation(text);
    record("EM_DASH", text, next);
    text = next;
  }

  // 2. Filler and AI persona. Removing the words surgically wrecks the
  //    grammar around them, so the offending SENTENCE is dropped instead --
  //    but only when another sentence survives to carry the field.
  let phrase = findStylePhrase(text);
  let styleGuard = 0;
  while (phrase !== null && styleGuard++ < 8) {
    const parts = splitSentences(text);
    const remaining = parts.filter((s) => findStylePhrase(s) === null);
    if (remaining.length === 0) {
      // Nothing survives. A required field has to fall back; an optional one
      // simply does not render, which costs the reader one line instead of
      // the whole answer.
      if (f.required) {
        return { text: undefined, repairs, overSoft, unrepairable: `STYLE_PHRASE:${phrase}` };
      }
      record("STYLE_PHRASE", text, "", phrase);
      return { text: undefined, repairs, overSoft };
    }
    const next = remaining.join(" ");
    record("STYLE_PHRASE", text, next, phrase);
    text = next;
    phrase = findStylePhrase(text);
  }

  // 3. Fit. Sentence count first, then the hard character ceiling.
  if (f.maxSentences !== undefined && countSentences(text) > f.maxSentences) {
    const next = fitBySentence(text, hard, f.maxSentences);
    record("TOO_MANY_SENTENCES", text, next);
    text = next;
  }
  if (text.length > hard) {
    let next = fitBySentence(text, hard, f.maxSentences);
    if (next.length > hard) next = clipAtWord(next, hard);
    record("TOO_LONG", text, next);
    text = next;
  }
  if (f.maxWords !== undefined && countWords(text) > f.maxWords) {
    const words = text.trim().split(/\s+/).filter(Boolean);
    const next = words.slice(0, f.maxWords).join(" ").replace(/[\s,;:]+$/, "");
    record("TOO_MANY_WORDS", text, next);
    text = next;
  }

  text = text.trim();
  if (text === "" && f.required) {
    return { text: undefined, repairs, overSoft, unrepairable: `EMPTY_FIELD:${f.name}` };
  }
  return { text: text === "" ? undefined : text, repairs, overSoft };
}

// ---------------------------------------------------------------------------
// Symbol isolation (§33) -- AUTHORITY
// ---------------------------------------------------------------------------

/**
 * Rejects prose that references any OTHER configured market. Tickers are
 * matched case-SENSITIVELY as standalone uppercase tokens so that common
 * words ("hood", "meta" in lowercase prose) never false-positive, while
 * "TSLA", "TSLA's" and "(TSLA)" are all caught.
 */
export function validateSymbolIsolation(
  text: string,
  bannedSymbols: readonly string[],
): ValidationResult {
  for (const sym of bannedSymbols) {
    const s = sym.trim().toUpperCase();
    if (s.length < 2) continue;
    const re = new RegExp(`(?<![A-Z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Z0-9])`);
    if (re.test(text)) {
      return { ok: false, reason: `SYMBOL_MISMATCH:${s}` };
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Numeric consistency (§34) -- AUTHORITY
// ---------------------------------------------------------------------------

export interface NumericToken {
  raw: string;
  value: number;
}

/**
 * Pulls numeric claims out of prose. "24/7" is a product literal, not a
 * numeric claim, and is stripped before extraction. Currency symbols,
 * thousands separators, %, x and bps suffixes are normalized away; the
 * VALUE is compared, the unit is the writer's business.
 */
export function extractNumericTokens(text: string): NumericToken[] {
  const cleaned = text
    .replace(/\b24\/7\b/g, " ")
    // "each 1% adverse move costs 3% of collateral" is a ratio, and the 1
    // is its denominator -- the unit the rate is quoted per, not a claim
    // that anything moved 1%. It is also the plainest way in English to
    // explain what leverage does, so rejecting it discarded otherwise
    // correct reads (it was the single largest source of fallback across
    // both models once the length caps were fixed). Only the literal 1
    // written as a percentage after each/every/per/a is neutralized: a
    // fabricated "1x" or "$1" still has to match the fact pack.
    .replace(/\b(?:each|every|per|an?)\s+1\s*(?:%|percent\b)/gi, " ");
  const out: NumericToken[] = [];
  const re = /-?\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const raw = m[0];
    const numeric = raw.replace(/[$,]/g, "");
    const value = Number.parseFloat(numeric);
    if (Number.isFinite(value)) out.push({ raw, value: Math.abs(value) });
  }
  return out;
}

/** Decimal places actually written, for precision-aware tolerance. */
function writtenDecimals(raw: string): number {
  const dot = raw.indexOf(".");
  return dot === -1 ? 0 : raw.length - dot - 1;
}

/**
 * A written number matches an allowed value when it agrees within the
 * precision it was written at (half a unit in the last place) or within
 * 0.5% relative tolerance, whichever is looser. "91" matches 91.09 via
 * integer precision; "4.6" matches 4.62; "1,200" matches 1200. A tighter
 * relative band than this starts rejecting honest roundings; a looser one
 * lets the model drift prices by dollars.
 */
export function matchesAllowed(token: NumericToken, allowed: readonly number[]): boolean {
  const halfUlp = 0.5 * Math.pow(10, -writtenDecimals(token.raw));
  for (const a of allowed) {
    const abs = Math.abs(a);
    const tol = Math.max(halfUlp, abs * 0.005, 0.005);
    if (Math.abs(token.value - abs) <= tol) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Number words -- normalization before authority (§WORD-FORM NUMBERS)
// ---------------------------------------------------------------------------

const ONES_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19,
};
const TENS_WORDS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** Every spelled number the validator understands, keyed by normalized text. */
const NUMBER_WORD_VALUES: ReadonlyMap<string, number> = (() => {
  const m = new Map<string, number>([["hundred", 100]]);
  for (const [w, v] of Object.entries(ONES_WORDS)) m.set(w, v);
  for (const [tw, tv] of Object.entries(TENS_WORDS)) {
    m.set(tw, tv);
    for (const [ow, ov] of Object.entries(ONES_WORDS)) {
      if (ov >= 1 && ov <= 9) m.set(`${tw} ${ow}`, tv + ov);
    }
  }
  return m;
})();

/**
 * Units that turn a spelled number into a CLAIM. Normalization is anchored to
 * these on purpose: "one of the nine markets" must stay invisible to numeric
 * authority, while "thirty bps" must not.
 */
const CLAIM_UNIT_SOURCE = String.raw`%|(?:bps|basis\s+points?|percent|pct|dollars?|usd|x|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b`;

const NUMBER_WORD_RE = (() => {
  // Longest first so "twenty five" wins over "twenty".
  const alts = [...NUMBER_WORD_VALUES.keys()]
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/ /g, String.raw`[-\s]+`));
  return new RegExp(
    String.raw`\b(${alts.join("|")})\b(?=\s*(?:${CLAIM_UNIT_SOURCE}))`,
    "gi",
  );
})();

/**
 * Rewrites spelled numbers to digits, but ONLY where a unit follows.
 *
 * Digit-only extraction was a live escape hatch: "divergence widened to thirty
 * bps" carried no digit, so numeric authority never saw a claim at all. The
 * unit anchor is what makes closing it safe -- ordinary prose ("one of the
 * markets", "no one") has no unit behind the word and is left untouched, so
 * this cannot manufacture a numeric claim where the writer made none.
 *
 * Coverage is 0-99 plus "hundred". Larger spelled magnitudes ("five hundred
 * bps") normalize to their trailing component and therefore fail closed.
 */
export function normalizeNumberWords(text: string): string {
  return text.replace(NUMBER_WORD_RE, (whole) => {
    const key = whole.toLowerCase().replace(/[-\s]+/g, " ");
    const value = NUMBER_WORD_VALUES.get(key);
    return value === undefined ? whole : String(value);
  });
}

// ---------------------------------------------------------------------------
// Duration authority -- PHRASE-scoped, never value-scoped
// ---------------------------------------------------------------------------

/**
 * Durations the writer may state, keyed BY UNIT. The keying is load-bearing:
 * a real 5-minute age must not license "5 hours".
 */
export interface AllowedDurations {
  seconds?: ReadonlySet<number>;
  minutes?: ReadonlySet<number>;
  hours?: ReadonlySet<number>;
  days?: ReadonlySet<number>;
}

type DurationUnit = keyof AllowedDurations;

/**
 * The grammars production intentionally supports. Single letters (5m, 2h) are
 * deliberately EXCLUDED: "m" is the standard suffix for millions, so blessing
 * it would let "open interest is 5m" ride in on a 5-minute age.
 */
const DURATION_UNIT_BY_WORD: Record<string, DurationUnit> = {
  second: "seconds", seconds: "seconds", sec: "seconds", secs: "seconds",
  minute: "minutes", minutes: "minutes", min: "minutes", mins: "minutes",
  hour: "hours", hours: "hours", hr: "hours", hrs: "hours",
  day: "days", days: "days",
};

/**
 * A duration span: an INTEGER numeral bound to a time unit.
 *
 *  - integer only, so "1.5 minutes" is never recognized and stays a claim;
 *  - no leading sign, so "-5 minutes ago" is never exempted;
 *  - no leading "$", so "$30" can never be read as a duration;
 *  - no leading digit or ".", so the "5" inside "1.5" cannot be peeled off.
 */
const DURATION_PHRASE_RE =
  /(?<![-\u2011\u2013\w.$])(\d+)\s*[-\u2011\u2013 ]?(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/gi;

/**
 * A duration span with two bounds sharing one trailing unit: "15 to 17
 * minutes", "15-17 minutes", "between 15 and 17 minutes".
 *
 * The single-span grammar binds a numeral to the unit that FOLLOWS it, so in
 * "15 to 17 minutes ago" it recognizes only "17 minutes". The leading bound is
 * left behind as a bare numeral and validated as telemetry, which rejects a
 * sentence the writer was entitled to write. The dash form is worse: the
 * lookbehind that stops a digit being peeled out of "1.5" also refuses "17"
 * when a hyphen precedes it, so "15-17 minutes" recognizes nothing at all and
 * both numerals are rejected.
 *
 * Both bounds must be authorized in that unit for the span to be neutralized.
 * A range the writer was not given stays in place and both of its numerals
 * face the validator, which is the whole point: this widens the GRAMMAR, never
 * the allow-list.
 */
const DURATION_RANGE_RE =
  /(?<![-\u2011\u2013\w.$])(\d+)(?:\s+to\s+|\s*[-\u2011\u2013]\s*|\s+and\s+)(\d+)\s*[-\u2011\u2013 ]?(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/gi;

export interface DurationMaskResult {
  /** Text with authorized duration spans blanked, for numeric validation. */
  masked: string;
  /** Spans neutralized because that value is real IN THAT UNIT. */
  authorized: string[];
  /** Duration-shaped spans left in place; their numerals stay validated. */
  unauthorized: string[];
}

/**
 * Blanks duration spans whose value the writer was actually given.
 *
 * The desk prompt states its own change window ("transitions from the last 30
 * minutes") and hands the model the age of each transition. Those are facts
 * the writer may repeat, but they are not telemetry. Putting them in the
 * numeric allow-list instead would exempt the VALUE everywhere -- this
 * validator is deliberately unit-agnostic, so allowing 30 would also bless an
 * invented "divergence is 30 bps". The exemption is therefore carried by the
 * PHRASE: only the recognized span is neutralized, only for the unit it was
 * authorized in, and every other numeral in the sentence is still validated.
 */
export function maskDurationPhrases(
  text: string,
  allowed: AllowedDurations,
): DurationMaskResult {
  const authorized: string[] = [];
  const unauthorized: string[] = [];

  // Ranges first. The single-span pass would otherwise consume the trailing
  // bound of "15 to 17 minutes" and strand the leading one, so the order here
  // is load-bearing rather than incidental.
  const rangesMasked = text.replace(
    DURATION_RANGE_RE,
    (whole: string, lowDigits: string, highDigits: string, unitWord: string) => {
      const unit = DURATION_UNIT_BY_WORD[unitWord.toLowerCase()];
      const set = unit === undefined ? undefined : allowed[unit];
      if (set !== undefined && set.has(Number(lowDigits)) && set.has(Number(highDigits))) {
        authorized.push(whole);
        return " ";
      }
      // Left in place deliberately: the single-span pass will look at it again,
      // and whichever numerals remain unauthorized go to the validator.
      return whole;
    },
  );

  const masked = rangesMasked.replace(
    DURATION_PHRASE_RE,
    (whole: string, digits: string, unitWord: string) => {
      const unit = DURATION_UNIT_BY_WORD[unitWord.toLowerCase()];
      const set = unit === undefined ? undefined : allowed[unit];
      if (set !== undefined && set.has(Number(digits))) {
        authorized.push(whole);
        return " ";
      }
      unauthorized.push(whole);
      return whole;
    },
  );
  return { masked, authorized, unauthorized };
}

/**
 * Durations derived from ONE authoritative age in seconds, rendered the way
 * the product renders it.
 *
 * ROUNDING LAW: the tolerance is ZERO, and it does not need to be anything
 * else. Every surface hands the model an age that has already been rounded by
 * `Math.round` from the same stored seconds this function reads, so renderer
 * and validator agree by construction rather than by tolerance. A unit is only
 * authorized once the age actually reaches it, so a 45-second age never
 * licenses "1 minute".
 */
export function durationsFromAgeSeconds(ageSec: number | null | undefined): AllowedDurations {
  if (ageSec === null || ageSec === undefined || !Number.isFinite(ageSec) || ageSec < 0) {
    return {};
  }
  const out: AllowedDurations = { seconds: new Set([Math.round(ageSec)]) };
  if (ageSec >= 60) out.minutes = new Set([Math.round(ageSec / 60)]);
  if (ageSec >= 3600) out.hours = new Set([Math.round(ageSec / 3600)]);
  if (ageSec >= 86400) out.days = new Set([Math.round(ageSec / 86400)]);
  return out;
}

/** Unions duration authority from several sources, preserving unit keying. */
export function mergeDurations(...parts: readonly AllowedDurations[]): AllowedDurations {
  const out: AllowedDurations = {};
  for (const unit of ["seconds", "minutes", "hours", "days"] as const) {
    const values = new Set<number>();
    for (const p of parts) for (const v of p[unit] ?? []) values.add(v);
    if (values.size > 0) out[unit] = values;
  }
  return out;
}

/**
 * Any Unicode decimal digit that is NOT ASCII 0-9.
 *
 * Both `extractNumericTokens` and the duration recognizer match on `\d`, which
 * is ASCII-only, so a numeral written in full-width or Arabic-Indic digits
 * ("Funding is \uFF13\uFF10 bps") yields no token at all and would otherwise
 * sail through validation entirely unchecked -- a total bypass, not a partial
 * one. Nothing legitimate in this product's English prose carries one, so it
 * fails closed rather than being transliterated: quietly rewriting a glyph the
 * writer chose would be guessing at intent inside the one component whose job
 * is to never guess.
 */
const NON_ASCII_DIGIT_RE = /(?![0-9])\p{Nd}/u;

export function validateNumericConsistency(
  text: string,
  allowed: readonly number[],
): ValidationResult {
  const exotic = NON_ASCII_DIGIT_RE.exec(text);
  if (exotic) return { ok: false, reason: `NUMERIC_MISMATCH:${exotic[0]}` };
  for (const token of extractNumericTokens(text)) {
    if (!matchesAllowed(token, allowed)) {
      return { ok: false, reason: `NUMERIC_MISMATCH:${token.raw}` };
    }
  }
  return { ok: true };
}

/**
 * Expands a raw list of fact-pack numbers into the set of values a writer
 * may legitimately render: absolute values plus 0/1/2 decimal roundings.
 * Universal literals: 24 (hours) and 7 (days) survive "24/7" style phrasing
 * that slipped past the literal strip, e.g. "per 24 hours".
 */
export function expandAllowedNumbers(nums: ReadonlyArray<number | null | undefined>): number[] {
  const set = new Set<number>([24, 7]);
  for (const n of nums) {
    if (n === null || n === undefined || !Number.isFinite(n)) continue;
    const abs = Math.abs(n);
    set.add(abs);
    set.add(Math.round(abs));
    set.add(Math.round(abs * 10) / 10);
    set.add(Math.round(abs * 100) / 100);
  }
  return [...set];
}

// ---------------------------------------------------------------------------
// VALIDATOR 1: AUTHORITY (§18)
// ---------------------------------------------------------------------------

export interface AuthorityContext {
  /** Every number the writer is entitled to state. */
  allowedNumbers: readonly number[];
  /** Tickers belonging to other markets. */
  bannedSymbols: readonly string[];
  /**
   * Durations the writer may cite, keyed by unit. These are exempted as
   * PHRASES and are deliberately NOT members of allowedNumbers -- putting a
   * duration value in that list would authorize the same numeral in bps, in
   * percent, in dollars and in leverage.
   */
  allowedDurations?: AllowedDurations;
}

const NO_DURATIONS: DurationMaskResult = { masked: "", authorized: [], unauthorized: [] };

/** The unit or symbol a rejected numeral was actually wearing, for diagnostics. */
function unitContextFor(masked: string, rawToken: string): string {
  const i = masked.indexOf(rawToken);
  if (i === -1) return "";
  return masked.slice(i, i + rawToken.length + 12).replace(/\s+/g, " ").trim();
}

/**
 * Development and test diagnostics for a numeral rejected AFTER duration
 * masking -- the case that is otherwise hardest to read, because the reason
 * code alone cannot say whether masking ran, what it removed, or what unit the
 * survivor was wearing. Never surfaced to users: debug level, and suppressed
 * outright in production.
 */
function logAuthorityRejection(
  original: string,
  mask: DurationMaskResult,
  reason: string,
  allowedNumbers: readonly number[],
): void {
  if (process.env.NODE_ENV === "production") return;
  const rawToken = reason.startsWith("NUMERIC_MISMATCH:")
    ? reason.slice("NUMERIC_MISMATCH:".length)
    : "";
  // WARN, not debug: nothing else in the stack reports an authority rejection,
  // and a rejection silently costs the trader a model-written read. At debug
  // level (pino defaults to info) this diagnostic would never be seen in
  // development, which is the only place it exists to be seen.
  logger.warn(
    {
      scope: "AI_AUTHORITY",
      event: "NUMERIC_REJECT_AFTER_DURATION_MASK",
      originalText: original,
      maskedDurationSpans: mask.authorized,
      unauthorizedDurationSpans: mask.unauthorized,
      rejectedToken: rawToken,
      unitContext: unitContextFor(mask.masked, rawToken),
      authorityMatch: reason,
      allowedNumberCount: allowedNumbers.length,
    },
    "numeric authority rejected a numeral after duration masking",
  );
}

/**
 * Truth validation. This is the validator that must never be relaxed to make
 * output flow more freely: a wrong number on a trading surface is a defect of
 * a different kind from a long one.
 *
 * Order is fixed and must not be rearranged: number words become digits, THEN
 * duration spans are recognized and neutralized, THEN every surviving numeral
 * is validated. Recognizing durations after extraction would turn a truthful
 * "5 minutes" into a market claim of 5; normalizing words after masking would
 * leave "five minutes" unrecognized as a duration.
 */
export function validateAuthority(text: string, ctx: AuthorityContext): ValidationResult {
  const iso = validateSymbolIsolation(text, ctx.bannedSymbols);
  if (!iso.ok) return iso;

  const normalized = normalizeNumberWords(text);
  const mask =
    ctx.allowedDurations === undefined
      ? { ...NO_DURATIONS, masked: normalized }
      : maskDurationPhrases(normalized, ctx.allowedDurations);

  const verdict = validateNumericConsistency(mask.masked, ctx.allowedNumbers);
  if (!verdict.ok) logAuthorityRejection(text, mask, verdict.reason, ctx.allowedNumbers);
  return verdict;
}

// ---------------------------------------------------------------------------
// The pipeline (§21)
// ---------------------------------------------------------------------------

function joinFields(values: Record<string, string | undefined>): string {
  return Object.values(values)
    .filter((v): v is string => typeof v === "string" && v !== "")
    .join("\n");
}

/**
 * Runs AUTHORITY, then GUIDANCE, then PRESENTATION repair, in that order.
 *
 * The ordering is the point. Truth and boundary are decided on what the model
 * actually wrote, before any repair could obscure it. Presentation runs last
 * and cannot reject: it either produces text that fits, or reports that no
 * clean presentation exists for that field.
 *
 * Repaired output is re-validated against AUTHORITY and GUIDANCE. Repair only
 * ever removes text, so it cannot invent a claim, but dropping a sentence can
 * change what the remaining text says -- and a validator that trusts its own
 * edits is not a validator.
 */
export function runIntelligencePipeline(
  fields: readonly ProseField[],
  authority: AuthorityContext,
): PipelineResult {
  const raw: Record<string, string | undefined> = {};
  for (const f of fields) raw[f.name] = f.text;

  // Required-field presence is a precondition, not a presentation problem:
  // an absent field has no text to repair.
  for (const f of fields) {
    if (f.required && (typeof f.text !== "string" || f.text.trim() === "")) {
      return {
        outcome: "PRESENTATION_UNREPAIRABLE",
        fields: raw,
        repairs: [],
        code: `EMPTY_FIELD:${f.name}`,
        overSoftBudget: false,
      };
    }
  }

  const combinedRaw = joinFields(raw);

  const auth = validateAuthority(combinedRaw, authority);
  if (!auth.ok) {
    return {
      outcome: "AUTHORITY_REJECT",
      fields: raw,
      repairs: [],
      code: auth.reason,
      overSoftBudget: false,
    };
  }

  const guidance = classifyGuidance(combinedRaw);
  if (guidance.level === GuidanceLevel.DIRECTIONAL_RECOMMENDATION) {
    return {
      outcome: "GUIDANCE_REJECT",
      fields: raw,
      repairs: [],
      code: guidance.match ? `${guidance.rule}:${guidance.match}` : (guidance.rule ?? "GUIDANCE"),
      ...(guidance.rule === undefined ? {} : { guidanceRule: guidance.rule }),
      overSoftBudget: false,
    };
  }

  const out: Record<string, string | undefined> = {};
  const repairs: PresentationRepair[] = [];
  let overSoftBudget = false;
  for (const f of fields) {
    const r = repairField(f);
    if (r.overSoft) overSoftBudget = true;
    repairs.push(...r.repairs);
    if (r.unrepairable !== undefined) {
      return {
        outcome: "PRESENTATION_UNREPAIRABLE",
        fields: raw,
        repairs,
        code: r.unrepairable,
        overSoftBudget,
      };
    }
    out[f.name] = r.text;
  }

  // Re-validate the repaired text. Nothing here should fire -- if it does,
  // the repair changed meaning and the safe answer is deterministic copy.
  if (repairs.length > 0) {
    const combinedOut = joinFields(out);
    const authAfter = validateAuthority(combinedOut, authority);
    if (!authAfter.ok) {
      return {
        outcome: "AUTHORITY_REJECT",
        fields: raw,
        repairs,
        code: `POST_REPAIR:${authAfter.reason}`,
        overSoftBudget,
      };
    }
    const guidanceAfter = classifyGuidance(combinedOut);
    if (guidanceAfter.level === GuidanceLevel.DIRECTIONAL_RECOMMENDATION) {
      return {
        outcome: "GUIDANCE_REJECT",
        fields: raw,
        repairs,
        code: `POST_REPAIR:${guidanceAfter.rule ?? "GUIDANCE"}`,
        ...(guidanceAfter.rule === undefined ? {} : { guidanceRule: guidanceAfter.rule }),
        overSoftBudget,
      };
    }
  }

  return { outcome: "ACCEPTED", fields: out, repairs, overSoftBudget };
}
