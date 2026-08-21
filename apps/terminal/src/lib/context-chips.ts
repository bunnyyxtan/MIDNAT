/**
 * Which parts of MIDNAT produced an answer (Beautiful UI Tool Chips, adapted
 * -- §24-§25). Pure derivation, so the rule is testable on its own; the chips
 * themselves render in components/intelligence/context-chips.tsx.
 *
 * Two rules make this MIDNAT's rather than a copy:
 *
 * 1. PRODUCT LANGUAGE, NEVER IMPLEMENTATION (§24). A trader sees
 *    "Scenario Engine", never `run_price_scenario()`. Function names are
 *    developer trivia and leak internals into a trading surface.
 * 2. QUIET (§25). Chips are derived only from blocks the answer genuinely
 *    carries, and only for answers that already have structured depth. A
 *    one-line factual answer gets none -- a row of chips under every reply is
 *    noise, and noise is the opposite of trust.
 */
import type { AskAnswer } from '@midnat/api-client-react';

/** Blocks that make an answer "deep" enough to be worth attributing. */
function hasStructuredDepth(answer: AskAnswer): boolean {
  return Boolean(answer.scenario || answer.changes || answer.comparison || answer.orderIntent);
}

/**
 * Chips in pipeline order: where the number came from, then what was done with
 * it, then what can prove it. Never asserts a stage the payload does not
 * actually contain, and returns nothing for shallow answers.
 */
export function contextChipsFor(answer: AskAnswer): string[] {
  if (!hasStructuredDepth(answer)) return [];

  const chips: string[] = [];
  if (answer.snapshot) chips.push('Reference State');
  if (answer.changes) chips.push('State History');
  if (answer.scenario) chips.push('Scenario Engine');
  // One policy layer, whether it surfaced as a comparison or as a draft.
  if (answer.comparison || answer.orderIntent) chips.push('Risk Policy');
  if (answer.actions.includes('OPEN_VERIFY')) chips.push('X Layer Proof');
  return chips;
}
