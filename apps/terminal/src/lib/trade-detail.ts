/**
 * ONE POSITION'S FULL RECORD, for the surface that shows a trader their own
 * trade rather than a list of them.
 *
 * WHY THIS EXISTS. A history row is a receipt stub: market, outcome, notional,
 * realised PnL, and how long ago. A trader looking at that row wants to know
 * what they actually did -- which side, at what leverage, filled at what price
 * against which mark, what entry and exit cost them, what funding they carried
 * and what the contract paid back. Every one of those numbers is already on
 * chain; none of them were reaching the screen.
 *
 * SAME STATE MACHINE AS SETTLED HISTORY, for the same reason: unavailable and
 * empty are different answers. A record that has not been replayed yet is
 * UNAVAILABLE with the server's own reason, never a blank sheet of dashes that
 * reads as "this trade had no entry price".
 */
import {
  getGetWalletTradeDetailQueryKey,
  useGetWalletTradeDetail,
  type TradeDetailRecord,
  type WalletTradeDetail,
} from '@midnat/api-client-react';

export type TradeRecord = TradeDetailRecord;

export type TradeDetailState =
  | { readonly state: 'LOADING' }
  | {
      readonly state: 'UNAVAILABLE';
      /** Surface-ready sentence, the server's own words where it gave them. */
      readonly reason: string;
    }
  | { readonly state: 'REAL'; readonly trade: TradeRecord };

const UNREADABLE =
  'This position could not be read from the chain just now. Nothing is shown ' +
  'rather than a figure that might be wrong.';

function fromPayload(payload: WalletTradeDetail): TradeDetailState {
  if (payload.dataState === 'REAL' && payload.trade !== null) {
    return { state: 'REAL', trade: payload.trade };
  }
  return { state: 'UNAVAILABLE', reason: payload.unavailableReason ?? UNREADABLE };
}

/**
 * Reads one position's record. `positionId` null closes the query entirely, so
 * a sheet that is not open costs nothing and a sheet that is switching
 * positions never shows the previous one's numbers.
 *
 * The record is immutable once the position settles, so this does not poll: an
 * OPEN position's live figures come from the chain position views that the
 * table beside it already subscribes to, not from a second poller here.
 */
export function useTradeDetail(
  address: string | null,
  positionId: number | null,
): TradeDetailState {
  const enabled = address !== null && positionId !== null;
  const params = { address: address ?? '', positionId: positionId ?? 0 };
  const query = useGetWalletTradeDetail(params, {
    query: {
        queryKey: getGetWalletTradeDetailQueryKey(params),
        enabled,
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        retry: 1,
      },
    },
  );

  if (!enabled || query.isPending) return { state: 'LOADING' };
  if (query.isError || !query.data) return { state: 'UNAVAILABLE', reason: UNREADABLE };
  return fromPayload(query.data);
}
