/**
 * One close flow for every surface (desktop table, mobile position sheet).
 *
 * Closing a position is a chain write, never an engine call. The price bound
 * is the contract's OWN quote for the closing trade, nudged by a fixed
 * slippage guard: closing a LONG is a SELL (bound is a minimum), closing a
 * SHORT is a BUY (bound is a maximum). If the contract will not price the
 * market right now there is no honest bound, so the close is disabled with a
 * plain reason rather than a guessed number. No optimistic UI: the row
 * disappears only when the next chain refetch no longer returns it.
 */
import { useCallback } from 'react';
import { closeIntent } from '@midnat/protocol-client';
import { useExecutionQuote } from '@/lib/chain/queries';
import { useProtocolWrite } from '@/lib/chain/write';
import type { ChainPositionView } from '@/lib/chain/positions';

/** Fixed slippage guard, in basis points, applied to the contract's quote. */
const SLIPPAGE_BPS = 50n;
const DENOM = 10_000n;

export interface ChainClose {
  /** True while the close transaction is signing or confirming. */
  readonly running: boolean;
  /** Whether the contract could price the closing trade; false disables close. */
  readonly canClose: boolean;
  /** Honest reason the close is unavailable, or null when it is available. */
  readonly disabledReason: string | null;
  /** Human step text for the running transaction, or null when idle. */
  readonly stepText: string | null;
  /** A submitted transaction whose outcome the chain has not reported. */
  readonly unknown: boolean;
  /** The failure, when the last run failed. */
  readonly error: { title: string; message: string } | null;
  /** Submits the close. Resolves true when the chain confirmed it. */
  readonly close: () => Promise<boolean>;
  readonly ready: boolean;
}

const PRICE_UNAVAILABLE = 'The contract cannot price this market right now';

export function useChainClose(position: ChainPositionView): ChainClose {
  const write = useProtocolWrite();

  const sizeE6 = BigInt(Math.round(position.sizeUsd * 1e6));
  // Closing reduces the position, so increase is false, and the closing side
  // is the OPPOSITE of the position side.
  const quote = useExecutionQuote({
    symbol: position.symbol,
    isLong: position.side === 'LONG',
    increase: false,
    sizeE6,
  });

  const exec = quote.data?.execE8 ?? null;
  const canClose = exec !== null && exec > 0n && sizeE6 > 0n;

  const close = useCallback(async (): Promise<boolean> => {
    if (exec === null || exec <= 0n) return false;
    // Closing a LONG is a SELL: accept no worse than a minimum.
    // Closing a SHORT is a BUY: accept no worse than a maximum.
    const bound =
      position.side === 'LONG'
        ? (exec * (DENOM - SLIPPAGE_BPS)) / DENOM
        : (exec * (DENOM + SLIPPAGE_BPS)) / DENOM;
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
    const result = await write.run(
      [
        closeIntent({
          id: position.chainId,
          symbol: position.symbol,
          priceBoundE8: bound,
          deadline,
        }),
      ],
      { actionLabel: 'Close position' },
    );
    // Blocked and failed both mean "not closed" to the caller, which only
    // dismisses its confirmation on success. Neither shows an error here.
    return result.ok;
  }, [exec, position.side, position.chainId, position.symbol, write]);

  const active = write.steps[write.activeIndex];
  const stepText = write.running
    ? active?.phase === 'SIGNING'
      ? 'Waiting for signature'
      : active?.phase === 'PENDING'
        ? 'Submitting to the chain'
        : 'Closing'
    : null;

  const disabledReason = write.running
    ? null
    : quote.isLoading
      ? 'Pricing the close'
      : !canClose
        ? PRICE_UNAVAILABLE
        : null;

  return {
    running: write.running,
    canClose,
    disabledReason,
    stepText,
    unknown: write.unknown,
    error: write.error ? { title: write.error.title, message: write.error.message } : null,
    close,
    ready: write.ready,
  };
}
