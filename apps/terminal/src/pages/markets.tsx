import { ChevronRight, Loader2 } from 'lucide-react';
import { Link } from 'wouter';
import {
  getGetMarketStateQueryKey,
  getListMarketsQueryKey,
  useGetMarketState,
  useListMarkets,
  type IntegrityVerdict,
  type Market,
} from '@midnat/api-client-react';
import {
  IntegrityChip,
  useAssetIntegrity,
  verdictFor,
} from '@/components/intelligence/integrity';
import { FreshnessDot, freshnessOf } from '@/components/freshness-dot';
import { liqDistancePct } from '@/components/position-card';
import { useChainPositionViews } from '@/lib/chain/positions';
import {
  fmtLiqDistance,
  fmtPct,
  fmtPnl,
  fmtPrice,
  liqDistanceLabel,
  liqDistToneClass,
  liqTone,
  liqUrgency,
  signCls,
} from '@/lib/format';
import { useSession } from '@/lib/session';
import { marketsFallbackText } from '@/lib/feed-status';
import { useNow } from '@/lib/use-now';
import { usePriceFlash } from '@/lib/use-price-flash';
import {
  groupMarkets,
  isPriceChangeColored,
  isReferenceOnly,
  marketChip,
} from '@/lib/market-listing';
import { cn } from '@/lib/utils';

function MarketRow({
  market: m,
  dimmed,
  integrity,
}: {
  market: Market;
  dimmed: boolean;
  /** Signed integrity verdict for this market, when the officer has one. */
  integrity: IntegrityVerdict | undefined;
}) {
  const flash = usePriceFlash(m.markPrice);
  // Not listed by the clearing house is a different fact from paused by the
  // risk policy: one was never here, the other is here and resting.
  const chip = marketChip(m);
  const priceColored = isPriceChangeColored(m);
  const capNow = Math.max(1, Math.floor(m.maxLeverage));
  // Cap sub-badge only when the regime actually restricts leverage below the
  // live ceiling (DESIGN-MOBILE.md §4: sub-badges where meaningful).
  const capped = capNow < Math.max(1, Math.floor(m.maxLeverageLive));
  // A reference-only row is a price, not a destination: /trade/<symbol>
  // resolves away from unlisted symbols, so linking one would bounce the
  // reader straight back out. These rows stay readable and stay put.
  const tradable = !isReferenceOnly(m);
  const rowClass =
    'flex h-16 items-center justify-between gap-3 border-b border-border/60 px-4';
  const body = (
    <>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className="font-sans text-sm font-semibold">{m.symbol}</span>
          {chip === 'NOT_LISTED' ? (
            <span
              data-testid={`chip-not-listed-${m.symbol}`}
              className="inline-flex h-5 items-center rounded bg-muted px-1.5 font-mono text-[10px] font-semibold tracking-wide text-muted-foreground"
            >
              NOT LISTED
            </span>
          ) : chip === 'HALTED' ? (
            <span className="inline-flex h-5 items-center rounded bg-short/12 px-1.5 font-mono text-[10px] font-semibold tracking-wide text-short">
              HALTED
            </span>
          ) : chip === 'PAUSED' ? (
            // New exposure paused by the risk policy (stale/unavailable
            // reference); existing positions stay fully manageable.
            <span
              data-testid={`chip-paused-${m.symbol}`}
              className="inline-flex h-5 items-center rounded bg-warn/12 px-1.5 font-mono text-[10px] font-semibold tracking-wide text-warn"
            >
              PAUSED
            </span>
          ) : null}
          {capped && m.canOpen ? (
            <span
              data-testid={`chip-cap-${m.symbol}`}
              className="inline-flex h-5 items-center rounded bg-muted px-1.5 font-mono text-[10px] font-semibold tracking-wide text-muted-foreground"
            >
              {capNow}x cap now
            </span>
          ) : null}
          {/* Integrity is a separate axis from listing state: a market can be
              perfectly tradable and still have a degraded truth layer under
              it. CLEAR stays silent here so the chip means something. */}
          <IntegrityChip verdict={integrity} testId={`chip-integrity-${m.symbol}`} />
        </span>
        <span className="truncate font-sans text-[11px] text-muted-foreground">{m.name}</span>
      </span>
      <span
        className={cn(
          'flex shrink-0 flex-col items-end gap-0.5 transition-opacity duration-200',
          dimmed && 'opacity-60',
        )}
      >
        <span
          key={flash.key}
          className={cn('rounded px-1 font-mono text-sm font-semibold tabular-nums', flash.cls)}
        >
          {fmtPrice(m.markPrice)}
        </span>
        <span
          className={cn(
            'font-mono text-xs tabular-nums',
            priceColored ? signCls(m.change24h) : 'text-muted-foreground',
          )}
        >
          {fmtPct(m.change24h)}
        </span>
      </span>
    </>
  );

  return tradable ? (
    <Link
      href={`/trade/${m.symbol}`}
      data-testid={`row-market-${m.symbol}`}
      className={cn('hover-elevate', rowClass)}
    >
      {body}
    </Link>
  ) : (
    <div data-testid={`row-market-${m.symbol}`} className={rowClass}>
      {body}
    </div>
  );
}

/**
 * Market directory. On compact windows this is the focused list from the
 * mobile design; on expanded windows it remains a real destination for direct
 * links from the public site and judge-facing documentation.
 */
export default function Markets() {
  const { address } = useSession();

  const markets = useListMarkets({
    query: { queryKey: getListMarketsQueryKey(), refetchInterval: 2000 },
  });
  const now = useNow(1000);
  const freshness = freshnessOf(markets.dataUpdatedAt, markets.isError, now);

  const marketState = useGetMarketState({
    query: { queryKey: getGetMarketStateQueryKey(), refetchInterval: 5000 },
  });

  // Signed integrity verdicts, one shared ambient query for the whole list.
  const integrity = useAssetIntegrity();

  // Positions come from the chain, never the engine.
  const positionsView = useChainPositionViews(address);
  const open = positionsView.open;
  // Only honest when every open leg is priced; one unpriceable market makes
  // the risk-strip total unavailable rather than silently undercounted.
  const netPnl = open.some((p) => p.unrealizedPnl === null)
    ? null
    : open.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0);
  // Ranked by urgency, not by distance alone: a leg already at the
  // maintenance threshold has no distance to compare and would otherwise be
  // the one position this strip never mentions.
  const nearest = open.reduce<{ dist: number | null; state: string } | null>((held, p) => {
    const dist = liqDistancePct(p);
    const u = liqUrgency(dist, p.liquidationState);
    if (u === null) return held;
    const heldU = held === null ? null : liqUrgency(held.dist, held.state);
    return heldU === null || u < heldU ? { dist, state: p.liquidationState } : held;
  }, null);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col" data-testid="view-markets">
      <div className="flex items-center justify-between px-4 pb-1.5 pt-5">
        <h1 className="font-sans text-[22px] font-bold leading-none tracking-tight">Markets</h1>
        <FreshnessDot
          dataUpdatedAt={markets.dataUpdatedAt}
          isError={markets.isError}
          testId="status-markets-freshness"
        />
      </div>
      {/* Engine headline one liner (DESIGN-MOBILE.md §4): the same regime
          truth the desktop status bar carries, muted and truncating. */}
      {marketState.data?.headline ? (
        <p
          data-testid="text-engine-headline"
          className="truncate px-4 pb-3 font-sans text-xs text-muted-foreground"
        >
          {marketState.data.headline}
        </p>
      ) : (
        <div className="pb-3" aria-hidden />
      )}

      {open.length > 0 ? (
        <Link
          href="/positions"
          data-testid="link-risk-strip"
          className="hover-elevate mx-4 mb-3 flex h-12 items-center justify-between rounded-lg border bg-card px-3"
        >
          <span className="font-sans text-[13px] font-medium">
            {open.length} open position{open.length === 1 ? '' : 's'}
          </span>
          <span className="flex items-center gap-2.5 font-mono text-[13px] tabular-nums">
            <span className={signCls(netPnl)}>{netPnl !== null ? fmtPnl(netPnl) : '--'}</span>
            {nearest !== null ? (
              <span
                className={cn('text-[11px]', liqDistToneClass(liqTone(nearest.dist, nearest.state)))}
              >
                liq {liqDistanceLabel(nearest.dist, nearest.state)}
              </span>
            ) : null}
            <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
          </span>
        </Link>
      ) : null}

      <div className="border-t border-border/60">
        {(() => {
          const { listed, referenceOnly } = groupMarkets(markets.data ?? []);
          return (
            <>
              {listed.map((m) => (
                <MarketRow
                  key={m.symbol}
                  market={m}
                  dimmed={freshness !== 'LIVE'}
                  integrity={verdictFor(integrity.data, m.symbol)}
                />
              ))}
              {referenceOnly.length > 0 ? (
                <div data-testid="group-reference-only">
                  <div className="border-b border-border/60 bg-muted/30 px-4 py-2">
                    <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Reference only
                    </p>
                    <p className="mt-0.5 font-sans text-[11px] leading-snug text-muted-foreground">
                      Priced by the reference engine, not carried by the deployed clearing house. No
                      position can be opened against these.
                    </p>
                  </div>
                  {referenceOnly.map((m) => (
                    <MarketRow
                      key={m.symbol}
                      market={m}
                      dimmed={freshness !== 'LIVE'}
                      integrity={verdictFor(integrity.data, m.symbol)}
                    />
                  ))}
                </div>
              ) : null}
            </>
          );
        })()}
        {markets.isLoading ? (
          <div className="grid h-40 place-items-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : markets.isError && (markets.data?.length ?? 0) === 0 ? (
          // A failed read is not a slow read. Leaving the spinner up, or
          // leaving the page blank, both suggest markets are on their way.
          <div className="grid h-40 place-items-center px-6 text-center">
            <p
              data-testid="text-markets-unreachable"
              className="max-w-sm text-[13px] leading-relaxed text-muted-foreground"
            >
              {`${marketsFallbackText(true)}. The engine did not answer, so this list is empty rather than out of date.`}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
