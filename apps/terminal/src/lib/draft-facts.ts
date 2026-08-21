/**
 * Which fact rows the answer body should hide when an Order Draft panel is
 * rendering the same numbers a few hundred pixels below.
 *
 * Pure derivation, so the rule is testable without a DOM; the panel itself
 * renders in components/intelligence/order-draft.tsx and the fact list in
 * components/intelligence/ask-answer.tsx.
 *
 * WHY THIS IS A RENDER FILTER AND NOT A SERVER CHANGE
 *
 * The obvious fix is to stop the server emitting these facts for an
 * ORDER_DRAFT answer. That would be wrong. The fact pack is what authorises
 * the model's prose through the numeric validator, so dropping Collateral and
 * Notional from it would make the answer's own summary sentence -- "The draft
 * puts $150.00 behind a 5x long..." -- uncitable, and the answer would fail
 * validation and degrade to fallback copy.
 *
 * So the numbers stay in the pack and are removed at render time only.
 *
 * The coupling to server-authored label strings is deliberate and its failure
 * mode is graceful: if a label is ever renamed, the duplicate row comes back.
 * Nothing is hidden that should be visible, nothing crashes. Facts the panel
 * does NOT carry -- entry basis, liquidation price, liquidation distance, caps,
 * exposure -- are never filtered, because those are the risk numbers and they
 * must always render.
 *
 * If fact labels ever become dynamic or localised, replace this label contract
 * with a server-provided fact category rather than widening the set.
 */
import type { AskAnswer } from '@midnat/api-client-react';

type Fact = AskAnswer['facts'][number];

/**
 * How many fact rows render before the list collapses (§52).
 *
 * The server orders facts by relevance to the question and drops nothing:
 * cutting the pack server-side would strip the numeric authority that the
 * answer's own prose is validated against. So everything ships, and the
 * client decides how much of it is loud.
 */
export const VISIBLE_FACT_LIMIT = 5;

/** Fact labels the Order Draft panel already renders as its own rows. */
export const DRAFT_PANEL_FACT_LABELS: ReadonlySet<string> = new Set([
  'Draft',
  'Collateral',
  'Notional',
]);

/**
 * The facts worth printing above the draft panel. Without a draft, every fact
 * renders -- the dedupe only applies when the panel is actually there to
 * duplicate.
 */
export function visibleFactsFor(answer: AskAnswer): Fact[] {
  if (!answer.orderIntent) return answer.facts;
  return answer.facts.filter((f) => !DRAFT_PANEL_FACT_LABELS.has(f.label));
}
