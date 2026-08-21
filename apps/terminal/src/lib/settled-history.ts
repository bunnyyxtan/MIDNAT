import {
  getGetWalletSettledTradesQueryKey,
  useGetWalletSettledTrades,
  type WalletSettledHistory,
} from '@midnat/api-client-react';

/**
 * THE CANONICAL SETTLED HISTORY. One model, every surface.
 *
 * WHY THIS FILE EXISTS. A trader closed a real NVDA position. Portfolio's
 * History table showed it -- CLOSED, $1.00 notional, -$0.03 realised -- while
 * the Trade page's Trade History tab said "Position history from the chain is
 * not available here yet" and pointed at the block explorer. Both screens were
 * describing the same wallet at the same second.
 *
 * The cause was not a data bug. Portfolio called /api/wallet/settled-trades;
 * Trade History called nothing at all. Its empty state was an unconditional
 * branch written when settled history genuinely did not exist yet, and it
 * survived the arrival of the endpoint. Two surfaces, two realities, because
 * each surface owned its own answer to "does this wallet have history?".
 *
 * The law now is that no surface answers that question for itself. This hook is
 * the single answer, and it is a state machine rather than a nullable list:
 *
 *   DISCONNECTED  no wallet, so the question does not apply
 *   LOADING       the first read for this wallet is in flight
 *   UNAVAILABLE   the chain replay has not reached the head, or the read
 *                 failed -- either way the truth is unknown, never zero
 *   REAL          the chain answered: these trades, this count, this total
 *
 * UNAVAILABLE AND EMPTY ARE DIFFERENT ANSWERS and the type refuses to let a
 * surface conflate them. A wallet with no settled trades is REAL with zero
 * rows. A wallet whose trades have not been replayed yet is UNAVAILABLE with
 * no count -- printing 0 there tells a trader they have never traded, which is
 * exactly the lie this whole model exists to prevent.
 *
 * WALLET SWITCHING falls out of the query key: it carries the address, so
 * wallet B never reads wallet A's rows, and there is deliberately no
 * placeholderData or keepPreviousData to leak the previous wallet's figures
 * across the switch.
 */

/** One settled position exactly as the clearing house's own event recorded it. */
export type SettledTrade = NonNullable<WalletSettledHistory['trades']>[number];

export type SettledHistory =
  | { readonly state: 'DISCONNECTED' }
  | { readonly state: 'LOADING' }
  | {
      readonly state: 'UNAVAILABLE';
      /** Short, surface-ready sentence. Same meaning on every screen. */
      readonly reason: string;
      /** The server's own longer explanation, when it gave one. */
      readonly detail: string | null;
    }
  | {
      readonly state: 'REAL';
      readonly trades: readonly SettledTrade[];
      readonly count: number;
      /** Null when any settled row carries an unknown PnL; never a partial sum. */
      readonly realizedPnlTotal: number | null;
    };

/**
 * Every surface polls the same key, so React Query issues one request no
 * matter how many of them are mounted. Fifteen seconds is the cadence Portfolio
 * already used; settlement is an event, not a tape, so a faster poll would buy
 * nothing but load.
 */
export const SETTLED_POLL_MS = 15_000;

const REPLAY_BEHIND =
  'Settled history is not available yet -- the chain event replay has not ' +
  'caught up. Your full record of closed and liquidated positions also lives ' +
  'on the block explorer.';

const INCONSISTENT =
  'Your settled history could not be reconciled just now. Nothing is shown ' +
  'rather than a figure that contradicts the rows beside it. Retrying ' +
  'automatically.';

const READ_FAILED =
  'Your settled history could not be read right now. Nothing is shown rather ' +
  'than figures that might be wrong. Retrying automatically.';

/**
 * What the query has told us so far. Split out from the hook deliberately: the
 * rules below -- unavailable is not empty, a cached answer outlives a failed
 * refetch, a REAL response missing its rows is not a REAL empty history -- are
 * the rules the surfaces disagreed about, so they are testable without a
 * renderer and are pinned by the CROSS-SURFACE FINANCIAL CONSISTENCY suite.
 */
export interface SettledQueryFacts {
  readonly data: WalletSettledHistory | undefined;
  readonly isError: boolean;
}

export function toSettledHistory(
  address: string | null,
  query: SettledQueryFacts,
): SettledHistory {
  if (!address) return { state: 'DISCONNECTED' };

  const data = query.data;

  // A cached answer keeps rendering while a refetch is in flight or has just
  // failed: the alternative is a table that blinks out every fifteen seconds.
  // Only when there is nothing cached does a failure become UNAVAILABLE.
  if (data === undefined) {
    if (query.isError) return { state: 'UNAVAILABLE', reason: READ_FAILED, detail: null };
    return { state: 'LOADING' };
  }

  if (data.dataState !== 'REAL') {
    return {
      state: 'UNAVAILABLE',
      reason: REPLAY_BEHIND,
      detail: data.unavailableReason,
    };
  }

  // REAL with null trades or a null count would be the server contradicting
  // itself. Treat it as unknown rather than inventing an empty history.
  if (data.trades === null || data.count === null) {
    return { state: 'UNAVAILABLE', reason: INCONSISTENT, detail: data.unavailableReason };
  }

  // The rows are a capped page, so a count above them is ordinary paging.
  // A count *below* the rows in hand, a negative count or a fractional one
  // means the total and the rows did not come from one view of the index,
  // and a heading reading 0 above a listed settlement is exactly the lie
  // this model exists to prevent. Unknown is the honest answer.
  if (
    !Number.isInteger(data.count) ||
    data.count < 0 ||
    data.count < data.trades.length
  ) {
    return { state: 'UNAVAILABLE', reason: INCONSISTENT, detail: data.unavailableReason };
  }

  return {
    state: 'REAL',
    trades: data.trades,
    count: data.count,
    // A non-finite total is not a total. typeof would wave NaN through.
    realizedPnlTotal:
      data.realizedPnlTotal !== null && Number.isFinite(data.realizedPnlTotal)
        ? data.realizedPnlTotal
        : null,
  };
}

export function useSettledHistory(address: string | null): SettledHistory {
  const params = { address: address ?? '' };
  const query = useGetWalletSettledTrades(params, {
    query: {
      queryKey: getGetWalletSettledTradesQueryKey(params),
      enabled: Boolean(address),
      refetchInterval: SETTLED_POLL_MS,
    },
  });

  return toSettledHistory(address, {
    data: query.data,
    isError: query.isError,
  });
}

/**
 * The number to print beside a History heading or tab, or null when the count
 * is genuinely unknown. Callers must render null as "--" and never as 0.
 */
export function settledCount(history: SettledHistory): number | null {
  return history.state === 'REAL' ? history.count : null;
}

/**
 * The wallet's realised PnL total, or null when unknown. Read from the same
 * canonical state as the History table, so a summary card can never disagree
 * with the rows underneath it.
 */
export function settledRealizedPnl(history: SettledHistory): number | null {
  return history.state === 'REAL' ? history.realizedPnlTotal : null;
}
