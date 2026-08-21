import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useLocation, useParams } from "wouter";
import {
  type AskOrderDraft,
  GetMarketCandlesInterval,
  getGetAiDeskQueryKey,
  getGetMarketCandlesQueryKey,
  getGetMarketStateQueryKey,
  getGetReferenceHealthQueryKey,
  getListMarketsQueryKey,
  useGetAiDesk,
  useGetMarketCandles,
  useGetMarketState,
  useGetReferenceHealth,
  useListMarkets,
} from "@midnat/api-client-react";
import {
  CandleChart,
  type ChartPositionLine,
} from "@/components/candle-chart";
import { AnchorStat } from "@/components/anchor-stat";
import { ChartScaleMenu } from "@/components/chart-scale-menu";
import { ChartToolbar } from "@/components/chart-toolbar";
import { FreshnessDot, StaleDim, staleAfterPoll } from "@/components/freshness-dot";
import {
  IntelligenceInspector,
  type InspectorTab,
} from "@/components/intelligence-inspector";
import {
  severityCls,
  useAssetIntegrity,
  verdictFor,
} from "@/components/intelligence/integrity";
import { IntelligenceRow } from "@/components/intelligence-row";
import { OrderTicket } from "@/components/order-ticket";
import {
  resolveTradeSymbol,
  tradableMarkets,
  unlistedRedirectMessage,
} from "@/lib/market-listing";
import { marketsFallbackText } from "@/lib/feed-status";
import { settledCount, useSettledHistory } from "@/lib/settled-history";
import { PositionsTable } from "@/components/positions-table";
import { ORDER_RESTING } from "@midnat/protocol-client";
import { OpenOrdersView } from "@/components/orders-view";
import { SettledHistoryView } from "@/components/settled-history";
import { ReferenceStat } from "@/components/reference-stat";
import { RegimeChip, type Regime } from "@/components/regime-chip";
import { TradeCompact } from "@/components/trade-compact";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  fmtDurationShort,
  fmtPct,
  fmtPrice,
  fmtUsd,
  fmtUsdCompact,
  liqReadout,
  signCls,
  sinceCashClosePct,
} from "@/lib/format";
import {
  intervalToSeconds,
  loadChartPrefs,
  loadDrawings,
  loadTerminalTab,
  newDrawingId,
  saveChartPrefs,
  saveDrawings,
  saveTerminalTab,
  type ChartPrefs,
  type ChartTool,
  type SymbolDrawings,
  type TerminalTab,
} from "@/lib/chart-store";
import { useChainMarketStats } from "@/lib/chain/market-stats";
import { CHAIN_POLL_MS, chainKeys, useChainPositions, useChainOrders } from "@/lib/chain/queries";
import { useChainPositionViews } from "@/lib/chain/positions";
import { registerIntelligenceDoor } from "@/lib/intelligence-door";
import { useSession } from "@/lib/session";
import {
  DEFAULT_TICKET_DRAFT,
  parseTicketDraft,
  type TicketDraft,
  type TicketSide,
} from "@/lib/ticket-draft";
import { OrderIntelProvider } from "@/lib/use-order-intelligence";
import { usePriceFlash } from "@/lib/use-price-flash";
import { useWindowClass } from "@/lib/use-window-class";
import { cn } from "@/lib/utils";

const INTERVALS = Object.values(GetMarketCandlesInterval);

/**
 * The trade terminal's Inspector contexts (V3 §9). One surface, four
 * subjects: the market, the ticket being written, the reference feed behind
 * both, and the proof layer under all of it.
 */
const TRADE_TABS = [
  "MARKET",
  "ORDER",
  "REFERENCE",
  "VERIFY",
] as const satisfies readonly InspectorTab[];

/**
 * While a position is the active subject it REPLACES the ticket in the
 * strip: you are managing something already open, not writing a new order.
 * Leaving POSITION clears the subject and the ticket tab comes back, so the
 * strip never grows to five and never overflows a 320px phone (§48).
 */
const TRADE_TABS_POSITION = [
  "MARKET",
  "POSITION",
  "REFERENCE",
  "VERIFY",
] as const satisfies readonly InspectorTab[];

function StripStat({
  label,
  children,
  testId,
}: {
  label: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex shrink-0 flex-col justify-center gap-0.5">
      <span className="font-sans text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
        {label}
      </span>
      <span
        data-testid={testId}
        className="font-mono text-[13px] leading-none tabular-nums"
      >
        {children}
      </span>
    </div>
  );
}

export default function Trade() {
  const params = useParams<{ symbol?: string }>();
  const [, navigate] = useLocation();
  const { address } = useSession();
  const symbol = (params.symbol ?? "NVDA").toUpperCase();
  const [interval, setChartInterval] = useState<GetMarketCandlesInterval>(
    () => {
      const saved = loadChartPrefs().interval;
      return (INTERVALS as string[]).includes(saved)
        ? (saved as GetMarketCandlesInterval)
        : GetMarketCandlesInterval["5m"];
    },
  );
  const [tab, setTab] = useState<TerminalTab>(loadTerminalTab);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("MARKET");
  // Bumped only when the caller wants the caret in the composer (the orb,
  // §44). Card and rail doors open the Inspector to be READ first.
  const [composerFocusNonce, setComposerFocusNonce] = useState<number>();
  const [inspectId, setInspectId] = useState<number | null>(null);
  const wc = useWindowClass();

  const openInspector = useCallback(
    (tab: InspectorTab, opts?: { focusComposer?: boolean }) => {
      setInspectorTab(tab);
      setInspectorOpen(true);
      if (opts?.focusComposer) setComposerFocusNonce(Date.now());
      if (tab !== "POSITION") setInspectId(null);
    },
    [],
  );

  const inspectPosition = useCallback((position: { id: number }) => {
    setInspectId(position.id);
    setInspectorTab("POSITION");
    setInspectorOpen(true);
  }, []);

  /** Leaving POSITION drops the subject, which restores the ORDER tab. */
  /**
   * Stable identity, deliberately (§19).
   *
   * This was an inline arrow at the OrderIntelProvider call site, so it was a
   * new function on every render of this page -- and this page re-renders
   * roughly twice a second off the 2s markets poll. That identity change was
   * a dep of the provider's context memo, so the memo was invalidated on
   * every tick and EVERY useOrderIntel() consumer re-rendered: the order card
   * and the whole Inspector frame included. The age tick was never the
   * culprit; an unstable callback was.
   */
  const inspectOrder = useCallback(
    (opts?: { focusComposer?: boolean }) => openInspector("ORDER", opts),
    [openInspector],
  );

  const changeInspectorTab = useCallback((tab: InspectorTab) => {
    setInspectorTab(tab);
    if (tab !== "POSITION") setInspectId(null);
  }, []);

  // Ticket draft is hoisted here (DESIGN-MOBILE.md §7) so the desktop aside
  // and the mobile trade sheet share one brain and drafts survive sheet
  // dismissal, rotation, and window class changes.
  const [draft, setDraft] = useState<TicketDraft>(DEFAULT_TICKET_DRAFT);

  // Terminal workspace (chart tools upgrade): persisted prefs, per market
  // annotations, and the active drawing tool. Chart tools never execute
  // anything; they write into the ticket draft or localStorage only.
  const [prefs, setPrefs] = useState<ChartPrefs>(loadChartPrefs);
  const [drawings, setDrawings] = useState<SymbolDrawings>(() =>
    loadDrawings(symbol),
  );
  const [activeTool, setActiveTool] = useState<ChartTool | null>(null);

  const patchPrefs = (patch: Partial<ChartPrefs>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...patch };
      saveChartPrefs(next);
      return next;
    });
  };
  const mutateDrawings = (fn: (d: SymbolDrawings) => SymbolDrawings) => {
    setDrawings((cur) => {
      const next = fn(cur);
      saveDrawings(symbol, next);
      return next;
    });
  };
  const selectTab = (t: TerminalTab) => {
    setTab(t);
    saveTerminalTab(t);
  };
  /**
   * V3 §35-§36: an Ask draft may populate the ticket and nothing else. The
   * Inspector re-reads policy before calling this, so by here the numbers
   * are already reconciled with the live cap.
   */
  const applyAskDraft = useCallback((d: AskOrderDraft) => {
    setDraft((cur) => ({
      ...cur,
      symbol: d.symbol,
      side: d.side,
      leverage: d.leverage,
      collateralStr: String(d.collateralUsd),
      orderType: d.orderType,
      limitStr:
        d.orderType === "LIMIT" && d.limitPrice !== undefined
          ? d.limitPrice.toFixed(2)
          : cur.limitStr,
    }));
  }, []);

  const prefillLimit = (side: TicketSide, price: number) => {
    setDraft((d) => ({
      ...d,
      orderType: "LIMIT",
      side,
      limitStr: price.toFixed(2),
      symbol,
    }));
  };

  useEffect(() => {
    setDrawings(loadDrawings(symbol));
    setActiveTool(null);
  }, [symbol]);

  // The orb opens THIS page's Inspector (§43-§44). Context is inferred from
  // what the trader is actually doing: a complete ticket makes the order the
  // subject, otherwise the market is.
  //
  // Inference reads through a ref rather than sitting in the dependency
  // array: `ticketReady` flips whenever the draft becomes valid, and
  // re-registering the door would unregister it for a beat, unmounting the
  // orb -- which drops the browser's focus anchor mid-session.
  const ticketReady = parseTicketDraft(draft).valid;
  const doorRef = useRef({ ticketReady, openInspector });
  doorRef.current = { ticketReady, openInspector };
  useEffect(
    () =>
      registerIntelligenceDoor({
        symbol,
        open: (mode) => {
          const { ticketReady: ready, openInspector: openIt } = doorRef.current;
          openIt(mode ?? (ready ? "ORDER" : "MARKET"), { focusComposer: true });
        },
      }),
    [symbol],
  );

  const markets = useListMarkets({
    query: { queryKey: getListMarketsQueryKey(), refetchInterval: 2000 },
  });
  const market = markets.data?.find((m) => m.symbol === symbol);
  const tradeHeading = `Trade ${market?.name ?? symbol} perpetual market`;

  // The engine prices more symbols than the clearing house carries, and only
  // the clearing house decides what can be traded. The Trade terminal's
  // universe is therefore the listed set and nothing else, derived from the
  // API's own `chainListed` rather than from any list kept here.
  const allMarkets = markets.data ?? [];
  const switcherListed = tradableMarkets(allMarkets);

  // A deep link to a symbol the clearing house does not carry (/trade/MSFT)
  // lands on a market that can actually be traded -- and says so. Moving the
  // reader without a word reads as the request being ignored, when the real
  // reason is a venue fact they cannot see from the URL.
  const resolution = resolveTradeSymbol(allMarkets, symbol);
  const redirectTo = resolution.kind === "REDIRECT" ? resolution.to : null;
  const redirectNotice =
    resolution.kind === "REDIRECT"
      ? unlistedRedirectMessage(
          resolution.requested,
          resolution.reason,
          resolution.to.startsWith("/trade/")
            ? resolution.to.slice("/trade/".length)
            : null,
        )
      : null;
  const redirectKey = resolution.kind === "REDIRECT" ? resolution.requested : null;
  useEffect(() => {
    if (!redirectTo) return;
    navigate(redirectTo, { replace: true });
    if (redirectNotice && redirectKey) {
      // Keyed by the symbol asked for, so a re-render cannot stack copies of
      // the same explanation.
      toast(redirectNotice, { id: `unlisted-${redirectKey}`, duration: 8000 });
    }
  }, [redirectTo, redirectNotice, redirectKey, navigate]);

  const switcherRow = (m: (typeof allMarkets)[number]) => (
    <button
      key={m.symbol}
      type="button"
      data-testid={`button-market-${m.symbol}`}
      onClick={() => {
        setSwitcherOpen(false);
        navigate(`/trade/${m.symbol}`);
      }}
      className={cn(
        "hover-elevate flex h-11 w-full items-center justify-between rounded-md px-2.5",
        m.symbol === symbol && "toggle-elevate toggle-elevated",
      )}
    >
      <span className="flex flex-col items-start">
        <span className="flex items-center gap-1.5 font-sans text-[13px] font-semibold leading-tight">
          {m.symbol}
          {/* Reference freshness at a glance, per market */}
          <span
            aria-hidden
            className={cn(
              "size-1.5 rounded-full",
              m.referenceState === "CURRENT"
                ? "bg-long"
                : m.referenceState === "STALE"
                  ? "bg-warn"
                  : "bg-short",
            )}
          />
        </span>
        <span className="font-sans text-[11px] leading-tight text-muted-foreground">
          {m.name}
        </span>
      </span>
      <span className="flex flex-col items-end font-mono tabular-nums">
        <span className="text-[13px] leading-tight">{fmtPrice(m.markPrice)}</span>
        <span className={cn("text-[11px] leading-tight", signCls(m.change24h))}>
          {fmtPct(m.change24h)}
        </span>
      </span>
    </button>
  );

  const candlesParams = useMemo(
    () => ({ symbol, interval, limit: 300 }),
    [symbol, interval],
  );
  const candles = useGetMarketCandles(candlesParams, {
    query: {
      queryKey: getGetMarketCandlesQueryKey(candlesParams),
      refetchInterval: 2000,
      // TradeCompact owns its own candles query on compact windows.
      enabled: market !== undefined && wc !== "compact",
    },
  });

  const marketState = useGetMarketState({
    query: { queryKey: getGetMarketStateQueryKey(), refetchInterval: 5000 },
  });
  // Funding and open interest are settlement facts: the contract owns them.
  const chainStats = useChainMarketStats(symbol);
  const capReason = marketState.data?.leverageCaps.find(
    (c) => c.symbol === symbol,
  )?.reason;

  // Desk interpretation feeds the Inspector's MARKET tab only. The thin rail
  // under the strip is deterministic and never waits on the model (V2 §39).
  const desk = useGetAiDesk({
    query: { queryKey: getGetAiDeskQueryKey(), refetchInterval: 30_000 },
  });
  const deskAssessment =
    desk.data && desk.data.updatedAt !== 0
      ? desk.data.assessments.find((a) => a.symbol === symbol)
      : undefined;

  // Sentinel truth for the rail and the order intelligence conditions key;
  // one reference-health poll serves the whole page.
  const health = useGetReferenceHealth({
    query: {
      queryKey: getGetReferenceHealthQueryKey(),
      refetchInterval: 10_000,
    },
  });
  const sentinel = health.data?.sentinel;

  // Signed asset integrity verdict for this market (shared ambient query).
  const integrity = useAssetIntegrity();
  const integrityVerdict = verdictFor(integrity.data, symbol);

  // Positions come from the chain, never the engine. The freshness dot reads
  // the same underlying query's metadata (React Query dedupes the key).
  const positionsView = useChainPositionViews(address);
  const positionsMeta = useChainPositions(address);
  const ordersMeta = useChainOrders(address);
  // Resting only. A retired order is history, and its reservation is already
  // back in the trader's free balance.
  const orders = (ordersMeta.data ?? []).filter(
    (o) => o.status === ORDER_RESTING,
  );
  // The record of what is already settled. Same canonical state Portfolio
  // renders, so this tab can never claim history is unavailable while the
  // Portfolio page is listing the very same closed positions.
  const settledHistory = useSettledHistory(address);
  const settledTradeCount = settledCount(settledHistory);
  const openPositions = positionsView.open;
  // Re-read from live data every poll: a stored object would freeze the mark
  // price at the moment the trader tapped.
  const inspectorPosition = positionsView.positions.find(
    (p) => p.id === inspectId,
  );
  // A position can vanish mid-read (liquidated, closed from another tab).
  // The tab must survive that: dropping it while it is selected leaves the
  // tablist pointing at a tab that no longer exists. POSITION mode says the
  // position is gone; it does not disappear out from under the reader.
  const showPositionTab =
    inspectorPosition !== undefined || inspectorTab === "POSITION";

  const qc = useQueryClient();

  // Chart truth lines: open positions on this market. Resting limit orders do
  // exist on the clearing house and are deliberately not drawn here: a resting
  // bound is a price the trader chose, not a position the protocol is carrying,
  // and mixing the two on one chart makes an intention look like exposure. The
  // Orders tab is where a resting order is answerable. Keyed memo so the polls do not hand the
  // chart new-but-identical arrays (its effect would tear down and recreate
  // every line each poll).
  const posLineKey = openPositions
    .filter((p) => p.symbol === symbol)
    .map(
      (p) =>
        `${p.id}:${p.side}:${p.entryPrice}:${p.liquidationState}:${liqReadout(p).price ?? "none"}:${p.leverage}`,
    )
    .join("|");
  const chartPositionLines = useMemo<ChartPositionLine[]>(
    () =>
      openPositions
        .filter((p) => p.symbol === symbol)
        // A position with no price threshold has no liquidation line to draw.
        // The price comes from the same readout the text surfaces use, never
        // from the raw nullable field: a payload carrying a number beside a
        // degenerate state must draw nothing, not a line at that number.
        .flatMap((p) => {
          const liq = liqReadout(p).price;
          return liq === null
            ? []
            : [
                {
                  id: p.id,
                  side: p.side,
                  entry: p.entryPrice,
                  liq,
                  leverage: p.leverage,
                },
              ];
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [posLineKey],
  );

  const flash = usePriceFlash(market?.markPrice);

  // The redirect above commits in an effect, which runs after this render.
  // Nothing that invites an action against an unlisted market may paint in
  // that frame, so the terminal waits instead of rendering a ticket it is
  // about to navigate away from.
  if (redirectTo) {
    return (
      <div
        data-testid="view-trade-redirecting"
        className="flex flex-1 items-center justify-center p-8"
      >
        <p className="font-sans text-sm text-muted-foreground">
          Opening a listed market...
        </p>
      </div>
    );
  }

  // COMPACT (<768px): task oriented Market Detail (DESIGN-MOBILE.md §7).
  // All hooks above run regardless of window class, so crossing the
  // boundary never violates hook order; shared query keys dedupe fetches.
  if (wc === "compact") {
    return (
      <OrderIntelProvider
        symbol={symbol}
        market={market}
        sentinel={sentinel}
        draft={draft}
        onInspectOrder={inspectOrder}
      >
        <h1 className="sr-only">{tradeHeading}</h1>
        <TradeCompact
          symbol={symbol}
          market={market}
          markets={markets.data ?? []}
          marketsUpdatedAt={markets.dataUpdatedAt}
          marketsIsError={markets.isError}
          capReason={capReason}
          draft={draft}
          setDraft={setDraft}
          sentinel={sentinel}
          onInspect={() => openInspector("MARKET")}
          onInspectPosition={inspectPosition}
        />
        {/* Compact has no rail; the ticket card is the door into the
            Inspector, so the sheet must exist on this branch too. */}
        <IntelligenceInspector
          deskFailed={desk.isError}
          open={inspectorOpen}
          onOpenChange={setInspectorOpen}
          tab={inspectorTab}
          onTabChange={changeInspectorTab}
          tabs={showPositionTab ? TRADE_TABS_POSITION : TRADE_TABS}
          position={inspectorPosition}
          positionId={inspectId ?? undefined}
          symbol={symbol}
          market={market}
          desk={desk.data}
          assessment={deskAssessment}
          report={marketState.data}
          capReason={capReason}
          sentinel={sentinel}
          onApplyTicket={applyAskDraft}
          composerFocusNonce={composerFocusNonce}
        />
      </OrderIntelProvider>
    );
  }

  return (
    // Desktop terminal geometry (directive P0.1): a rigid grid bound to the
    // viewport. Rows: strip 3.5rem, intelligence rail 1.75rem, chart+ticket
    // takes the remainder via minmax(0,1fr) so no child's min-content can
    // stretch it, tables 11rem. Nothing inside can resize the terminal.
    <OrderIntelProvider
      symbol={symbol}
      market={market}
      sentinel={sentinel}
      draft={draft}
      onInspectOrder={inspectOrder}
    >
      <div className="flex flex-1 flex-col lg:terminal-viewport lg:grid lg:flex-none lg:grid-cols-[minmax(0,1fr)_340px] lg:grid-rows-[3.5rem_1.75rem_minmax(0,1fr)_11rem] lg:overflow-hidden">
          <h1 className="sr-only">{tradeHeading}</h1>
        {/* Instrument strip: the price truth layer, always next to the regime */}
        <div className="flex shrink-0 items-center gap-5 overflow-x-auto whitespace-nowrap border-b bg-surface/55 backdrop-blur-xl px-4 py-2.5 lg:col-span-2 lg:h-14 lg:px-5 lg:py-0">
          <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="button-symbol-switcher"
                className="hover-elevate flex shrink-0 items-center gap-2 rounded-lg px-2 py-1.5"
              >
                <span className="font-sans text-base font-bold">{symbol}</span>
                {market ? (
                  <span className="hidden font-sans text-xs text-muted-foreground xl:inline">
                    {market.name}
                  </span>
                ) : null}
                <ChevronDown
                  className="size-3.5 text-muted-foreground"
                  aria-hidden
                />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80 p-1">
              {switcherListed.map(switcherRow)}
            </PopoverContent>
          </Popover>

          {market ? (
            // Staleness is visible (DESIGN.md law 6): dim the price truth layer
            // whenever the feed is older than 6s or erroring. StaleDim owns the
            // 1s clock so the chart is not re-rendered once a second for it.
            <StaleDim
              dataUpdatedAt={markets.dataUpdatedAt}
              isError={markets.isError}
              testId="strip-market-stats"
              className="flex min-w-0 flex-1 items-center gap-5 transition-opacity duration-200"
            >
              {/* Two prices sit side by side here, and both are named. The
                  big one is the engine's live price, which the chart draws.
                  Anchor is the signed report the clearing house prices
                  positions against. Unlabelled, the gap between them reads as
                  a fault; labelled, it reads as the system it is. */}
              <div className="flex shrink-0 flex-col justify-center gap-0.5">
                <span className="font-sans text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
                  Live
                </span>
                <span
                  key={flash.key}
                  data-testid="text-mark-price"
                  className={cn(
                    "-mx-1 rounded px-1 font-mono text-lg font-semibold leading-none tabular-nums",
                    flash.cls,
                  )}
                >
                  {fmtPrice(market.markPrice)}
                </span>
              </div>

              <ReferenceStat market={market} />
              <AnchorStat symbol={market.symbol} livePrice={market.markPrice} />
              {/* Asset integrity: the officer's verdict on the truth layer
                  under this price. It reserves no space while CLEAR, so the
                  strip does not carry a permanent reassurance badge. */}
              {integrityVerdict && integrityVerdict.severity !== "CLEAR" ? (
                <StripStat label="Integrity" testId="text-integrity-strip">
                  <span
                    className={severityCls(integrityVerdict.severity)}
                    data-severity={integrityVerdict.severity}
                    title={integrityVerdict.finding}
                  >
                    {integrityVerdict.severity}
                  </span>
                </StripStat>
              ) : null}
              <StripStat label="24h" testId="text-change-24h">
                <span className={signCls(market.change24h)}>
                  {fmtPct(market.change24h)}
                </span>
              </StripStat>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="Funding rate explanation"
                    className="shrink-0 cursor-default text-left"
                  >
                    <StripStat label="Funding / 1h" testId="text-funding">
                      {chainStats.fundingPctHourly !== null ? (
                        <span className={signCls(chainStats.fundingPctHourly)}>
                          {fmtPct(chainStats.fundingPctHourly, { digits: 4 })}
                        </span>
                      ) : (
                        "--"
                      )}
                    </StripStat>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-[220px]">
                  <p className="text-xs leading-snug">
                    The rate the clearing house charges, per hour. Positive:
                    longs pay, shorts receive. It settles against the vault,
                    which stands on the other side of every position.
                  </p>
                </TooltipContent>
              </Tooltip>
              <StripStat label="OI long / short" testId="text-open-interest">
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
              </StripStat>
              <StripStat label="24h volume" testId="text-volume">
                {/* Null until the chain replay covers the window: a dash says
                    "not known yet", where $0 would claim nobody traded. */}
                {market.volume24h === null ? "--" : fmtUsdCompact(market.volume24h)}
              </StripStat>

              {/* Context layer (DESIGN.md §12): the stock perp story. Hidden
                below 1180px where the strip runs out of room; compact and
                medium carry the same facts in the market info card. */}
              {marketState.data ? (
                <div className="hidden shrink-0 items-center gap-5 min-[1180px]:flex">
                  <StripStat label="Underlying" testId="text-underlying">
                    {marketState.data.underlying.state === "OPEN"
                      ? "Open"
                      : "Closed"}
                    <span className="text-muted-foreground">
                      {" \u00b7 "}
                      {marketState.data.underlying.state === "OPEN"
                        ? "closes"
                        : "opens"}{" "}
                      {fmtDurationShort(marketState.data.underlying.changesAt)}
                    </span>
                  </StripStat>
                  {market.cashClose !== null && market.markPrice !== null ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label="Move since cash close explanation"
                          className="shrink-0 cursor-default text-left"
                        >
                          <StripStat
                            label="Since cash close"
                            testId="text-since-close"
                          >
                            <span className="text-muted-foreground">
                              {fmtPrice(market.cashClose)}
                            </span>{" "}
                            <span
                              className={signCls(
                                sinceCashClosePct(
                                  market.markPrice,
                                  market.cashClose,
                                ),
                              )}
                            >
                              {fmtPct(
                                sinceCashClosePct(
                                  market.markPrice,
                                  market.cashClose,
                                ),
                              )}
                            </span>
                          </StripStat>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom" className="max-w-[240px]">
                        <p className="text-xs leading-snug">
                          Last cash-session reference:{" "}
                          {fmtPrice(market.cashClose)}, the final validated
                          print MIDNAT observed before the US session closed
                          (not an official auction close). The perp has moved{" "}
                          {fmtPct(
                            sinceCashClosePct(
                              market.markPrice,
                              market.cashClose,
                            ),
                          )}{" "}
                          since.
                        </p>
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    // Engine history does not cover the last completed session
                    // yet; say so instead of inventing a reference price.
                    <StripStat
                      label="Since cash close"
                      testId="text-since-close"
                    >
                      <span className="text-muted-foreground">--</span>
                    </StripStat>
                  )}
                </div>
              ) : null}

              {marketState.data && market.state !== marketState.data.regime ? (
                // Only surfaces when this market diverges from the global regime
                // (e.g. a per-market halt). The nav chip carries the global state.
                <div className="ml-auto shrink-0">
                  <RegimeChip
                    regime={market.state as Regime}
                    headline={marketState.data.headline}
                    nextTransition={{
                      regime: marketState.data.nextTransition.regime as Regime,
                      at: marketState.data.nextTransition.at,
                    }}
                    testId="chip-market-state"
                  />
                </div>
              ) : null}
            </StaleDim>
          ) : (
            <span
              data-testid="text-markets-fallback"
              className="font-mono text-xs text-muted-foreground"
            >
              {marketsFallbackText(markets.isError)}
            </span>
          )}
        </div>

        {/* Thin deterministic conditions rail; the AI never resizes the
          terminal (P0.3). The desk's words live in the Inspector. */}
        <div className="lg:col-span-2 lg:min-h-0">
          <IntelligenceRow
            symbol={symbol}
            market={market}
            sentinel={sentinel}
            onInspect={() => openInspector("MARKET")}
          />
        </div>
        <IntelligenceInspector
          deskFailed={desk.isError}
          open={inspectorOpen}
          onOpenChange={setInspectorOpen}
          tab={inspectorTab}
          onTabChange={changeInspectorTab}
          tabs={showPositionTab ? TRADE_TABS_POSITION : TRADE_TABS}
          position={inspectorPosition}
          positionId={inspectId ?? undefined}
          symbol={symbol}
          market={market}
          desk={desk.data}
          assessment={deskAssessment}
          report={marketState.data}
          capReason={capReason}
          sentinel={sentinel}
          onApplyTicket={applyAskDraft}
          composerFocusNonce={composerFocusNonce}
        />

        {/* Chart + ticket */}
        {/* At lg this wrapper dissolves (contents) so chart and rail place
          directly into the root grid: chart left, rail spanning rows 3-4. */}
        <div className="flex min-h-0 flex-1 flex-col lg:contents">
          <section className="flex min-h-[420px] min-w-0 flex-1 flex-col lg:col-start-1 lg:row-start-3 lg:min-h-0 lg:overflow-hidden">
            <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 px-3">
              {INTERVALS.map((iv) => (
                <button
                  key={iv}
                  type="button"
                  data-testid={`button-interval-${iv}`}
                  aria-pressed={interval === iv}
                  onClick={() => {
                    setChartInterval(iv);
                    patchPrefs({ interval: iv });
                  }}
                  className={cn(
                    "hover-elevate h-6 rounded px-2 font-mono text-[11px] tabular-nums transition-colors",
                    interval === iv
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {iv}
                </button>
              ))}
              <div
                className="mx-1.5 h-4 w-px shrink-0 bg-border/70"
                aria-hidden
              />
              <ChartToolbar
                activeTool={activeTool}
                onToolChange={setActiveTool}
                drawingsHidden={prefs.drawingsHidden}
                onToggleHidden={() =>
                  patchPrefs({ drawingsHidden: !prefs.drawingsHidden })
                }
                hasDrawings={
                  drawings.levels.length > 0 ||
                  drawings.fibs.length > 0 ||
                  drawings.rr !== null
                }
                onClear={() =>
                  mutateDrawings(() => ({ levels: [], fibs: [], rr: null }))
                }
              />
              <span className="ml-auto flex items-center gap-2.5">
                <ChartScaleMenu
                  scaleMode={prefs.scaleMode}
                  onScaleMode={(m) => patchPrefs({ scaleMode: m })}
                  autoScale={prefs.autoScale}
                  onAutoScale={(v) => patchPrefs({ autoScale: v })}
                  countdown={prefs.countdown}
                  onCountdown={(v) => patchPrefs({ countdown: v })}
                />
                <FreshnessDot
                  dataUpdatedAt={candles.dataUpdatedAt}
                  isError={candles.isError}
                  testId="status-chart-freshness"
                />
              </span>
            </div>
            <div className="relative min-h-0 flex-1">
              {candles.isLoading ? (
                <div className="absolute inset-0 grid place-items-center">
                  <Loader2
                    className="size-5 animate-spin text-muted-foreground"
                    aria-hidden
                  />
                </div>
              ) : null}
              <CandleChart
                candles={candles.data}
                symbol={symbol}
                interval={interval}
                intervalSec={intervalToSeconds(interval)}
                showCountdown={prefs.countdown}
                scaleMode={prefs.scaleMode}
                autoScale={prefs.autoScale}
                drawings={drawings}
                drawingsHidden={prefs.drawingsHidden}
                activeTool={activeTool}
                onToolFinish={() => setActiveTool(null)}
                onLevelAdd={(price) =>
                  mutateDrawings((d) => ({
                    ...d,
                    levels: [...d.levels, { id: newDrawingId(), price }],
                  }))
                }
                onLevelRemove={(id) =>
                  mutateDrawings((d) => ({
                    ...d,
                    levels: d.levels.filter((l) => l.id !== id),
                  }))
                }
                onFibAdd={(p1, p2) =>
                  mutateDrawings((d) => ({
                    ...d,
                    fibs: [...d.fibs, { id: newDrawingId(), p1, p2 }],
                  }))
                }
                onRRAdd={(rr) => mutateDrawings((d) => ({ ...d, rr }))}
                onRRRemove={() => mutateDrawings((d) => ({ ...d, rr: null }))}
                onPrefillLimit={prefillLimit}
                positionLines={chartPositionLines}
                onAutoScaleReset={() => patchPrefs({ autoScale: true })}
                className="absolute inset-0"
              />
            </div>
          </section>

          {/* Full-height rail: one vertical ticket section spanning the chart
            and tables rows, so inputs, consequences and the AI readout all
            sit above the fold without internal scroll (owner law). */}
          <aside className="flex w-full shrink-0 flex-col border-t bg-card/45 backdrop-blur-xl lg:col-start-2 lg:row-span-2 lg:row-start-3 lg:w-auto lg:overflow-hidden lg:border-l lg:border-t-0">
            {market ? (
              <OrderTicket
                market={market}
                capReason={capReason}
                draft={draft}
                setDraft={setDraft}
              />
            ) : (
              <div className="grid h-40 place-items-center">
                <Loader2
                  className="size-5 animate-spin text-muted-foreground"
                  aria-hidden
                />
              </div>
            )}
          </aside>
        </div>

        {/* The record: positions and history */}
        <section className="flex shrink-0 flex-col border-t lg:col-start-1 lg:row-start-4 lg:h-auto lg:min-h-0">
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 px-3">
            <button
              type="button"
              data-testid="tab-positions"
              aria-pressed={tab === "positions"}
              onClick={() => selectTab("positions")}
              className={cn(
                "hover-elevate h-7 rounded px-2.5 text-xs font-medium transition-colors",
                tab === "positions"
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground",
              )}
            >
              Positions
              {openPositions.length > 0 ? ` (${openPositions.length})` : ""}
            </button>
            <button
              type="button"
              data-testid="tab-orders"
              aria-pressed={tab === "orders"}
              onClick={() => selectTab("orders")}
              className={cn(
                "hover-elevate h-7 rounded px-2.5 text-xs font-medium transition-colors",
                tab === "orders"
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground",
              )}
            >
              Orders
              {orders.length > 0 ? ` (${orders.length})` : ""}
            </button>
            <button
              type="button"
              data-testid="tab-history"
              aria-pressed={tab === "history"}
              onClick={() => selectTab("history")}
              className={cn(
                "hover-elevate h-7 rounded px-2.5 text-xs font-medium transition-colors",
                tab === "history"
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground",
              )}
            >
              Trade History
              {settledTradeCount !== null && settledTradeCount > 0
                ? ` (${settledTradeCount})`
                : ""}
            </button>
            {address ? (
              <span className="ml-auto">
                <FreshnessDot
                  dataUpdatedAt={positionsMeta.dataUpdatedAt}
                  isError={positionsMeta.isError}
                  // Positions come from the chain, not the 2s engine feed.
                  staleAfterMs={staleAfterPoll(CHAIN_POLL_MS.positions)}
                  withLabel={false}
                  testId="status-positions-freshness"
                />
              </span>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {tab === "positions" ? (
              <PositionsTable
                positions={openPositions}
                variant="open"
                onAsk={inspectPosition}
                emptyText={
                  !address
                    ? "Connect a wallet to trade and track positions."
                    : positionsView.error
                      ? // Law 1: a failed chain read never falls back to engine positions.
                        "Your positions could not be read from the chain right now. Nothing is shown rather than figures that might be wrong. Retrying automatically."
                      : "No open positions yet. The ticket on the right is live."
                }
              />
            ) : tab === "orders" ? (
              <OpenOrdersView
                orders={orders}
                layout="table"
                fill
                emptyText={
                  !address
                    ? "Connect a wallet to trade and track orders."
                    : ordersMeta.isError
                      ? "Your orders could not be read from the chain right now. Retrying automatically."
                      : "No resting orders."
                }
              />
            ) : (
              // The settled record, from the one canonical history model.
              // This tab used to answer the question itself, with a hardcoded
              // line claiming the chain could not supply a record here. That
              // contradicted the Portfolio page the moment settled history
              // became real. It now renders the same state, same surface.
              <SettledHistoryView
                history={settledHistory}
                address={address}
                layout="table"
                fill
              />
            )}
          </div>
        </section>
      </div>
    </OrderIntelProvider>
  );
}
