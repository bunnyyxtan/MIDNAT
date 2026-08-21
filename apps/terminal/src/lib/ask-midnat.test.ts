/**
 * Ask MIDNAT thread machine (V3 closure §24-§34): context identity, the
 * single-pending law, the requestId echo commit guard, and the immutable
 * turn record. Late answers can never render under a different context --
 * these tests are that guarantee.
 */
import { describe, expect, it } from 'vitest';
import {
  askHistoryOf,
  askThreadReduce,
  initialAskThreadState,
  type AskThreadEvent,
  type AskThreadState,
  type AskTurn,
} from './ask-midnat';

interface FakeAnswer {
  requestId: string;
  headline: string;
}

type S = AskThreadState<FakeAnswer>;
type E = AskThreadEvent<FakeAnswer>;

const CTX_NVDA = 'MARKET|NVDA|-|-';
const CTX_HOOD = 'MARKET|HOOD|-|-';

function reduce(state: S, ...events: E[]): S {
  return events.reduce(askThreadReduce, state);
}

describe('context identity', () => {
  it('same key is a no-op with reference equality', () => {
    const s0 = initialAskThreadState<FakeAnswer>(CTX_NVDA);
    expect(reduce(s0, { type: 'CONTEXT_CHANGED', contextKey: CTX_NVDA })).toBe(s0);
  });

  it('key change is a hard reset: turns, pending, failure all clear', () => {
    const s0 = reduce(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      { type: 'ASK_STARTED', requestId: 'q1', question: 'Why blocked?', atMs: 1000 },
      {
        type: 'ANSWER',
        requestId: 'q1',
        answer: { requestId: 'q1', headline: 'H' },
        atMs: 2000,
      },
      { type: 'ASK_STARTED', requestId: 'q2', question: 'And now?', atMs: 3000 },
    );
    expect(s0.turns).toHaveLength(1);
    expect(s0.pending?.requestId).toBe('q2');

    const s1 = reduce(s0, { type: 'CONTEXT_CHANGED', contextKey: CTX_HOOD });
    expect(s1.contextKey).toBe(CTX_HOOD);
    expect(s1.turns).toEqual([]);
    expect(s1.pending).toBeNull();
    expect(s1.failure).toBeNull();
  });

  it('a late answer for the old context cannot commit after the reset', () => {
    const s0 = reduce(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      { type: 'ASK_STARTED', requestId: 'q1', question: 'Why?', atMs: 1000 },
      { type: 'CONTEXT_CHANGED', contextKey: CTX_HOOD },
    );
    const s1 = reduce(s0, {
      type: 'ANSWER',
      requestId: 'q1',
      answer: { requestId: 'q1', headline: 'NVDA words' },
      atMs: 5000,
    });
    expect(s1).toBe(s0);
    expect(s1.turns).toEqual([]);
  });
});

describe('single pending law', () => {
  it('refuses a second question while one is in flight', () => {
    const s0 = reduce(initialAskThreadState<FakeAnswer>(CTX_NVDA), {
      type: 'ASK_STARTED',
      requestId: 'q1',
      question: 'First?',
      atMs: 1000,
    });
    const s1 = reduce(s0, {
      type: 'ASK_STARTED',
      requestId: 'q2',
      question: 'Second?',
      atMs: 1100,
    });
    expect(s1).toBe(s0);
    expect(s1.pending?.requestId).toBe('q1');
  });
});

describe('commit guard', () => {
  it('commits an immutable turn with both stamps and the context note', () => {
    const s = reduce(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      {
        type: 'ASK_STARTED',
        requestId: 'q1',
        question: 'Liq distance?',
        atMs: 1000,
        contextNote: 'Long 3x $250',
      },
      {
        type: 'ANSWER',
        requestId: 'q1',
        answer: { requestId: 'q1', headline: 'H' },
        atMs: 2400,
      },
    );
    expect(s.turns).toHaveLength(1);
    const t = s.turns[0]!;
    expect(t.id).toBe('q1');
    expect(t.askedAtMs).toBe(1000);
    expect(t.answeredAtMs).toBe(2400);
    expect(t.contextNote).toBe('Long 3x $250');
    expect(s.pending).toBeNull();
  });

  it('ignores answers whose transport id is not the pending one', () => {
    const s0 = reduce(initialAskThreadState<FakeAnswer>(CTX_NVDA), {
      type: 'ASK_STARTED',
      requestId: 'q2',
      question: 'Now?',
      atMs: 1000,
    });
    const s1 = reduce(s0, {
      type: 'ANSWER',
      requestId: 'q1',
      answer: { requestId: 'q1', headline: 'old' },
      atMs: 2000,
    });
    expect(s1).toBe(s0);
  });

  it('drops a payload that does not echo the id it was fetched under', () => {
    const s = reduce(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      { type: 'ASK_STARTED', requestId: 'q1', question: 'Why?', atMs: 1000 },
      {
        type: 'ANSWER',
        requestId: 'q1',
        answer: { requestId: 'q9', headline: 'replayed' },
        atMs: 2000,
      },
    );
    expect(s.turns).toEqual([]);
    expect(s.pending).toBeNull(); // slot freed, composer usable again
  });
});

describe('failure handling', () => {
  it('keeps the failed question for Try again, clears it on recovery', () => {
    const s0 = reduce(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      { type: 'ASK_STARTED', requestId: 'q1', question: 'Why?', atMs: 1000 },
      { type: 'ASK_FAILED', requestId: 'q1', kind: 'RATE_LIMITED', message: 'busy' },
    );
    expect(s0.failure?.question).toBe('Why?');
    expect(s0.failure?.kind).toBe('RATE_LIMITED');
    expect(s0.pending).toBeNull();

    const s1 = reduce(
      s0,
      { type: 'ASK_STARTED', requestId: 'q2', question: 'Why?', atMs: 3000 },
      {
        type: 'ANSWER',
        requestId: 'q2',
        answer: { requestId: 'q2', headline: 'H' },
        atMs: 4000,
      },
    );
    expect(s1.failure).toBeNull();
    expect(s1.turns).toHaveLength(1);
  });

  it('ABORT is no news: pending clears without a failure banner', () => {
    const s = reduce(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      { type: 'ASK_STARTED', requestId: 'q1', question: 'Why?', atMs: 1000 },
      { type: 'ASK_FAILED', requestId: 'q1', kind: 'ABORT', message: '' },
    );
    expect(s.pending).toBeNull();
    expect(s.failure).toBeNull();
  });

  it('ignores failures of requests that are no longer pending', () => {
    const s0 = reduce(initialAskThreadState<FakeAnswer>(CTX_NVDA), {
      type: 'ASK_STARTED',
      requestId: 'q2',
      question: 'Now?',
      atMs: 1000,
    });
    const s1 = reduce(s0, {
      type: 'ASK_FAILED',
      requestId: 'q1',
      kind: 'ERROR',
      message: 'late',
    });
    expect(s1).toBe(s0);
  });
});

describe('turn cap and history', () => {
  function askedAnswered(s: S, n: number): S {
    let cur = s;
    for (let i = 0; i < n; i++) {
      cur = reduce(
        cur,
        { type: 'ASK_STARTED', requestId: `q${i}`, question: `Q${i}`, atMs: i * 10 },
        {
          type: 'ANSWER',
          requestId: `q${i}`,
          answer: { requestId: `q${i}`, headline: `A${i}` },
          atMs: i * 10 + 5,
        },
      );
    }
    return cur;
  }

  it('keeps only the last 8 turns', () => {
    const s = askedAnswered(initialAskThreadState<FakeAnswer>(CTX_NVDA), 11);
    expect(s.turns).toHaveLength(8);
    expect(s.turns[0]!.question).toBe('Q3');
    expect(s.turns[7]!.question).toBe('Q10');
  });

  it('askHistoryOf flattens newest-last and honors the 6-message cap', () => {
    const turns: AskTurn<FakeAnswer>[] = askedAnswered(
      initialAskThreadState<FakeAnswer>(CTX_NVDA),
      5,
    ).turns;
    const history = askHistoryOf(turns, (a) => a.headline);
    expect(history).toHaveLength(6);
    expect(history[0]).toEqual({ role: 'user', text: 'Q2' });
    expect(history[5]).toEqual({ role: 'assistant', text: 'A4' });
  });

  it('askHistoryOf truncates oversized questions and summaries', () => {
    const turns: AskTurn<FakeAnswer>[] = [
      {
        id: 'q1',
        question: 'x'.repeat(400),
        answer: { requestId: 'q1', headline: 'y'.repeat(700) },
        askedAtMs: 0,
        answeredAtMs: 1,
      },
    ];
    const history = askHistoryOf(turns, (a) => a.headline);
    expect(history[0]!.text).toHaveLength(280);
    expect(history[1]!.text).toHaveLength(600);
  });
});
