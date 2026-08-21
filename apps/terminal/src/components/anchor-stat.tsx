/**
 * The Anchor stat: the on-chain price the clearing house actually prices with.
 *
 * The terminal shows two prices and they are not interchangeable. The big
 * number in the strip is the live engine price, refreshed every couple of
 * seconds. This one is the last signed report anchored on chain, and it is
 * the number every position reads: fills, unrealized PnL, the liquidation
 * threshold and funding all come from it. Between posts the live price moves
 * and this holds, so a few cents of daylight between them is the system
 * working, not a fault. Rather than hide that, the stat names both prices,
 * ages the report, and says what happens when it goes past the contract's
 * window.
 */
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAllMarketsChain } from '@/lib/chain/queries';
import {
  anchorAgeSec,
  anchorDeltaBps,
  anchorReadout,
  anchorStateOf,
  type AnchorState,
} from '@/lib/anchor-price';
import { fmtPrice, timeAgo } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

const STATE_META: Record<AnchorState, { dot: string; cls: string; label: string }> = {
  FRESH: { dot: 'bg-long', cls: 'text-long', label: 'FRESH' },
  AGING: { dot: 'bg-warn', cls: 'text-warn', label: 'AGING' },
  EXPIRED: { dot: 'bg-short', cls: 'text-short', label: 'EXPIRED' },
  UNAVAILABLE: { dot: 'bg-muted-foreground', cls: 'text-muted-foreground', label: 'UNAVAILABLE' },
};

/**
 * One read for the whole app. The positions table takes its mark from the same
 * query, so the number here and the number in a position row are the same
 * report, never two polls a few seconds apart.
 */
function useAnchor(symbol: string, livePrice: number | null) {
  const marketsQ = useAllMarketsChain();
  // The clock lives in this leaf so a ticking age never re-renders the chart.
  const now = useNow(1000);
  const market = marketsQ.data?.find((m) => m.symbol === symbol) ?? null;
  const readout = anchorReadout(market, now);
  return {
    ...readout,
    now,
    anchoredAt: market?.anchor.timestamp ?? null,
    deltaBps: anchorDeltaBps(readout.price, livePrice),
    isLoading: marketsQ.isLoading,
  };
}

function ageLabel(anchoredAt: number | null, ageSec: number | null, now: number): string {
  if (anchoredAt === null || ageSec === null) return '--';
  return timeAgo(anchoredAt, now);
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 font-sans text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
        {label}
      </span>
      <span className="min-w-0 truncate text-right font-mono text-xs tabular-nums">{children}</span>
    </div>
  );
}

export function AnchorStat({ symbol, livePrice }: { symbol: string; livePrice: number | null }) {
  const a = useAnchor(symbol, livePrice);
  const meta = STATE_META[a.state];
  const age = ageLabel(a.anchoredAt, a.ageSec, a.now);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Anchored mark details"
          data-testid="stat-anchor"
          className="hover-elevate -mx-1 flex shrink-0 flex-col justify-center gap-0.5 rounded px-1 text-left"
        >
          <span className="flex items-center gap-1.5 font-sans text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
            Anchor
            <span aria-hidden className={cn('size-1.5 rounded-full', meta.dot)} />
          </span>
          <span
            data-testid="text-anchor-price"
            className="font-mono text-[13px] leading-none tabular-nums"
          >
            {a.price !== null ? fmtPrice(a.price) : '--'}
            <span
              className={cn('ml-1 text-[10px]', a.state === 'FRESH' ? 'text-muted-foreground' : meta.cls)}
            >
              {age}
            </span>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="glass-pop w-72 p-3"
        data-testid="popover-anchor"
      >
        <p className="mb-2 font-sans text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          Anchored mark
        </p>
        <div className="space-y-1.5">
          <Row label="State">
            <span className={meta.cls}>
              {meta.label}
              {a.ageSec !== null ? ` \u00b7 ${age} old` : ''}
            </span>
          </Row>
          <Row label="Anchored">{a.price !== null ? fmtPrice(a.price) : '--'}</Row>
          <Row label="Live now">{fmtPrice(livePrice)}</Row>
          <Row label="Live vs anchor">
            {a.deltaBps !== null ? (
              <span>
                {a.deltaBps >= 0 ? '+' : ''}
                {a.deltaBps.toFixed(1)} bps
              </span>
            ) : (
              '--'
            )}
          </Row>
          <Row label="Pricing stops at">{a.maxAgeSec !== null ? `${a.maxAgeSec}s old` : '--'}</Row>
        </div>
        <p className="mt-2 border-t border-border/60 pt-2 text-[11px] leading-snug text-muted-foreground">
          {a.state === 'EXPIRED'
            ? 'No signed report inside the contract\u2019s window. Until a fresh one is anchored the clearing house will not price this market: new orders revert and open positions show no mark.'
            : a.state === 'UNAVAILABLE'
              ? 'The chain has not answered for this market yet, so there is no report to age. The live price above comes from the engine and is unaffected.'
              : a.state === 'AGING'
                ? `The last report is past half the contract\u2019s window and the chain is still pricing against it. If the next one does not land, the clearing house stops pricing this market at ${a.maxAgeSec ?? 0}s old.`
                : 'Your fills, unrealized PnL and liquidation price are computed from this report, not from the live price. It holds until the next one is posted, which is why a position can show a mark a few cents away from the price above.'}
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The age of the report a position is marked at, as its own leaf so the
 * per-second clock re-renders these few characters and nothing around them.
 */
export function AnchorAge({
  anchoredAt,
  maxAgeSec,
  className,
}: {
  anchoredAt: number | null;
  maxAgeSec: number | null;
  className?: string;
}) {
  const now = useNow(1000);
  const ageSec = anchorAgeSec(anchoredAt, now);
  if (anchoredAt === null || ageSec === null) return null;
  const state = anchorStateOf(ageSec, maxAgeSec);
  const meta = STATE_META[state];
  return (
    <span
      data-testid="text-anchor-age"
      className={cn(state === 'FRESH' ? 'text-muted-foreground' : meta.cls, className)}
    >
      {timeAgo(anchoredAt, now)} old
    </span>
  );
}

/**
 * Compact form for the mobile strip, where there is no room for a popover
 * trigger: the same two facts, the anchored price and how old it is.
 */
export function AnchorInline({ symbol, livePrice }: { symbol: string; livePrice: number | null }) {
  const a = useAnchor(symbol, livePrice);
  const meta = STATE_META[a.state];

  return (
    <span data-testid="text-anchor-price-compact">
      anchor {a.price !== null ? fmtPrice(a.price) : '--'}
      <span className={cn('ml-1', a.state === 'FRESH' ? 'text-muted-foreground' : meta.cls)}>
        {ageLabel(a.anchoredAt, a.ageSec, a.now)}
      </span>
    </span>
  );
}
