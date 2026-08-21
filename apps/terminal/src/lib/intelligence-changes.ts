/**
 * Unseen deterministic change signal, shared by every Intelligence door
 * (V3 closure §46, V3 UX Repair §3/§7).
 *
 * Extracted from the orb because the orb is no longer the only door: on
 * trade the rail is the primary entry and the orb hides behind it. The
 * attention signal has to follow the door that is actually on screen, so it
 * lives here rather than inside one component. Whoever renders the visible
 * door consumes this hook and acknowledges on open.
 *
 * Attention is deterministic-only: the badge appears when the engine records
 * a real change event the user has not opened since. Desk refreshes and
 * price ticks never raise it.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  getGetIntelligenceChangesQueryKey,
  useGetIntelligenceChanges,
} from '@midnat/api-client-react';

/** One session's worth of change history is enough to badge from. */
export const BADGE_WINDOW_SEC = 3600;

/**
 * "Last seen" watermark, keyed BY SYMBOL. Module scope, not component state,
 * so every door instance agrees, and per symbol because a single global high
 * water mark silently swallows badges: read a fresh NVDA event, switch to a
 * market whose newest event is older, and its unseen change would never
 * badge again.
 *
 * `undefined` for a symbol means "not adopted yet" and is distinct from 0.
 * The badge stays dark until first sight has adopted the current head, so
 * arriving on a page never flashes a badge for history the user never had.
 */
const seenBySymbol = new Map<string, number>();
const seenListeners = new Set<() => void>();

function markSeen(symbol: string, at: number): void {
  if (at <= (seenBySymbol.get(symbol) ?? 0)) return;
  seenBySymbol.set(symbol, at);
  for (const l of seenListeners) l();
}

function subscribeSeen(cb: () => void): () => void {
  seenListeners.add(cb);
  return () => seenListeners.delete(cb);
}

function useSeenAt(symbol: string | undefined): number | undefined {
  return useSyncExternalStore(subscribeSeen, () =>
    symbol === undefined ? undefined : seenBySymbol.get(symbol),
  );
}

export interface UnseenChange {
  /** True when the engine recorded a change the user has not opened since. */
  unseen: boolean;
  /** Call when the door opens: adopts the current head as seen. */
  acknowledge: () => void;
}

/**
 * Polled slowly and only for the badge: this is ambient awareness, not a
 * data surface. WHAT CHANGED inside the Inspector owns the real history.
 * Concurrent consumers share one request through the query cache key.
 */
export function useUnseenChange(
  symbol: string | undefined,
  options?: { enabled?: boolean },
): UnseenChange {
  const active = (options?.enabled ?? true) && symbol !== undefined;
  const params = { symbol: symbol ?? '', windowSec: BADGE_WINDOW_SEC };
  const changes = useGetIntelligenceChanges(params, {
    query: {
      queryKey: getGetIntelligenceChangesQueryKey(params),
      refetchInterval: 60_000,
      enabled: active,
    },
  });

  const latestAt = changes.data?.events?.[0]?.at ?? 0;
  const seen = useSeenAt(symbol);

  // First sight of a market is not "unseen change": adopt its current head so
  // the badge only ever marks change that happened while the user watched.
  useEffect(() => {
    if (symbol !== undefined && seen === undefined && latestAt > 0) {
      markSeen(symbol, latestAt);
    }
  }, [symbol, seen, latestAt]);

  const acknowledge = useCallback(() => {
    if (symbol !== undefined && latestAt > 0) markSeen(symbol, latestAt);
  }, [symbol, latestAt]);

  return {
    // Undefined watermark = not adopted yet, so nothing is "unseen" and the
    // first paint after navigation cannot flash a badge.
    unseen: active && seen !== undefined && latestAt > seen,
    acknowledge,
  };
}
