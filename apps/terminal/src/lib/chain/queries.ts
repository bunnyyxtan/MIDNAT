/**
 * Chain reads for the app, as React Query hooks.
 *
 * Every figure these return comes from the deployed contracts at a known
 * block. Nothing here consults the API engine, and nothing invents a value
 * when the chain declines to answer: unpriceable markets return null and the
 * UI is expected to say so.
 */
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  globalRulesFrom,
  quoteExecution,
  readAccountState,
  readAllMarkets,
  readLimitOrders,
  readMarketState,
  readPositions,
  readProtocolState,
  type AccountState,
  type ChainLimitOrder,
  type ChainPosition,
  type MarketState,
  type ProtocolState,
} from '@midnat/protocol-client';
import { protocolPublicClient, type Address } from './clients';

/**
 * Poll intervals. The chain moves in blocks, not milliseconds, so these are
 * deliberately slower than the engine polling they replace: a faster poll
 * would burn RPC quota without showing the user anything new.
 */
const PROTOCOL_MS = 8_000;
const MARKET_MS = 5_000;
const ACCOUNT_MS = 6_000;
const POSITIONS_MS = 5_000;
const QUOTE_MS = 5_000;
/**
 * Resting orders poll on the position cadence, not slower.
 *
 * Each read carries the contract's own fillability verdict, and that verdict
 * is what the trader acts on: a stale "limit not reached" beside a price that
 * has already crossed is the one thing an order book must not show.
 */
const ORDERS_MS = 5_000;

/**
 * The same intervals, for surfaces that judge their own freshness. A staleness
 * badge has to know how often its data can possibly change, otherwise it
 * reports STALE once per healthy cycle.
 */
export const CHAIN_POLL_MS = {
  protocol: PROTOCOL_MS,
  market: MARKET_MS,
  account: ACCOUNT_MS,
  positions: POSITIONS_MS,
  quote: QUOTE_MS,
} as const;

export const chainKeys = {
  all: ['chain'] as const,
  protocol: () => ['chain', 'protocol'] as const,
  markets: () => ['chain', 'markets'] as const,
  market: (symbol: string) => ['chain', 'market', symbol] as const,
  account: (address: string | null) => ['chain', 'account', address ?? 'none'] as const,
  positions: (address: string | null) => ['chain', 'positions', address ?? 'none'] as const,
  orders: (address: string | null) => ['chain', 'orders', address ?? 'none'] as const,
  quote: (symbol: string, isLong: boolean, increase: boolean, sizeE6: string) =>
    ['chain', 'quote', symbol, isLong, increase, sizeE6] as const,
};

export function useProtocolChain(): UseQueryResult<ProtocolState> {
  return useQuery({
    queryKey: chainKeys.protocol(),
    queryFn: () => readProtocolState(protocolPublicClient()),
    refetchInterval: PROTOCOL_MS,
    staleTime: PROTOCOL_MS / 2,
  });
}

export function useMarketChain(symbol: string | null): UseQueryResult<MarketState | null> {
  return useQuery({
    queryKey: chainKeys.market(symbol ?? 'none'),
    queryFn: () => readMarketState(protocolPublicClient(), symbol as string),
    enabled: !!symbol,
    refetchInterval: MARKET_MS,
    staleTime: MARKET_MS / 2,
  });
}

export function useAllMarketsChain(): UseQueryResult<MarketState[]> {
  return useQuery({
    queryKey: chainKeys.markets(),
    queryFn: () => readAllMarkets(protocolPublicClient()),
    refetchInterval: MARKET_MS,
    staleTime: MARKET_MS / 2,
  });
}

export function useAccountChain(address: string | null): UseQueryResult<AccountState> {
  return useQuery({
    queryKey: chainKeys.account(address),
    queryFn: () => readAccountState(protocolPublicClient(), address as Address),
    enabled: !!address,
    refetchInterval: ACCOUNT_MS,
    staleTime: ACCOUNT_MS / 2,
  });
}

export function useChainPositions(address: string | null): UseQueryResult<ChainPosition[]> {
  return useQuery({
    queryKey: chainKeys.positions(address),
    queryFn: () => readPositions(protocolPublicClient(), address as Address),
    enabled: !!address,
    refetchInterval: POSITIONS_MS,
    staleTime: POSITIONS_MS / 2,
  });
}

/**
 * Every limit order this wallet has, resting and retired, newest first.
 *
 * One query serves both the open book and the order history, because they are
 * the same contract records at different statuses. Splitting them into two
 * polls would let the two surfaces disagree about an order that filled between
 * their fetches, showing it resting in one place and filled in the other.
 */
export function useChainOrders(address: string | null): UseQueryResult<ChainLimitOrder[]> {
  return useQuery({
    queryKey: chainKeys.orders(address),
    queryFn: () => readLimitOrders(protocolPublicClient(), address as Address),
    enabled: !!address,
    refetchInterval: ORDERS_MS,
    staleTime: ORDERS_MS / 2,
  });
}

export interface QuoteArgs {
  readonly symbol: string | null;
  readonly isLong: boolean;
  readonly increase: boolean;
  readonly sizeE6: bigint;
}

/**
 * The contract's own execution price for this exact order. Used for display
 * and to derive the price bound; the app never recomputes spread or impact in
 * TypeScript, because a second implementation is a second answer.
 */
export function useExecutionQuote(args: QuoteArgs) {
  const { symbol, isLong, increase, sizeE6 } = args;
  return useQuery({
    queryKey: chainKeys.quote(symbol ?? 'none', isLong, increase, sizeE6.toString()),
    queryFn: () =>
      quoteExecution(protocolPublicClient(), { symbol: symbol as string, isLong, increase, sizeE6 }),
    enabled: !!symbol && sizeE6 > 0n,
    refetchInterval: QUOTE_MS,
    staleTime: QUOTE_MS / 2,
  });
}

export { globalRulesFrom };
