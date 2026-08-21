/**
 * The draft dedupe exists to stop the same three numbers rendering twice. The
 * danger in a filter like this is that it hides too much: the risk facts sitting
 * beside the duplicated ones are exactly what a trader needs before applying a
 * draft, and they must survive. These tests pin both halves.
 */
import { describe, expect, it } from 'vitest';
import type { AskAnswer } from '@midnat/api-client-react';
import { DRAFT_PANEL_FACT_LABELS, visibleFactsFor } from './draft-facts';

const DRAFT: NonNullable<AskAnswer['orderIntent']> = {
  symbol: 'NVDA',
  side: 'LONG',
  leverage: 5,
  collateralUsd: 150,
  notionalUsd: 750,
  orderType: 'MARKET',
};

/** The fact pack a live ORDER_DRAFT answer actually returns, in server order. */
const DRAFT_FACTS: AskAnswer['facts'] = [
  { label: 'New exposure', value: 'allowed' },
  { label: 'Effective cap', value: '5x' },
  { label: 'Liquidation engine', value: 'normal' },
  { label: 'Draft', value: '5x long NVDA' },
  { label: 'Collateral', value: '$150.00' },
  { label: 'Notional', value: '$750.00' },
  { label: 'Entry basis', value: '$225.19' },
  { label: 'Liquidation price', value: '$184.66' },
  { label: 'Liquidation distance', value: '18%' },
];

const BASE: AskAnswer = {
  requestId: 'req-1',
  contextType: 'ORDER',
  symbol: 'NVDA',
  intent: 'ORDER_DRAFT',
  source: 'DETERMINISTIC',
  headline: 'Draft ready: 5x long NVDA',
  summary: 'summary',
  notes: [],
  facts: DRAFT_FACTS,
  actions: ['APPLY_TO_TICKET'],
  provenance: {
    inputsHash: 'in',
    contextHash: 'ctx',
    generatedAt: 0,
    dataThrough: 0,
    askVersion: 'v1',
  },
};

const labels = (answer: AskAnswer) => visibleFactsFor(answer).map((f) => f.label);

describe('visibleFactsFor', () => {
  it('leaves every fact alone when there is no draft panel to duplicate', () => {
    const noDraft: AskAnswer = { ...BASE, facts: DRAFT_FACTS };
    expect(visibleFactsFor(noDraft)).toBe(noDraft.facts);
  });

  it('hides only the three rows the panel itself renders', () => {
    const withDraft: AskAnswer = { ...BASE, orderIntent: DRAFT };
    expect(labels(withDraft)).toEqual([
      'New exposure',
      'Effective cap',
      'Liquidation engine',
      'Entry basis',
      'Liquidation price',
      'Liquidation distance',
    ]);
  });

  it('never hides a risk fact', () => {
    // The panel shows no liquidation, cap or exposure figures, so these are the
    // only place a trader can read them. Filtering one would be a safety bug,
    // not a cosmetic one.
    const withDraft: AskAnswer = { ...BASE, orderIntent: DRAFT };
    for (const label of [
      'New exposure',
      'Effective cap',
      'Liquidation engine',
      'Entry basis',
      'Liquidation price',
      'Liquidation distance',
    ]) {
      expect(labels(withDraft)).toContain(label);
    }
  });

  it('degrades to a duplicate rather than a blank when a label drifts', () => {
    // If the server renames "Collateral", the row comes back. That is the
    // intended failure mode: visibly redundant, never silently missing.
    const renamed: AskAnswer = {
      ...BASE,
      orderIntent: DRAFT,
      facts: [{ label: 'Collateral posted', value: '$150.00' }],
    };
    expect(labels(renamed)).toEqual(['Collateral posted']);
  });

  it('keeps the hidden set to the panel rows and nothing else', () => {
    // Widening this set is how a risk fact would go missing. Pin it.
    expect([...DRAFT_PANEL_FACT_LABELS].sort()).toEqual([
      'Collateral',
      'Draft',
      'Notional',
    ]);
  });

  it('drops nothing when the answer carries no facts at all', () => {
    const empty: AskAnswer = { ...BASE, orderIntent: DRAFT, facts: [] };
    expect(visibleFactsFor(empty)).toEqual([]);
  });
});
