import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { ChevronDown, ChevronRight, Loader2, Maximize2, X } from "lucide-react";
import { Link } from "wouter";
import {
  GetMarketCandlesInterval,
  getGetMarketCandlesQueryKey,
  getGetMarketStateQueryKey,
  useGetMarketCandles,
  useGetMarketState,
  type Market,
  type SentinelState,
} from "@midnat/api-client-react";
import type { ChainPositionView } from "@/lib/chain/positions";
import { CandleChart } from "@/components/candle-chart";
import { AnchorInline } from "@/components/anchor-stat";
import { FreshnessDot, StaleDim } from "@/components/freshness-dot";
import {
  IntegrityChip,
  useAssetIntegrity,
  verdictFor,
} from "@/components/intelligence/integrity";
import { railReadout } from "@/components/intelligence-row";
import { MarketPickerSheet } from "@/components/market-picker-sheet";
import { liqDistancePct } from "@/components/position-card";
import { PositionSheet } from "@/components/position-sheet";
import { RegimeChip, type Regime } from "@/components/regime-chip";
import { SideChip } from "@/components/side-chip";
import { TradeSheet } from "@/components/trade-sheet";
import { Button } from "@/components/ui/button";
import { useChainMarketStats } from "@/lib/chain/market-stats";
import { useChainPositionViews } from "@/lib/chain/positions";
import { intervalToSeconds } from "@/lib/chart-store";
import { marketsFallbackText } from "@/lib/feed-status";
import {
  fmtDurationShort,
  fmtLeverage,
  fmtPct,
  fmtPnl,
  fmtPrice,
  fmtUsdCompact,
  liqDistanceLabel,
  liqDistToneClass,
  liqTone,
  liqUrgency,
  signCls,
  sinceCashClosePct,
} from "@/lib/format";
import { useSession } from "@/lib/session";
import type { TicketDraft, TicketSide } from "@/lib/ticket-draft";
import { usePriceFlash } from "@/lib/use-price-flash";
import { useSheetBackClose } from "@/lib/use-sheet-back-close";
import { cn } from "@/lib/utils";

const INTERVALS = Object.values(GetMarketCandlesInterval);

interface TradeCompactProps {
  symbol: string;
  market: Market | undefined;
  markets: Market[];
  marketsUpdatedAt: number;
  marketsIsError: boolean;
  capReason?: string;
  draft: TicketDraft;
  setDraft: Dispatch<SetStateAction<TicketDraft>>;
  sentinel: SentinelState | undefined;
  onInspect: () => void;
  /** Hands a tapped position to the page's shared Inspector (§49). */
  onInspectPosition: (position: ChainPositionView) => void;
}

function InfoRow({
  label,
  children,
  testId,
}: {
  label: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-center justify-between">
      <dt className="font-sans text-xs text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className="font-mono text-[13px] tabular-nums">
        {children}
      </dd>
    </div>
  );
}

/**
 * Compact Trade home (DESIGN-MOBILE.md V2 §13). Trade IS the app on a
 * phone: picker in the header, chart as context, one tappable
 * intelligence line, inline Long/Short (first tap never executes -- the
 * sheet reviews), then the trader's own record and market facts. The
 * dock stays visible; this screen is a tab, not a detour.
 */
export function TradeCompact({
  symbol,
  market,
  markets,
  marketsUpdatedAt,
  marketsIsError,
  capReason,
  draft,
  setDraft,
  sentinel,
  onInspect,
  onInspectPosition,
}: TradeCompactProps) {
  const { address } = useSession();
  const [interval, setChartInterval] = useState<GetMarketCandlesInterval>(
    GetMarketCandlesInterval["5m"],
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [positionSheetOpen, setPositionSheetOpen] = useState(false);
  const [fsOpen, setFsOpen] = useState(false);
  // Hardware back leaves fullscreen before it leaves the page.
  const fsClose = useSheetBackClose(fsOpen, () => setFsOpen(false));

  // Signed integrity verdicts (shared ambient query key with the rest of the app).
  const integrity = useAssetIntegrity();

  const candlesParams = useMemo(
    () => ({ symbol, interval, limit: 300 }),
    [symbol, interval],
  );
  const candles = useGetMarketCandles(candlesParams, {
    query: {
      queryKey: getGetMarketCandlesQueryKey(candlesParams),
      refetchInterval: 2000,
      enabled: market !== undefined,
    },
  });
  const intervalSec = intervalToSeconds(interval);

  const marketState = useGetMarketState({
    query: { queryKey: getGetMarketStateQueryKey(), refetchInterval: 5000 },
  });

  // Funding and open interest are settlement facts: the contract owns them.
  const chainStats = useChainMarketStats(symbol);

  // Positions come from the chain, never the engine.
  const positionsView = useChainPositionViews(address);
  const positionsHere = positionsView.open.filter((p) => p.symbol === symbol);

  const flash = usePriceFlash(market?.markPrice);

  // Only honest when every leg on this market is priced; one unpriceable
  // position makes the strip total unavailable rather than undercounted.
  const netPnl = positionsHere.some((p) => p.unrealizedPnl === null)
    ? null
    : positionsHere.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0);
  // The leg that bites first on this market. Ranked by urgency rather than by
  // distance alone: a position already at the maintenance threshold has no
  // distance to compare, and dropping it would hide the only one that matters.
  const nearest = positionsHere.reduce<{
    dist: number | null;
    state: string;
  } | null>((held, p) => {
    const dist = liqDistancePct(p);
    const u = liqUrgency(dist, p.liquidationState);
    if (u === null) return held;
    const heldU = held === null ? null : liqUrgency(held.dist, held.state);
    return heldU === null || u < heldU ? { dist, state: p.liquidationState } : held;
  }, null);

  const openTicket = (side: TicketSide) => {
    setDraft((d) => ({ ...d, side }));
    setTradeOpen(true);
  };

  const halted = market?.state === "HALTED";
  // Never listed by the clearing house: no contract exists to take the
  // other side, so the actions must not be offered at all.
  const readout = market ? railReadout(market, sentinel) : null;

  const intervalChips = (size: "inline" | "overlay") => (
    <>
      {INTERVALS.map((iv) => (
        <button
          key={iv}
          type="button"
          data-testid={
            size === "inline"
              ? `button-interval-${iv}`
              : `button-fs-interval-${iv}`
          }
          aria-pressed={interval === iv}
          onClick={() => setChartInterval(iv)}
          className={cn(
            "hover-elevate rounded-md font-mono text-xs tabular-nums transition-colors",
            size === "inline" ? "h-10 px-3" : "h-9 px-2.5",
            interval === iv
              ? "bg-secondary text-foreground"
              : "text-muted-foreground",
          )}
        >
          {iv}
        </button>
      ))}
    </>
  );

  const chart = (
    <CandleChart
      candles={candles.data}
      symbol={symbol}
      interval={interval}
      intervalSec={intervalSec}
      mobile
      className="absolute inset-0"
    />
  );

  return (
    <div className="flex flex-1 flex-col" data-testid="view-trade-compact">
      {/* Instrument header: picker is the doorway, truth stays pinned.
          Sticky against <main>, the screen's scroll container. */}
      <div className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur-xl">
        <div className="flex items-center gap-1 px-2 pt-1.5">
          <button
            type="button"
            data-testid="button-symbol-switcher"
            onClick={() => setPickerOpen(true)}
            aria-label={`Change market, currently ${symbol}`}
            className="hover-elevate flex h-11 min-w-0 items-center gap-1.5 rounded-lg px-2"
          >
            <span className="font-sans text-base font-bold">{symbol}</span>
            {market ? (
              <span className="truncate font-sans text-xs text-muted-foreground">
                {market.name}
              </span>
            ) : null}
            <ChevronDown
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
          </button>
          {market &&
          marketState.data &&
          market.state !== marketState.data.regime ? (
            <span className="ml-auto shrink-0 pr-2">
              <RegimeChip
                regime={market.state as Regime}
                headline={marketState.data.headline}
                nextTransition={{
                  regime: marketState.data.nextTransition.regime as Regime,
                  at: marketState.data.nextTransition.at,
                }}
                testId="chip-market-state"
              />
            </span>
          ) : null}
        </div>

        {market ? (
          // The 1s freshness clock lives in this leaf, not in the screen:
          // the compact chart must not re-render once a second for a class.
          <StaleDim
            dataUpdatedAt={marketsUpdatedAt}
            isError={marketsIsError}
            testId="strip-market-stats"
            className="px-4 pb-2.5 transition-opacity duration-200"
          >
            <div className="flex items-baseline gap-2.5">
              <span
                key={flash.key}
                data-testid="text-mark-price"
                className={cn(
                  "-mx-1 rounded px-1 font-mono text-[26px] font-semibold leading-none tabular-nums",
                  flash.cls,
                )}
              >
                {fmtPrice(market.markPrice)}
              </span>
              <span
                data-testid="text-change-24h"
                className={cn(
                  "font-mono text-sm tabular-nums",
                  signCls(market.change24h),
                )}
              >
                {fmtPct(market.change24h)}
              </span>
            </div>
            <div className="mt-1.5 flex items-center gap-2.5 font-mono text-[11px] tabular-nums text-muted-foreground">
              <span data-testid="text-ref-price">
                ref{" "}
                {market.referencePrice !== null
                  ? fmtPrice(market.referencePrice)
                  : "--"}
                {market.referenceState !== "CURRENT" ? (
                  <span className="text-warn">
                    {" "}
                    ({market.referenceState.toLowerCase()})
                  </span>
                ) : null}
              </span>
              {/* The price a position is marked at, and its age. It trails the
                  live number above between on-chain posts, so it is shown
                  rather than left to look like a mismatch. */}
              <AnchorInline symbol={market.symbol} livePrice={market.markPrice} />
              {/* The officer's standing judgement on the truth layer behind
                  this price. Silent while CLEAR, so its appearance means
                  something changed under the market rather than in it. */}
              <IntegrityChip
                verdict={verdictFor(integrity.data, market.symbol)}
                testId="chip-integrity-strip"
              />
              <FreshnessDot
                dataUpdatedAt={marketsUpdatedAt}
                isError={marketsIsError}
                testId="status-strip-freshness"
              />
            </div>
          </StaleDim>
        ) : (
          <div
            data-testid="text-markets-fallback"
            className="px-4 pb-3 font-mono text-xs text-muted-foreground"
          >
            {marketsFallbackText(marketsIsError)}
          </div>
        )}
      </div>

      {/* Chart: context first, directly under the truth layer */}
      <div className="relative h-[clamp(240px,42dvh,420px)] shrink-0">
        {candles.isLoading ? (
          <div className="absolute inset-0 grid place-items-center">
            <Loader2
              className="size-5 animate-spin text-muted-foreground"
              aria-hidden
            />
          </div>
        ) : null}
        {chart}
      </div>

      {/* Timeframes + fullscreen, one row under the chart */}
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-t border-border/60 px-3">
        {intervalChips("inline")}
        <span className="ml-auto flex items-center gap-1.5">
          <FreshnessDot
            dataUpdatedAt={candles.dataUpdatedAt}
            isError={candles.isError}
            testId="status-chart-freshness"
          />
          <button
            type="button"
            data-testid="button-chart-fullscreen"
            aria-label="Fullscreen chart"
            onClick={() => setFsOpen(true)}
            className="hover-elevate grid size-11 place-items-center rounded-lg text-muted-foreground"
          >
            <Maximize2 className="size-4" aria-hidden />
          </button>
        </span>
      </div>

      {/* Intelligence: one tappable deterministic line (V2 §40) */}
      <button
        type="button"
        data-testid="row-intelligence"
        onClick={onInspect}
        className="hover-elevate flex min-h-11 w-full items-center gap-2.5 border-b border-border/60 px-4 text-left"
      >
        <span className="shrink-0 font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Intelligence
        </span>
        {readout ? (
          <>
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                readout.severity === "ALERT"
                  ? "bg-short"
                  : readout.severity === "WATCH"
                    ? "bg-warn"
                    : "bg-long",
              )}
            />
            <span
              data-testid="text-intelligence-conditions"
              className={cn(
                "min-w-0 flex-1 truncate text-[11px]",
                readout.severity === "ALERT"
                  ? "text-short"
                  : readout.severity === "WATCH"
                    ? "text-warn"
                    : "text-muted-foreground",
              )}
            >
              {readout.message}
            </span>
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
            loading {symbol} conditions
          </span>
        )}
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      </button>

      {/* Primary actions inline: the screen scrolls, the actions belong to
          the composition. First tap opens the ticket sheet -- it reviews,
          it never executes. */}
      {halted ? (
        <p className="mx-3 mt-3 rounded-md border border-short/25 bg-short/10 px-3 py-1.5 text-center font-sans text-[11px] leading-snug text-short">
          Trading halted {"\u00b7"} new positions unavailable
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-3 px-3 pt-3">
        <Button
          data-testid="button-mobile-long"
          className="h-[52px] rounded-lg bg-long text-base font-semibold text-long-foreground hover:bg-long"
          onClick={() => openTicket("LONG")}
        >
          Long / Buy
        </Button>
        <Button
          data-testid="button-mobile-short"
          className="h-[52px] rounded-lg bg-short text-base font-semibold text-short-foreground hover:bg-short"
          onClick={() => openTicket("SHORT")}
        >
          Short / Sell
        </Button>
      </div>

      {/* The trader's own record, right under the actions */}
      {positionsHere.length > 0 ? (
        <button
          type="button"
          data-testid="button-position-strip"
          onClick={() => setPositionSheetOpen(true)}
          className="hover-elevate mx-3 mt-3 flex h-12 items-center justify-between rounded-lg border bg-card px-3"
        >
          <span className="flex items-center gap-2 font-sans text-[13px] font-medium">
            {positionsHere.length > 1 ? (
              `${positionsHere.length} positions`
            ) : (
              <>
                <SideChip side={positionsHere[0]!.side} />
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  {fmtLeverage(positionsHere[0]!.leverage)}
                </span>
              </>
            )}
          </span>
          <span className="flex items-center gap-3 font-mono text-[13px] tabular-nums">
            <span data-testid="text-strip-pnl" className={signCls(netPnl)}>
              {netPnl !== null ? fmtPnl(netPnl) : "--"}
            </span>
            {nearest !== null ? (
              <span
                className={cn(
                  "text-[11px]",
                  liqDistToneClass(liqTone(nearest.dist, nearest.state)),
                )}
              >
                liq {liqDistanceLabel(nearest.dist, nearest.state)}
              </span>
            ) : null}
            <ChevronRight
              className="size-4 text-muted-foreground"
              aria-hidden
            />
          </span>
        </button>
      ) : null}

      {/* Market facts: the numbers the desktop strip carries */}
      {market ? (
        <div
          className="mx-3 mt-3 rounded-lg border bg-card p-3"
          data-testid="card-market-info"
        >
          <dl className="space-y-2">
            {/* Context layer first: the stock perp story (DESIGN-MOBILE.md §4.4) */}
            <InfoRow label="Underlying market" testId="text-underlying">
              {marketState.data ? (
                <>
                  {marketState.data.underlying.state === "OPEN"
                    ? "Open"
                    : "Closed"}
                  <span className="text-muted-foreground">
                    {" \u00b7 "}
                    {marketState.data.underlying.state === "OPEN"
                      ? "closes"
                      : "opens"}{" "}
                    in {fmtDurationShort(marketState.data.underlying.changesAt)}
                  </span>
                </>
              ) : (
                "--"
              )}
            </InfoRow>
            <InfoRow label="Since cash close" testId="text-cash-close">
              {market.cashClose !== null ? (
                <>
                  <span className="text-muted-foreground">
                    {fmtPrice(market.cashClose)}
                  </span>{" "}
                  <span
                    className={signCls(
                      market.markPrice !== null
                        ? sinceCashClosePct(market.markPrice, market.cashClose)
                        : null,
                    )}
                  >
                    {market.markPrice !== null
                      ? fmtPct(sinceCashClosePct(market.markPrice, market.cashClose))
                      : "--"}
                  </span>
                </>
              ) : (
                "--"
              )}
            </InfoRow>
            <InfoRow label="Funding / 1h" testId="text-funding">
              {chainStats.fundingPctHourly !== null ? (
                <span className={signCls(chainStats.fundingPctHourly)}>
                  {fmtPct(chainStats.fundingPctHourly, { digits: 4 })}
                </span>
              ) : (
                "--"
              )}
            </InfoRow>
            <InfoRow label="OI long / short" testId="text-open-interest">
              {chainStats.oiLongUsd !== null &&
              chainStats.oiShortUsd !== null ? (
                <>
                  <span className="text-long">
                    {fmtUsdCompact(chainStats.oiLongUsd)}
                  </span>
                  <span className="text-muted-foreground"> / </span>
                  <span className="text-short">
                    {fmtUsdCompact(chainStats.oiShortUsd)}
                  </span>
                </>
              ) : (
                "--"
              )}
            </InfoRow>
            <InfoRow label="24h volume" testId="text-volume">
              {/* Null until the chain replay covers the window: a dash says
                  "not known yet", where $0 would claim nobody traded. */}
              {market.volume24h === null ? "--" : fmtUsdCompact(market.volume24h)}
            </InfoRow>
            <InfoRow label="Max leverage" testId="text-max-leverage">
              {market.canOpen ? (
                <>{Math.max(1, Math.floor(market.maxLeverage))}x now </>
              ) : (
                // A blocked market must never imply "1x is executable"; the
                // cap-reason line right below carries the WHY.
                <span className="text-warn">paused </span>
              )}
              <span className="text-muted-foreground">
                {"\u00b7"} {Math.max(1, Math.floor(market.maxLeverageLive))}x
                live ceiling
              </span>
            </InfoRow>
          </dl>
          {capReason ? (
            <p
              data-testid="text-cap-reason"
              className="mt-2.5 border-t border-border/60 pt-2.5 font-sans text-[11px] leading-snug text-muted-foreground"
            >
              {capReason}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="h-4 shrink-0" aria-hidden />

      {/* Fullscreen chart: same state, same data, more pixels */}
      {fsOpen ? (
        <div
          className="fixed inset-0 z-[60] flex h-viewport flex-col bg-background"
          data-testid="overlay-chart-fullscreen"
        >
          <div className="flex h-12 shrink-0 items-center gap-2.5 border-b px-3">
            <span className="font-sans text-sm font-bold">{symbol}</span>
            {market ? (
              <>
                <span className="font-mono text-sm font-semibold tabular-nums">
                  {fmtPrice(market.markPrice)}
                </span>
                <span
                  className={cn(
                    "font-mono text-xs tabular-nums",
                    signCls(market.change24h),
                  )}
                >
                  {fmtPct(market.change24h)}
                </span>
              </>
            ) : null}
            <button
              type="button"
              data-testid="button-fullscreen-exit"
              aria-label="Exit fullscreen"
              onClick={() => fsClose()}
              className="hover-elevate ml-auto grid size-11 place-items-center rounded-lg text-muted-foreground"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/60 px-3">
            {intervalChips("overlay")}
          </div>
          <div className="relative min-h-0 flex-1">{chart}</div>
        </div>
      ) : null}

      {market ? (
        <TradeSheet
          open={tradeOpen}
          onOpenChange={setTradeOpen}
          market={market}
          capReason={capReason}
          draft={draft}
          setDraft={setDraft}
        />
      ) : null}
      <PositionSheet
        open={positionSheetOpen && positionsHere.length > 0}
        onOpenChange={setPositionSheetOpen}
        positions={positionsHere}
        title={`${symbol} position${positionsHere.length > 1 ? "s" : ""}`}
        onAskPosition={onInspectPosition}
      />
      <MarketPickerSheet
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        markets={markets}
        currentSymbol={symbol}
      />
    </div>
  );
}
