/**
 * The desk's suggestion chips.
 *
 * These labels are the product's own words: the inspector renders them, and
 * the user clicks one and it is posted verbatim as a question. That makes
 * them a contract across two artifacts, which is why they live here rather
 * than inside the interface.
 *
 * Every chip carries a stable `id`. The desk pins chips by that id, and
 * decides whether a question is one of its own by rendering this list with
 * the same hints the interface had and comparing labels. That is why the two
 * interpolated labels are safe: the pin is the exact string the interface
 * showed, never a pattern that free text could also satisfy.
 */

export type AskMode = "MARKET" | "ORDER" | "POSITION" | "PORTFOLIO" | "REFERENCE" | "VERIFY";

export type AskChipId =
  | "source-active"
  | "changed-recently"
  | "leverage-capped"
  | "reopen-scenario"
  | "order-matters"
  | "compare-leverage"
  | "order-refresh"
  | "explain-position"
  | "liquidation-distance"
  | "position-scenario"
  | "portfolio-exposure"
  | "quality-why"
  | "quality-improve"
  | "verify-proof"
  | "verify-origin";

export interface AskSuggestion {
  id: AskChipId;
  label: string;
  /** ASK posts the label as the question; REFRESH triggers order re-analysis. */
  kind: "ASK" | "REFRESH";
}

/** Live values the inspector can interpolate into a chip label. */
export interface AskSuggestionHints {
  sourceLabel?: string;
  quality?: string;
}

/**
 * Context-specific suggested questions, verbatim from the directive (§27).
 * Shown only while a thread is empty; never generic AI suggestion spam.
 */
export function suggestionsFor(mode: AskMode, hints?: AskSuggestionHints): AskSuggestion[] {
  switch (mode) {
    case "MARKET":
      return [
        {
          id: "source-active",
          label: hints?.sourceLabel
            ? `Why is ${hints.sourceLabel} active?`
            : "Why is this source active?",
          kind: "ASK",
        },
        { id: "changed-recently", label: "What changed recently?", kind: "ASK" },
        { id: "leverage-capped", label: "Why is leverage capped?", kind: "ASK" },
        { id: "reopen-scenario", label: "Run a -5% reopen scenario", kind: "ASK" },
      ];
    case "ORDER":
      return [
        { id: "order-matters", label: "What matters most here?", kind: "ASK" },
        { id: "compare-leverage", label: "Compare 3x vs 5x", kind: "ASK" },
        { id: "order-refresh", label: "Refresh at current market", kind: "REFRESH" },
      ];
    case "POSITION":
      return [
        { id: "explain-position", label: "Explain this position", kind: "ASK" },
        { id: "liquidation-distance", label: "How far from liquidation?", kind: "ASK" },
        { id: "position-scenario", label: "Run -5% scenario", kind: "ASK" },
      ];
    case "PORTFOLIO":
      return [
        { id: "portfolio-exposure", label: "Explain my current exposure", kind: "ASK" },
        { id: "changed-recently", label: "What changed recently?", kind: "ASK" },
      ];
    case "REFERENCE":
      return [
        { id: "source-active", label: "Why is this source active?", kind: "ASK" },
        {
          id: "quality-why",
          label: hints?.quality ? `Why is quality ${hints.quality}?` : "Why is quality HIGH?",
          kind: "ASK",
        },
        {
          id: "quality-improve",
          label: hints?.quality === "LOW" ? "What would make it HIGH?" : "What would make it LOW?",
          kind: "ASK",
        },
      ];
    case "VERIFY":
      return [
        { id: "verify-proof", label: "What exactly does X Layer prove?", kind: "ASK" },
        { id: "verify-origin", label: "Where did this reference originate?", kind: "ASK" },
      ];
  }
}
