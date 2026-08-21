/**
 * Ask MIDNAT thread machine (Intelligence V3 closure §24-§34).
 *
 * A pure reducer over one conversation thread bound to one immutable
 * context identity. The context key is built from everything that changes
 * the meaning of an answer -- context type, symbol, account, position --
 * and a key change is a hard reset: a thread about NVDA can never show a
 * HOOD answer, an answer fetched for one wallet can never render under
 * another (§31, §34).
 *
 * Turns are historical records, not live state: each carries its own
 * asked/answered stamps and is never mutated after commit (§30). The
 * commit guard is the same identity law the order machine uses: the
 * transport requestId must be the pending one AND the payload must echo
 * that same id back.
 */

export type AskFailureKind = 'RATE_LIMITED' | 'ERROR';

export interface AskPending {
  requestId: string;
  question: string;
  startedAtMs: number;
  /** Sub-context stamp captured at ask time (see AskTurn.contextNote). */
  contextNote?: string;
}

export interface AskFailure {
  question: string;
  kind: AskFailureKind;
  message: string;
}

export interface AskTurn<A extends { requestId: string }> {
  /** The client requestId doubles as the immutable turn id. */
  id: string;
  question: string;
  answer: A;
  askedAtMs: number;
  answeredAtMs: number;
  /**
   * What the question was about WITHIN the context, captured at ask time --
   * e.g. an ORDER thread stamps each turn with the draft it described
   * ("Long 3x $250"). The thread survives draft edits (§33: answers join
   * the historical record); the stamp keeps every old answer honest about
   * which draft it graded.
   */
  contextNote?: string;
}

export interface AskThreadState<A extends { requestId: string }> {
  contextKey: string;
  turns: AskTurn<A>[];
  pending: AskPending | null;
  failure: AskFailure | null;
}

export type AskThreadEvent<A extends { requestId: string }> =
  | { type: 'CONTEXT_CHANGED'; contextKey: string }
  | {
      type: 'ASK_STARTED';
      requestId: string;
      question: string;
      atMs: number;
      contextNote?: string;
    }
  | { type: 'ANSWER'; requestId: string; answer: A; atMs: number }
  | {
      type: 'ASK_FAILED';
      requestId: string;
      kind: AskFailureKind | 'ABORT';
      message: string;
    };

/** Rendered turns kept per thread; old turns roll off the top. */
const MAX_TURNS = 8;

export function initialAskThreadState<A extends { requestId: string }>(
  contextKey: string,
): AskThreadState<A> {
  return { contextKey, turns: [], pending: null, failure: null };
}

export function askThreadReduce<A extends { requestId: string }>(
  state: AskThreadState<A>,
  event: AskThreadEvent<A>,
): AskThreadState<A> {
  switch (event.type) {
    case 'CONTEXT_CHANGED': {
      if (event.contextKey === state.contextKey) return state;
      // Identity break: nothing asked under the old context survives, and
      // any in-flight answer loses the pending slot it needs to commit.
      return initialAskThreadState<A>(event.contextKey);
    }

    case 'ASK_STARTED': {
      // One question at a time; the composer disables itself, this is the
      // structural guarantee behind it.
      if (state.pending !== null) return state;
      return {
        ...state,
        pending: {
          requestId: event.requestId,
          question: event.question,
          startedAtMs: event.atMs,
          ...(event.contextNote !== undefined
            ? { contextNote: event.contextNote }
            : {}),
        },
        failure: null,
      };
    }

    case 'ANSWER': {
      // Commit requires: a pending question, the transport id to be that
      // pending one, and the payload to echo the same id back (§31-§33).
      if (state.pending === null) return state;
      if (event.requestId !== state.pending.requestId) return state;
      if (event.answer.requestId !== event.requestId) {
        // A body that does not echo the id it was fetched under (cache,
        // proxy, replay) is not an answer to this question. Free the slot.
        return { ...state, pending: null };
      }
      const turn: AskTurn<A> = {
        id: event.requestId,
        question: state.pending.question,
        answer: event.answer,
        askedAtMs: state.pending.startedAtMs,
        answeredAtMs: event.atMs,
        ...(state.pending.contextNote !== undefined
          ? { contextNote: state.pending.contextNote }
          : {}),
      };
      return {
        ...state,
        turns: [...state.turns, turn].slice(-MAX_TURNS),
        pending: null,
        failure: null,
      };
    }

    case 'ASK_FAILED': {
      if (state.pending === null) return state;
      if (event.requestId !== state.pending.requestId) return state;
      if (event.kind === 'ABORT') {
        // The superseding context change already reset the thread, or the
        // surface unmounted; an abort is no news either way.
        return { ...state, pending: null };
      }
      return {
        ...state,
        pending: null,
        failure: {
          question: state.pending.question,
          kind: event.kind,
          message: event.message,
        },
      };
    }
  }
}

/**
 * Server-bound conversation history: the last turns flattened into
 * user/assistant messages, newest last, capped at the API's 6-message
 * limit. The summarizer decides what one assistant message reads as.
 */
export function askHistoryOf<A extends { requestId: string }>(
  turns: AskTurn<A>[],
  summarize: (answer: A) => string,
): { role: 'user' | 'assistant'; text: string }[] {
  const flat: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const t of turns) {
    flat.push({ role: 'user', text: t.question.slice(0, 280) });
    flat.push({ role: 'assistant', text: summarize(t.answer).slice(0, 600) });
  }
  return flat.slice(-6);
}
