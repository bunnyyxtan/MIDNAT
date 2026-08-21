/**
 * Context chips must stay quiet and honest: they may only name a stage the
 * answer payload actually contains, they must use product language, and they
 * must not appear at all on shallow answers. These tests pin all three, plus
 * the two laws that removing a number and moving a calculation depend on.
 */
import { describe, expect, it } from 'vitest';
import type { AskAnswer, MarketStateReport } from '@midnat/api-client-react';
import { contextChipsFor } from './context-chips';

const BASE: AskAnswer = {
  requestId: 'req-1',
  contextType: 'MARKET',
  symbol: 'NVDA',
  intent: 'FACT',
  source: 'DETERMINISTIC',
  headline: 'headline',
  summary: 'summary',
  notes: [],
  facts: [],
  actions: [],
  provenance: {
    inputsHash: 'in',
    contextHash: 'ctx',
    generatedAt: 0,
    dataThrough: 0,
    askVersion: 'v1',
  },
};

const answer = (patch: Partial<AskAnswer>): AskAnswer => ({ ...BASE, ...patch });

// Only presence is read, so empty shells typed as the real block are enough.
const SNAPSHOT = {} as NonNullable<AskAnswer['snapshot']>;
const SCENARIO = {} as NonNullable<AskAnswer['scenario']>;
const CHANGES = {} as NonNullable<AskAnswer['changes']>;
const COMPARISON = {} as NonNullable<AskAnswer['comparison']>;

/**
 * Fully typed on purpose: if `notionalUsd` ever stops being a required part of
 * the draft payload, this fixture stops compiling and the Order Draft panel is
 * pushed back toward doing the multiplication itself (§33).
 */
const DRAFT: NonNullable<AskAnswer['orderIntent']> = {
  symbol: 'NVDA',
  side: 'LONG',
  leverage: 5,
  collateralUsd: 150,
  notionalUsd: 750,
  orderType: 'MARKET',
};

describe('contextChipsFor', () => {
  it('says nothing about a shallow factual answer', () => {
    expect(contextChipsFor(BASE)).toEqual([]);
  });

  it('stays silent when only a snapshot is attached', () => {
    // Nearly every answer carries a snapshot. If that alone earned a chip,
    // the chips would render everywhere and mean nothing.
    expect(contextChipsFor(answer({ snapshot: SNAPSHOT }))).toEqual([]);
  });

  it('names the reference and the engine for a scenario answer', () => {
    expect(contextChipsFor(answer({ snapshot: SNAPSHOT, scenario: SCENARIO }))).toEqual([
      'Reference State',
      'Scenario Engine',
    ]);
  });

  it('names state history when the answer carries changes', () => {
    expect(contextChipsFor(answer({ changes: CHANGES }))).toEqual(['State History']);
  });

  it('reports one policy layer whether it surfaced as a comparison or a draft', () => {
    const both = contextChipsFor(answer({ comparison: COMPARISON, orderIntent: DRAFT }));
    expect(both.filter((c) => c === 'Risk Policy')).toHaveLength(1);
  });

  it('claims proof only when the answer really offers it', () => {
    const withProof = contextChipsFor(
      answer({ scenario: SCENARIO, actions: ['OPEN_VERIFY'] }),
    );
    expect(withProof).toContain('X Layer Proof');

    const withoutProof = contextChipsFor(answer({ scenario: SCENARIO, actions: [] }));
    expect(withoutProof).not.toContain('X Layer Proof');
  });

  it('does not smuggle chips onto a shallow answer via its actions', () => {
    expect(contextChipsFor(answer({ actions: ['OPEN_VERIFY'] }))).toEqual([]);
  });

  it('reads in pipeline order: source, then work done, then proof', () => {
    const full = contextChipsFor(
      answer({
        snapshot: SNAPSHOT,
        changes: CHANGES,
        scenario: SCENARIO,
        comparison: COMPARISON,
        actions: ['OPEN_VERIFY'],
      }),
    );
    expect(full).toEqual([
      'Reference State',
      'State History',
      'Scenario Engine',
      'Risk Policy',
      'X Layer Proof',
    ]);
  });

  it('never leaks implementation names into a trading surface', () => {
    const full = contextChipsFor(
      answer({ snapshot: SNAPSHOT, scenario: SCENARIO, comparison: COMPARISON }),
    );
    for (const chip of full) {
      expect(chip).not.toMatch(/[(){}_]|\bfn\b|\btool\b/i);
      expect(chip).toMatch(/^[A-Z][A-Za-z ]+$/);
    }
  });
});

describe('numbers the product refuses to publish', () => {
  it('exposes no engine confidence score (§29)', () => {
    // A compile-time tripwire. If confidencePct is ever put back on the market
    // state report, the @ts-expect-error below becomes an error itself and the
    // build fails. Do not replace it with another confidence UI.
    const report = {} as MarketStateReport;
    // @ts-expect-error -- MarketStateReport must not carry a confidence score.
    expect(report.confidencePct).toBeUndefined();
  });

  it('receives notional from the engine rather than deriving it (§33)', () => {
    expect(DRAFT.notionalUsd).toBe(DRAFT.collateralUsd * DRAFT.leverage);
  });
});
