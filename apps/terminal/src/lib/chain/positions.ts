/**
 * Chain positions in the shape the product renders.
 *
 * Every number here is the contract's own: size, collateral, entry, equity,
 * funding and the liquidation threshold all come from clearing-house views,
 * and the mark comes from the anchored oracle the contract itself prices
 * against. Nothing is recomputed from a second model, and anything the chain
 * declines to answer stays null so the UI can say "unavailable" instead of
 * printing a number nobody stands behind.
 */
import { useMemo } from 'react';
import { STATUS_CLOSED, STATUS_LIQUIDATED, STATUS_OPEN, type ChainPosition } from '@midnat/protocol-client';
import { useAllMarketsChain, useChainPositions } from './queries';
import { e6ToUsd } from '@midnat/protocol-math';

export type PositionSide = 'LONG' | 'SHORT';
export type PositionStatus = 'OPEN' | 'CLOSED' | 'LIQUIDATED';
/**
 * PRICE: liquidationPrice is the mark at which the position liquidates.
 * UNREACHABLE (LONG only): no positive mark liquidates it.
 * ALWAYS (SHORT only): already past the threshold, the keeper takes it.
 */
export type LiquidationState = 'PRICE' | 'UNREACHABLE' | 'ALWAYS';

export interface ChainPositionView {
  /** Numeric form of the on-chain id, for keys and routing. */
  readonly id: number;
  readonly chainId: bigint;
  readonly symbol: string;
  readonly side: PositionSide;
  readonly sizeUsd: number;
  readonly collateralUsd: number;
  readonly leverage: number;
  readonly entryPrice: number;
  /** null when the contract will not price the market right now. */
  readonly markPrice: number | null;
  /**
   * When the report behind that mark was signed, unix seconds, and the age at
   * which the contract stops pricing the market. They travel with the mark so
   * a surface can say how old the number is instead of implying it is now.
   */
  readonly markAnchoredAt: number | null;
  readonly markMaxAgeSec: number | null;
  readonly liquidationPrice: number | null;
  readonly liquidationState: LiquidationState;
  /** Equity at the anchored mark, funding included. null when unpriceable. */
  readonly equityUsd: number | null;
  /** Price PnL, funding excluded so it can be shown on its own line. */
  readonly unrealizedPnl: number | null;
  /** Positive means this position owes funding. */
  readonly fundingPaid: number | null;
  readonly status: PositionStatus;
  readonly openedAt: number;
}

const fromE6 = e6ToUsd;
const fromE8 = (v: bigint): number => Number(v) / 1e8;

function statusOf(status: number): PositionStatus {
  if (status === STATUS_OPEN) return 'OPEN';
  if (status === STATUS_LIQUIDATED) return 'LIQUIDATED';
  if (status === STATUS_CLOSED) return 'CLOSED';
  return 'CLOSED';
}

/** Provenance of the mark: which report it was, and when it stops counting. */
export interface MarkProvenance {
  readonly anchoredAt: number | null;
  readonly maxAgeSec: number | null;
}

export function toPositionView(
  position: ChainPosition,
  markPriceE8: bigint | null,
  mark?: MarkProvenance,
): ChainPositionView {
  const collateralUsd = fromE6(position.collateralE6);
  const sizeUsd = fromE6(position.sizeE6);
  const equityUsd = position.equityE6 === null ? null : fromE6(position.equityE6);
  const fundingPaid = position.fundingOwedE6 === null ? null : fromE6(position.fundingOwedE6);
  // equity = collateral + price pnl - funding owed, so the price leg is what
  // remains once funding is added back. Both legs come from the contract.
  const unrealizedPnl =
    equityUsd === null || fundingPaid === null ? null : equityUsd - collateralUsd + fundingPaid;
  // The contract's 0 is a sentinel with two opposite meanings, never a price.
  const liqIsSentinel = position.liquidationPriceE8 === null || position.liquidationPriceE8 === 0n;
  return {
    id: Number(position.id),
    chainId: position.id,
    symbol: position.symbol,
    side: position.isLong ? 'LONG' : 'SHORT',
    sizeUsd,
    collateralUsd,
    leverage: collateralUsd > 0 ? sizeUsd / collateralUsd : 0,
    entryPrice: fromE8(position.entryPriceE8),
    markPrice: markPriceE8 === null ? null : fromE8(markPriceE8),
    markAnchoredAt: mark?.anchoredAt ?? null,
    markMaxAgeSec: mark?.maxAgeSec ?? null,
    liquidationPrice: liqIsSentinel ? null : fromE8(position.liquidationPriceE8 as bigint),
    liquidationState: !liqIsSentinel ? 'PRICE' : position.isLong ? 'UNREACHABLE' : 'ALWAYS',
    equityUsd,
    unrealizedPnl,
    fundingPaid,
    status: statusOf(position.status),
    openedAt: position.openedAt,
  };
}

export interface ChainPositionsResult {
  readonly positions: ChainPositionView[];
  readonly open: ChainPositionView[];
  readonly isLoading: boolean;
  /** Set when the chain could not be read: the UI must not fill the gap. */
  readonly error: Error | null;
  readonly isConnected: boolean;
}

/**
 * The trader's positions, newest first. Positions exist only on chain: the
 * API's legacy records are not merged in, because a record the protocol
 * never issued must not be presented as one it did.
 */
export function useChainPositionViews(address: string | null): ChainPositionsResult {
  const positionsQ = useChainPositions(address);
  const marketsQ = useAllMarketsChain();

  const positions = useMemo(() => {
    const rows = positionsQ.data ?? [];
    // The mark and its provenance come out of the same market read, so a row
    // can never show one report's price with another report's age.
    const marks = new Map(
      (marketsQ.data ?? []).map((m) => [
        m.symbol,
        {
          priceE8: m.markPriceE8,
          anchoredAt: m.anchor.timestamp,
          maxAgeSec: m.rules.maxPriceAgeSec,
        },
      ]),
    );
    return rows.map((p) => {
      const m = marks.get(p.symbol);
      return toPositionView(p, m?.priceE8 ?? null, {
        anchoredAt: m?.anchoredAt ?? null,
        maxAgeSec: m?.maxAgeSec ?? null,
      });
    });
  }, [positionsQ.data, marketsQ.data]);

  return {
    positions,
    open: positions.filter((p) => p.status === 'OPEN'),
    isLoading: !!address && (positionsQ.isLoading || marketsQ.isLoading),
    error: (positionsQ.error as Error | null) ?? null,
    isConnected: !!address,
  };
}
