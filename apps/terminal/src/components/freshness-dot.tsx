import type { ReactNode } from 'react';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

export type Freshness = 'LIVE' | 'STALE' | 'RECONNECTING';

/**
 * How long a surface waits past its own poll before it calls the data stale.
 *
 * One refresh cycle plus a round trip. A feed cannot be fresher than the
 * interval it is polled at, so a threshold below that interval reports STALE
 * on every healthy cycle and the badge stops meaning anything.
 */
export const FRESHNESS_GRACE_MS = 4_000;

/** The staleness threshold a surface polled every `intervalMs` should use. */
export function staleAfterPoll(intervalMs: number, graceMs = FRESHNESS_GRACE_MS): number {
  return intervalMs + graceMs;
}

/**
 * Derive feed freshness from TanStack Query state.
 * DESIGN.md law 6: stale data must look stale; errors must say so.
 *
 * The default suits a 2s engine poll. Chain-fed surfaces poll slower and must
 * pass `staleAfterPoll(theirInterval)`, or they accuse a healthy feed.
 */
export function freshnessOf(
  dataUpdatedAt: number,
  isError: boolean,
  now: number,
  staleAfterMs = 6000,
): Freshness {
  if (isError) return 'RECONNECTING';
  if (dataUpdatedAt === 0 || now - dataUpdatedAt > staleAfterMs) return 'STALE';
  return 'LIVE';
}

interface FreshnessDotProps {
  dataUpdatedAt: number;
  isError: boolean;
  /** Show the state word next to the dot. */
  withLabel?: boolean;
  staleAfterMs?: number;
  className?: string;
  testId?: string;
}

export function FreshnessDot({
  dataUpdatedAt,
  isError,
  withLabel = true,
  staleAfterMs = 6000,
  className,
  testId = 'status-freshness',
}: FreshnessDotProps) {
  const now = useNow(1000);
  const state = freshnessOf(dataUpdatedAt, isError, now, staleAfterMs);

  const dot =
    state === 'LIVE'
      ? 'bg-long shadow-[0_0_8px_hsl(var(--long)/0.6)]'
      : state === 'STALE'
        ? 'bg-warn shadow-[0_0_8px_hsl(var(--warn)/0.5)]'
        : 'bg-warn animate-pulse shadow-[0_0_8px_hsl(var(--warn)/0.5)]';
  const text =
    state === 'LIVE'
      ? 'text-muted-foreground'
      : state === 'STALE'
        ? 'text-warn'
        : 'text-warn';

  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.08em]',
        text,
        className,
      )}
    >
      <span aria-hidden className={cn('size-1.5 rounded-full', dot)} />
      {withLabel ? state : null}
    </span>
  );
}

/**
 * Dims a subtree while its data is not LIVE, and -- the actual point --
 * owns the 1s clock that decides so.
 *
 * Freshness is a per-second question, but the answer only changes a class
 * name. Calling useNow() in the page re-renders the whole page every second,
 * which on /trade means re-rendering the chart 1x/s for a CSS opacity. This
 * component keeps the clock at the leaf: `children` arrives as an already-
 * built element from a parent that did not re-render, so React skips the
 * subtree entirely and only this wrapper's class flips.
 */
export function StaleDim({
  dataUpdatedAt,
  isError,
  className,
  dimClassName = 'opacity-60',
  dim = true,
  staleAfterMs = 6000,
  testId,
  children,
}: {
  dataUpdatedAt: number;
  isError: boolean;
  className?: string;
  dimClassName?: string;
  /** Escape hatch for surfaces that opt out of dimming in some states. */
  dim?: boolean;
  staleAfterMs?: number;
  testId?: string;
  children: ReactNode;
}) {
  const now = useNow(1000);
  const state = freshnessOf(dataUpdatedAt, isError, now, staleAfterMs);
  return (
    <div
      data-testid={testId}
      className={cn(className, dim && state !== 'LIVE' && dimClassName)}
    >
      {children}
    </div>
  );
}
