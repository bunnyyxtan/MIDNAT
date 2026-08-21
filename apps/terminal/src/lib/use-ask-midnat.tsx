/**
 * Ask MIDNAT provider (V3 closure §24-§34). App-level so threads survive
 * Inspector close/reopen and page moves; per-context thread map with LRU
 * eviction. The pure truth rules (single pending, requestId echo, turn
 * immutability) live in ask-midnat.ts -- this file owns the impure half:
 * the POST, the AbortControllers, and account-switch invalidation.
 *
 * Race law recap: a thread is keyed by its immutable context; a late
 * answer commits into the thread it was asked under (an honest historical
 * record), and can never render under another symbol, account, or
 * position. Account switches evict address-bound threads outright (§34).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createAskAnswer,
  type AskAnswer,
  type AskRequest,
} from '@midnat/api-client-react';
import {
  contextKeyOf,
  isAddressBoundKey,
  type AskContext,
} from '@/lib/ask-context';
import {
  askHistoryOf,
  askThreadReduce,
  initialAskThreadState,
  type AskThreadEvent,
  type AskThreadState,
} from '@/lib/ask-midnat';
import { useSession } from '@/lib/session';
import { usageRefusalCopy } from '@/lib/usage-copy';

/** Threads kept warm at once; least-recently-asked rolls off. */
const MAX_THREADS = 6;

type ThreadMap = ReadonlyMap<string, AskThreadState<AskAnswer>>;

interface AskMidnatApi {
  threads: ThreadMap;
  askFrom: (ctx: AskContext, question: string) => void;
}

const AskMidnatContext = createContext<AskMidnatApi | null>(null);

/** One assistant message for the server-bound history (§29). */
function summarizeAnswer(a: AskAnswer): string {
  return [a.headline, a.summary].filter(Boolean).join(' ');
}

export function AskMidnatProvider({ children }: { children: ReactNode }) {
  const { address } = useSession();
  const [threads, setThreads] = useState<ReadonlyMap<string, AskThreadState<AskAnswer>>>(
    () => new Map(),
  );
  const abortsRef = useRef(new Map<string, AbortController>());

  const dispatchTo = useCallback(
    (key: string, event: AskThreadEvent<AskAnswer>) => {
      setThreads((prev) => {
        const existing = prev.get(key);
        // Never materialize a thread just to record a stale failure/answer.
        if (existing === undefined && event.type !== 'ASK_STARTED') return prev;
        const current = existing ?? initialAskThreadState<AskAnswer>(key);
        const next = askThreadReduce(current, event);
        if (next === current && existing !== undefined) return prev;
        const map = new Map(prev);
        // Recency bump: re-insertion keeps Map order = LRU order.
        map.delete(key);
        map.set(key, next);
        if (map.size > MAX_THREADS) {
          for (const oldKey of map.keys()) {
            if (map.size <= MAX_THREADS) break;
            if (oldKey === key) continue;
            abortsRef.current.get(oldKey)?.abort();
            abortsRef.current.delete(oldKey);
            map.delete(oldKey);
          }
        }
        return map;
      });
    },
    [],
  );

  const threadsRef = useRef<ThreadMap>(threads);
  threadsRef.current = threads;

  const askFrom = useCallback(
    (ctx: AskContext, rawQuestion: string) => {
      const question = rawQuestion.trim().slice(0, 280);
      if (question.length === 0) return;
      const key = contextKeyOf(ctx);
      const thread = threadsRef.current.get(key);
      // Single-pending law -- the reducer enforces it too, but bailing here
      // avoids firing a doomed network request.
      if (thread?.pending) return;

      const requestId = crypto.randomUUID();
      dispatchTo(key, {
        type: 'ASK_STARTED',
        requestId,
        question,
        atMs: Date.now(),
        ...(ctx.contextNote !== undefined ? { contextNote: ctx.contextNote } : {}),
      });

      abortsRef.current.get(key)?.abort();
      const ac = new AbortController();
      abortsRef.current.set(key, ac);

      const body: AskRequest = {
        requestId,
        contextType: ctx.type,
        question,
        ...(ctx.symbol !== undefined ? { symbol: ctx.symbol } : {}),
        ...(ctx.orderDraft !== undefined ? { orderDraft: ctx.orderDraft } : {}),
        ...(ctx.positionId !== undefined ? { positionId: ctx.positionId } : {}),
        ...(ctx.address !== undefined ? { address: ctx.address } : {}),
        ...(thread && thread.turns.length > 0
          ? { history: askHistoryOf(thread.turns, summarizeAnswer) }
          : {}),
      };

      createAskAnswer(body, { signal: ac.signal })
        .then((answer) => {
          dispatchTo(key, { type: 'ANSWER', requestId, answer, atMs: Date.now() });
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) {
            dispatchTo(key, {
              type: 'ASK_FAILED',
              requestId,
              kind: 'ABORT',
              message: '',
            });
          } else if ((err as { status?: number }).status === 429) {
            // A refusal is a condition of the service, never a verdict on the
            // person: the copy says what is happening and what still works.
            const data = (err as { data?: { reason?: string; error?: string } }).data;
            dispatchTo(key, {
              type: 'ASK_FAILED',
              requestId,
              kind: 'RATE_LIMITED',
              message: usageRefusalCopy(
                data?.reason,
                data?.error ?? 'MIDNAT is at capacity right now.',
              ),
            });
          } else {
            dispatchTo(key, {
              type: 'ASK_FAILED',
              requestId,
              kind: 'ERROR',
              message: 'MIDNAT could not answer that.',
            });
          }
        })
        .finally(() => {
          if (abortsRef.current.get(key) === ac) abortsRef.current.delete(key);
        });
    },
    [dispatchTo],
  );

  // Account switch invalidates POSITION/PORTFOLIO threads only (§34): the
  // keys embed the wallet, so a new wallet can never collide with them --
  // eviction is about aborting in-flight work and not holding another
  // account's answers in memory.
  const prevAddressRef = useRef(address);
  useEffect(() => {
    if (prevAddressRef.current === address) return;
    prevAddressRef.current = address;
    setThreads((prev) => {
      let changed = false;
      const map = new Map(prev);
      for (const key of prev.keys()) {
        if (!isAddressBoundKey(key)) continue;
        abortsRef.current.get(key)?.abort();
        abortsRef.current.delete(key);
        map.delete(key);
        changed = true;
      }
      return changed ? map : prev;
    });
  }, [address]);

  // Provider unmount abandons everything in flight.
  useEffect(() => {
    const aborts = abortsRef.current;
    return () => {
      for (const ac of aborts.values()) ac.abort();
      aborts.clear();
    };
  }, []);

  const value = useMemo(() => ({ threads, askFrom }), [threads, askFrom]);

  return (
    <AskMidnatContext.Provider value={value}>{children}</AskMidnatContext.Provider>
  );
}

export interface AskThreadHandle {
  thread: AskThreadState<AskAnswer>;
  /** Post a question under this thread's context. No-op while pending. */
  ask: (question: string) => void;
  /** Re-ask the failed question ("Try again", §41). */
  retry: () => void;
}

/**
 * Live handle on the thread for a context. The context OBJECT may be
 * rebuilt every render (drafts move); the thread identity follows only
 * its key. `ask` reads the freshest context through a ref so a click
 * always sends the draft the user is looking at.
 */
export function useAskThread(ctx: AskContext): AskThreadHandle {
  const api = useContext(AskMidnatContext);
  if (api === null) {
    throw new Error('useAskThread requires AskMidnatProvider');
  }
  const key = contextKeyOf(ctx);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const thread = useMemo(
    () => api.threads.get(key) ?? initialAskThreadState<AskAnswer>(key),
    [api.threads, key],
  );

  const ask = useCallback(
    (question: string) => api.askFrom(ctxRef.current, question),
    [api],
  );
  const retry = useCallback(() => {
    const failed = api.threads.get(contextKeyOf(ctxRef.current))?.failure;
    if (failed) api.askFrom(ctxRef.current, failed.question);
  }, [api]);

  return { thread, ask, retry };
}
