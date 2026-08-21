/**
 * The follow-up ladder is what the trader sees when they do not know what to
 * ask next, so its rules are pinned here rather than trusted to the renderer.
 */
import { describe, expect, it } from 'vitest';
import type { AskAnswer } from '@midnat/api-client-react';
import { followUpsFor } from './ask-followups';

type Intent = AskAnswer['intent'];

function answer(over: Partial<AskAnswer> = {}): AskAnswer {
  return {
    requestId: 'req-1',
    contextType: 'MARKET',
    symbol: 'nvda',
    intent: 'EXPLAIN' as Intent,
    source: 'MODEL',
    headline: 'h',
    summary: 's',
    notes: [],
    facts: [],
    actions: [],
    provenance: {
      inputsHash: 'a',
      contextHash: 'b',
      generatedAt: 1,
      dataThrough: 1,
      askVersion: 'v',
    },
    ...over,
  } as AskAnswer;
}

const snapshot = (over: Record<string, unknown> = {}) =>
  ({
    markAtAnalysis: 100,
    regime: 'LIVE',
    referenceState: 'CURRENT',
    referenceQuality: 'HIGH',
    sentinel: 'NORMAL',
    effectiveMaxLeverage: 20,
    canOpen: true,
    ...over,
  }) as unknown as AskAnswer['snapshot'];

describe('followUpsFor', () => {
  it('offers at most three chips', () => {
    const out = followUpsFor(answer({ snapshot: snapshot() }), 'what is going on');
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThanOrEqual(3);
  });

  it('never offers the question that was just asked', () => {
    const asked = 'What is funding costing per hour on nvda?';
    const out = followUpsFor(answer({ snapshot: snapshot() }), asked);
    expect(out.map((f) => f.question)).not.toContain(asked);
  });

  it('ignores case and punctuation when suppressing the asked question', () => {
    const out = followUpsFor(answer({ snapshot: snapshot() }), 'what is funding costing per hour on NVDA');
    expect(out.map((f) => f.question.toLowerCase())).not.toContain(
      'what is funding costing per hour on nvda?',
    );
  });

  it('raises the blocked market first when new exposure is blocked', () => {
    const out = followUpsFor(
      answer({ snapshot: snapshot({ canOpen: false }) }),
      'what is going on',
    );
    expect(out[0]?.question).toBe('Why is new exposure blocked right now?');
  });

  it('raises reference risk when the reference is not current', () => {
    const out = followUpsFor(
      answer({ snapshot: snapshot({ referenceState: 'STALE' }) }),
      'what is going on',
    );
    expect(out.map((f) => f.question)).toContain('What happens if the reference goes stale?');
  });

  it('does not raise reference risk on a current reference', () => {
    const out = followUpsFor(answer({ snapshot: snapshot() }), 'what is going on');
    expect(out.map((f) => f.question)).not.toContain('What happens if the reference goes stale?');
  });

  it('offers scenario follow-ups after a scenario answer', () => {
    const out = followUpsFor(
      answer({
        intent: 'SCENARIO' as Intent,
        scenario: {
          basisPrice: 100,
          priceOnly: false,
          rows: [{ movePct: -10, scenarioPrice: 90, pnlUsd: -10, marginRemainingPct: 5, liqDistancePct: null, liquidated: true }],
        } as unknown as AskAnswer['scenario'],
      }),
      'what if it drops 10%',
    );
    expect(out.map((f) => f.question)).toContain('Compare 2x, 3x and 5x on nvda');
  });

  it('asks what liquidates a position after a position answer', () => {
    const out = followUpsFor(answer({ intent: 'POSITION' as Intent }), 'how is my position');
    expect(out[0]?.question).toBe('What move would liquidate this position?');
  });

  it('asks book-level questions after a portfolio answer', () => {
    const out = followUpsFor(
      answer({ intent: 'PORTFOLIO' as Intent, symbol: undefined }),
      'how is my book',
    );
    expect(out[0]?.question).toBe('Which position is closest to liquidation?');
  });

  it('never emits a symbol-shaped question without a symbol', () => {
    const out = followUpsFor(answer({ symbol: undefined, snapshot: snapshot() }), 'what is going on');
    for (const f of out) expect(f.question).not.toContain('undefined');
  });

  it('emits unique questions', () => {
    const out = followUpsFor(answer({ snapshot: snapshot({ canOpen: false, referenceState: 'STALE' }) }), 'x');
    expect(new Set(out.map((f) => f.question)).size).toBe(out.length);
  });
});
