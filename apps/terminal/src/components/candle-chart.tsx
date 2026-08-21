import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  PriceScaleMode,
  TrackingModeExitMode,
  createChart,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type UTCTimestamp,
} from 'lightweight-charts';
import { X } from 'lucide-react';
import { useTheme } from '@/lib/theme';
import type { Candle } from '@midnat/api-client-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { CandleMotion } from '@/lib/candle-motion';
import {
  ScaleGovernor,
  atrFromCandles,
  computeMinDisplayRange,
  expandRange,
  type PriceWindow,
} from '@/lib/chart-scale';
import {
  FIB_LEVELS,
  type ChartTool,
  type RRDrawing,
  type ScaleMode,
  type SymbolDrawings,
} from '@/lib/chart-store';
import { fmtLeverage, fmtPrice } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useRenderProbe } from '@/lib/render-probe';

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
function cssHsl(name: string): string {
  return `hsl(${cssVar(name)})`;
}
function cssHslA(name: string, alpha: number): string {
  return `hsl(${cssVar(name)} / ${alpha})`;
}

function themeOptions() {
  return {
    layout: {
      background: { type: ColorType.Solid, color: 'transparent' },
      textColor: cssHsl('--muted-foreground'),
      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
      fontSize: 11,
      attributionLogo: false,
    },
    grid: {
      vertLines: { color: cssHslA('--border', 0.45) },
      horzLines: { color: cssHslA('--border', 0.45) },
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: cssHslA('--muted-foreground', 0.45),
        labelBackgroundColor: cssHsl('--popover'),
      },
      horzLine: {
        color: cssHslA('--muted-foreground', 0.45),
        labelBackgroundColor: cssHsl('--popover'),
      },
    },
  } as const;
}

function seriesThemeOptions() {
  return {
    upColor: cssHsl('--long'),
    downColor: cssHsl('--short'),
    wickUpColor: cssHsl('--long'),
    wickDownColor: cssHsl('--short'),
    borderVisible: false,
  } as const;
}

function fmtSigned(n: number, digits = 2): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}`;
}

function fmtSpan(secs: number): string {
  const s = Math.max(0, Math.round(secs));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtCountdown(secsLeft: number): string {
  const s = Math.max(0, Math.floor(secsLeft));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Guidance shown while a tool waits for clicks; index = clicks so far. */
const TOOL_HINTS: Record<ChartTool, string[]> = {
  level: ['Click a price to drop a level'],
  fib: ['Click the first swing point', 'Click the second swing point'],
  measure: ['Click the start point', 'Click the end point'],
  rr: ['Click your entry price', 'Click your target price', 'Click your stop price'],
};

export interface ChartPositionLine {
  id: number;
  side: 'LONG' | 'SHORT';
  entry: number;
  liq: number;
  leverage: number;
}

interface MeasureResult {
  dPrice: number;
  dPct: number;
  bars: number | null;
  secs: number | null;
}

interface CandleChartProps {
  candles: Candle[] | undefined;
  /** Chart resets (setData) when this key changes; otherwise ticks update in place. */
  symbol: string;
  interval: string;
  className?: string;
  /** Seconds per bar; feeds the measure tool and the bar close countdown. */
  intervalSec?: number | null;
  showCountdown?: boolean;
  scaleMode?: ScaleMode;
  autoScale?: boolean;
  /** Trader annotations for this market (levels, fibs, R/R plan). */
  drawings?: SymbolDrawings | null;
  drawingsHidden?: boolean;
  activeTool?: ChartTool | null;
  onToolFinish?: () => void;
  onLevelAdd?: (price: number) => void;
  onLevelRemove?: (id: string) => void;
  onFibAdd?: (p1: number, p2: number) => void;
  onRRAdd?: (rr: RRDrawing) => void;
  onRRRemove?: () => void;
  /** Prefills the order ticket (LIMIT). Never places an order. */
  onPrefillLimit?: (side: 'LONG' | 'SHORT', price: number) => void;
  /** Open positions on this market: entry (solid) and liq (sparse dotted warn). */
  positionLines?: ChartPositionLine[];
  /**
   * Touch surface (DESIGN-MOBILE.md): horizontal pan + pinch zoom, vertical
   * swipes stay with the page scroll, long-press tracks the crosshair.
   */
  mobile?: boolean;
  /** Called when the AUTO chip re-enables autoscale (sync the prefs store). */
  onAutoScaleReset?: () => void;
}

/**
 * lightweight-charts wrapper (DESIGN.md §7): init once, `series.update()`
 * per tick, full `setData` only when symbol/interval changes. Colors read
 * from CSS tokens and re-applied on theme switch.
 *
 * Terminal upgrade: all annotations (drawings, order and position lines)
 * are horizontal price lines, the primitive the engine can honestly serve.
 * Tools collect clicks via subscribeClick; nothing here ever executes an
 * order, prefill callbacks only write into the ticket draft.
 */
export function CandleChart({
  candles,
  symbol,
  interval,
  className,
  intervalSec,
  showCountdown,
  scaleMode = 'regular',
  autoScale = true,
  drawings,
  drawingsHidden,
  activeTool,
  onToolFinish,
  onLevelAdd,
  onLevelRemove,
  onFibAdd,
  onRRAdd,
  onRRRemove,
  onPrefillLimit,
  positionLines,
  mobile = false,
  onAutoScaleReset,
}: CandleChartProps) {
  // §5 probe: the age tick must never drag the chart into a re-render.
  useRenderProbe('chart');
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const drawLinesRef = useRef<IPriceLine[]>([]);
  const liveLinesRef = useRef<IPriceLine[]>([]);
  const pendingLinesRef = useRef<IPriceLine[]>([]);
  const pendingRef = useRef<Array<{ price: number; time: number | null }>>([]);
  const activeToolRef = useRef<ChartTool | null>(null);
  const appliedKeyRef = useRef('');
  const lastTimeRef = useRef(0);
  const lastLenRef = useRef(0);
  const motionRef = useRef<CandleMotion | null>(null);
  // Smart price scale (Chart Integrity directive): the governor holds the
  // minimum display range with hysteresis; the sticky window keeps the axis
  // rock-still between rollovers while the floor is active.
  const governorRef = useRef(new ScaleGovernor());
  const minRangeRef = useRef(0);
  const stickyRef = useRef<PriceWindow | null>(null);
  const scaleModeRef = useRef<ScaleMode>(scaleMode);
  scaleModeRef.current = scaleMode;
  const { resolvedTheme } = useTheme();

  const [pendingCount, setPendingCount] = useState(0);
  const [measure, setMeasure] = useState<MeasureResult | null>(null);
  const [ctx, setCtx] = useState<{ price: number } | null>(null);
  const [countdownLeft, setCountdownLeft] = useState<string | null>(null);
  const [manualScale, setManualScale] = useState(false);

  // Latest handlers/props for closures created once at chart init.
  const propsRef = useRef({
    onToolFinish,
    onLevelAdd,
    onLevelRemove,
    onFibAdd,
    onRRAdd,
    onRRRemove,
    onPrefillLimit,
    intervalSec: intervalSec ?? null,
    onAutoScaleReset,
  });
  propsRef.current = {
    onToolFinish,
    onLevelAdd,
    onLevelRemove,
    onFibAdd,
    onRRAdd,
    onRRRemove,
    onPrefillLimit,
    intervalSec: intervalSec ?? null,
    onAutoScaleReset,
  };

  const clearPending = useCallback(() => {
    const series = seriesRef.current;
    for (const line of pendingLinesRef.current) {
      try {
        series?.removePriceLine(line);
      } catch {
        // Chart already torn down.
      }
    }
    pendingLinesRef.current = [];
    pendingRef.current = [];
    setPendingCount(0);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      ...themeOptions(),
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.08, bottom: 0.08 },
      },
      timeScale: {
        borderVisible: false,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 3,
        barSpacing: mobile ? 6 : 9,
        minBarSpacing: 3,
      },
      // Touch grammar (DESIGN-MOBILE.md): horizontal drag pans the chart,
      // vertical swipes stay with the PAGE scroll, pinch zooms, long-press
      // engages the crosshair until the next tap. Desktop keeps defaults.
      ...(mobile
        ? {
            handleScroll: {
              horzTouchDrag: true,
              vertTouchDrag: false,
              pressedMouseMove: true,
              mouseWheel: true,
            },
            handleScale: {
              pinch: true,
              mouseWheel: true,
              axisPressedMouseMove: true,
              axisDoubleClickReset: true,
            },
            trackingMode: { exitMode: TrackingModeExitMode.OnNextTap },
          }
        : {}),
    });
    const series = chart.addSeries(CandlestickSeries, {
      ...seriesThemeOptions(),
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      // Smart minimum display range (Chart Integrity directive). VIEWPORT
      // ONLY: candle data is untouched, the axis just refuses to zoom into
      // tick noise. Regular mode only; percent/log keep native autoscale.
      // A window that already satisfies the floor passes through BIT-EXACT.
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } | null; margins?: { above: number; below: number } } | null) => {
        const base = original();
        if (!base || !base.priceRange) return base;
        if (scaleModeRef.current !== 'regular') return base;
        const minRange = minRangeRef.current;
        if (!(minRange > 0)) return base;
        const { minValue, maxValue } = base.priceRange;
        const span = maxValue - minValue;
        if (!Number.isFinite(span) || span >= minRange) {
          stickyRef.current = null;
          return base;
        }
        // Sticky window: while the floor is active the axis holds one
        // frame of reference; it re-centers only when data escapes the
        // window or the governor changes the floor (rollover/expansion).
        const st = stickyRef.current;
        if (
          st &&
          minValue >= st.minValue &&
          maxValue <= st.maxValue &&
          Math.abs(st.maxValue - st.minValue - minRange) <= minRange * 1e-6
        ) {
          return {
            priceRange: { minValue: st.minValue, maxValue: st.maxValue },
            margins: base.margins,
          };
        }
        const w = expandRange(minValue, maxValue, minRange);
        stickyRef.current = w;
        return { priceRange: w, margins: base.margins };
      },
    });
    chartRef.current = chart;
    seriesRef.current = series;
    // Presentation-only live-candle motion (chart motion directive). The
    // series' built-in last-price line and axis label follow whatever this
    // applies, so candle endpoint, price line and axis marker travel as ONE
    // coordinated system. Market truth (query data, header quote, ticket)
    // is never touched -- mid-flight bars are pixels, not observations.
    motionRef.current = new CandleMotion({ apply: (bar) => series.update(bar) });

    // Tool clicks. Reads refs so the single subscription always sees the
    // current tool and handlers.
    const handleClick = (param: MouseEventParams) => {
      const tool = activeToolRef.current;
      if (!tool || !param.point) return;
      const price = series.coordinateToPrice(param.point.y);
      if (price === null || !Number.isFinite(price)) return;
      let time: number | null = typeof param.time === 'number' ? param.time : null;
      if (time === null) {
        const t = chart.timeScale().coordinateToTime(param.point.x);
        time = typeof t === 'number' ? t : null;
      }
      const p = propsRef.current;
      const finish = () => {
        setPendingCount(0);
        p.onToolFinish?.();
      };

      if (tool === 'level') {
        p.onLevelAdd?.(price);
        finish();
        return;
      }

      pendingRef.current.push({ price, time });
      pendingLinesRef.current.push(
        series.createPriceLine({
          price,
          color: cssHslA('--muted-foreground', 0.55),
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: '',
        }),
      );
      const pending = pendingRef.current;

      if (tool === 'fib' && pending.length === 2) {
        const [a, b] = pending;
        clearPending();
        p.onFibAdd?.(a!.price, b!.price);
        finish();
      } else if (tool === 'measure' && pending.length === 2) {
        const [a, b] = pending;
        const dPrice = b!.price - a!.price;
        const dPct = a!.price !== 0 ? (dPrice / a!.price) * 100 : 0;
        let secs: number | null = null;
        let bars: number | null = null;
        if (a!.time !== null && b!.time !== null) {
          secs = Math.abs(b!.time - a!.time);
          const iv = p.intervalSec;
          if (iv !== null && iv > 0) bars = Math.round(secs / iv);
        }
        clearPending();
        setMeasure({ dPrice, dPct, bars, secs });
        finish();
      } else if (tool === 'rr' && pending.length === 3) {
        const [e, t, s] = pending;
        clearPending();
        p.onRRAdd?.({ entry: e!.price, target: t!.price, stop: s!.price });
        finish();
      } else {
        setPendingCount(pending.length);
      }
    };
    chart.subscribeClick(handleClick);

    return () => {
      // Cancel any pending motion frame BEFORE the chart is disposed so no
      // stray rAF callback touches a removed series.
      motionRef.current?.dispose();
      motionRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      drawLinesRef.current = [];
      liveLinesRef.current = [];
      pendingLinesRef.current = [];
      pendingRef.current = [];
      appliedKeyRef.current = '';
      lastTimeRef.current = 0;
      lastLenRef.current = 0;
      stickyRef.current = null;
    };
  }, [clearPending, mobile]);

  // Tool switches (including cancel) drop any half-finished anchors.
  useEffect(() => {
    activeToolRef.current = activeTool ?? null;
    clearPending();
  }, [activeTool, clearPending]);

  // Escape cancels the active tool and dismisses the measure chip.
  const measureOpen = measure !== null;
  useEffect(() => {
    if (!activeTool && !measureOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      clearPending();
      setMeasure(null);
      if (activeToolRef.current) propsRef.current.onToolFinish?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeTool, measureOpen, clearPending]);

  // Trader annotations: levels, fib retracements, the R/R plan.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const line of drawLinesRef.current) series.removePriceLine(line);
    drawLinesRef.current = [];
    if (!drawings || drawingsHidden) return;
    const id = requestAnimationFrame(() => {
      const lines: IPriceLine[] = [];
      const levelColor = cssHslA('--primary', 0.8);
      for (const lvl of drawings.levels) {
        lines.push(
          series.createPriceLine({
            price: lvl.price,
            color: levelColor,
            lineWidth: 1,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: '',
          }),
        );
      }
      for (const fib of drawings.fibs) {
        for (const ratio of FIB_LEVELS) {
          const price = fib.p2 + (fib.p1 - fib.p2) * ratio;
          const isEdge = ratio === 0 || ratio === 1;
          const isMid = ratio === 0.5;
          lines.push(
            series.createPriceLine({
              price,
              color: cssHslA('--muted-foreground', isEdge ? 0.6 : isMid ? 0.55 : 0.38),
              lineWidth: 1,
              lineStyle: isEdge ? LineStyle.Solid : LineStyle.Dotted,
              axisLabelVisible: false,
              title: (ratio * 100).toFixed(1).replace(/\.0$/, ''),
            }),
          );
        }
      }
      if (drawings.rr) {
        const { entry, target, stop } = drawings.rr;
        lines.push(
          series.createPriceLine({
            price: entry,
            color: cssHslA('--muted-foreground', 0.85),
            lineWidth: 1,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: 'ENTRY',
          }),
          series.createPriceLine({
            price: target,
            color: cssHslA('--long', 0.85),
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'TARGET',
          }),
          series.createPriceLine({
            price: stop,
            color: cssHslA('--short', 0.85),
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'STOP',
          }),
        );
      }
      drawLinesRef.current = lines;
    });
    return () => cancelAnimationFrame(id);
  }, [drawings, drawingsHidden, resolvedTheme]);

  // Chain truth on the chart: the trader's open positions on this market.
  // These are never hidden by the drawings toggle; the record stays visible.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const line of liveLinesRef.current) series.removePriceLine(line);
    liveLinesRef.current = [];
    const poss = positionLines ?? [];
    if (poss.length === 0) return;
    const id = requestAnimationFrame(() => {
      const lines: IPriceLine[] = [];
      for (const pos of poss) {
        lines.push(
          series.createPriceLine({
            price: pos.entry,
            color: cssHslA(pos.side === 'LONG' ? '--long' : '--short', 0.9),
            lineWidth: 1,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: `${pos.side} ${fmtLeverage(pos.leverage)}`,
          }),
          series.createPriceLine({
            price: pos.liq,
            color: cssHslA('--warn', 0.8),
            lineWidth: 1,
            lineStyle: LineStyle.SparseDotted,
            axisLabelVisible: true,
            title: 'LIQ',
          }),
        );
      }
      liveLinesRef.current = lines;
    });
    return () => cancelAnimationFrame(id);
  }, [positionLines, resolvedTheme]);

  // Price scale mode. Applied on change; manual axis drags still work.
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale('right').applyOptions({
      mode:
        scaleMode === 'log'
          ? PriceScaleMode.Logarithmic
          : scaleMode === 'percent'
            ? PriceScaleMode.Percentage
            : PriceScaleMode.Normal,
      autoScale,
    });
  }, [scaleMode, autoScale]);

  // Bar close countdown: candles are aligned to UTC epoch multiples of the
  // interval, so the next boundary is pure arithmetic.
  useEffect(() => {
    if (!showCountdown || !intervalSec || intervalSec <= 0) {
      setCountdownLeft(null);
      return;
    }
    const tick = () => {
      const now = Date.now() / 1000;
      setCountdownLeft(fmtCountdown(intervalSec - (now % intervalSec)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [showCountdown, intervalSec]);

  // Recolor after the theme class lands on <html>.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const chart = chartRef.current;
      const series = seriesRef.current;
      if (!chart || !series) return;
      chart.applyOptions(themeOptions());
      series.applyOptions(seriesThemeOptions());
    });
    return () => cancelAnimationFrame(id);
  }, [resolvedTheme]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || !candles || candles.length === 0) return;

    const toBar = (c: Candle): CandlestickData => ({
      time: c.t as UTCTimestamp,
      open: c.o,
      high: c.h,
      low: c.l,
      close: c.c,
    });

    const key = `${symbol}|${interval}`;
    const last = candles[candles.length - 1]!;

    // Smart scale statistics from CANONICAL bars only -- never rendered
    // pixels, never mid-flight animation frames. Runs BEFORE the series is
    // touched so the autoscale provider sees the fresh floor.
    const rollover = appliedKeyRef.current === key && last.t !== lastTimeRef.current;
    const needed = computeMinDisplayRange({
      price: last.c,
      atr: atrFromCandles(candles),
      intervalSec: intervalSec && intervalSec > 0 ? intervalSec : 300,
    });
    minRangeRef.current = governorRef.current.apply(key, needed, rollover);
    if (rollover) stickyRef.current = null;

    if (appliedKeyRef.current !== key) {
      stickyRef.current = null;
      series.setData(candles.map(toBar));
      // Market/timeframe switch is a discontinuity: reinitialize motion at
      // the new context's authoritative price. Never animate NVDA's last
      // price into TSLA's, or across timeframes.
      motionRef.current?.snap(toBar(last));
      appliedKeyRef.current = key;
      lastTimeRef.current = last.t;
      lastLenRef.current = candles.length;
      // Market or timeframe switch: half-finished tools and stale
      // measurements belong to the previous context.
      clearPending();
      setMeasure(null);
      // Premium default: recent action readable, not 300 bars squeezed.
      const len = candles.length;
      chart.timeScale().setVisibleLogicalRange({ from: len - 90, to: len + 3 });
    } else {
      // Visible price span (native units in every scale mode) normalizes
      // travel distance into the adaptive duration. Read once per poll.
      const readRange = (): number | null => {
        const el = containerRef.current;
        if (!el || el.clientHeight <= 0) return null;
        const top = series.coordinateToPrice(0);
        const bottom = series.coordinateToPrice(el.clientHeight);
        if (top === null || bottom === null) return null;
        const r = Math.abs(top - bottom);
        return Number.isFinite(r) && r > 0 ? r : null;
      };
      for (const c of candles) {
        if (c.t < lastTimeRef.current) continue;
        const bar = toBar(c);
        if (c.t === last.t && motionRef.current) {
          // Live bar: authoritative state already sits in `candles` (truth
          // is immediate); only its visual travel is animated, retargeting
          // mid-flight so the chart always chases the newest tick.
          motionRef.current.retarget(bar, readRange());
        } else {
          // Completed bars commit canonical OHLC instantly. History is
          // never animated; animation frames are never persisted as OHLC.
          series.update(bar);
        }
      }
      lastTimeRef.current = last.t;
      lastLenRef.current = candles.length;
    }
  }, [candles, symbol, interval, intervalSec, clearPending]);

  // Manual-scale watcher: an axis drag flips autoScale off inside the
  // library without any event. Poll cheaply; when manual, surface the AUTO
  // reset chip instead of silently fighting or silently drifting.
  useEffect(() => {
    const id = window.setInterval(() => {
      const chart = chartRef.current;
      if (!chart) return;
      setManualScale(!chart.priceScale('right').options().autoScale);
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // Right-click during a tool cancels it; the menu still opens with
    // location actions, which is the professional default.
    if (activeToolRef.current) {
      clearPending();
      propsRef.current.onToolFinish?.();
    }
    const el = containerRef.current;
    const series = seriesRef.current;
    if (!el || !series) {
      setCtx(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const price = series.coordinateToPrice(e.clientY - rect.top);
    setCtx(price !== null && Number.isFinite(price) && price > 0 ? { price } : null);
  };

  const resetZoom = () => {
    const chart = chartRef.current;
    const len = lastLenRef.current;
    if (!chart || len === 0) return;
    chart.timeScale().setVisibleLogicalRange({ from: len - 90, to: len + 3 });
  };

  const nearLevel =
    ctx && drawings
      ? (drawings.levels.find(
          (l) => Math.abs(l.price - ctx.price) / Math.max(ctx.price, 1e-9) < 0.0035,
        ) ?? null)
      : null;

  const hint = activeTool
    ? TOOL_HINTS[activeTool][Math.min(pendingCount, TOOL_HINTS[activeTool].length - 1)]
    : null;

  const rr = !drawingsHidden && drawings?.rr ? drawings.rr : null;
  const rrSide: 'LONG' | 'SHORT' | null = rr ? (rr.target >= rr.entry ? 'LONG' : 'SHORT') : null;
  const rrReward = rr && rr.entry !== 0 ? (Math.abs(rr.target - rr.entry) / rr.entry) * 100 : 0;
  const rrRisk = rr && rr.entry !== 0 ? (Math.abs(rr.entry - rr.stop) / rr.entry) * 100 : 0;
  const rrRatio = rr && rrRisk > 1e-9 ? Math.min(rrReward / rrRisk, 999) : null;

  const CHIP_CLS =
    'glass-pop pointer-events-auto flex items-center gap-2 rounded-md border px-2 py-1';

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid="chart-candles"
          onContextMenu={handleContextMenu}
          className={cn(
            'relative overflow-hidden',
            activeTool && 'cursor-crosshair',
            className,
          )}
        >
          <div ref={containerRef} className="absolute inset-0" />

          <div className="pointer-events-none absolute left-2 top-2 z-10 flex flex-col items-start gap-1">
            {hint ? (
              <div
                data-testid="chip-tool-hint"
                className="glass-pop rounded-md border px-2 py-1 font-mono text-[11px] text-muted-foreground"
              >
                {hint}
                <span className="opacity-60"> {'\u00b7'} Esc cancels</span>
              </div>
            ) : null}

            {measure ? (
              <div data-testid="chip-measure" className={CHIP_CLS}>
                <span
                  className={cn(
                    'font-mono text-[11px] tabular-nums',
                    measure.dPrice >= 0 ? 'text-long' : 'text-short',
                  )}
                >
                  {fmtSigned(measure.dPrice)} ({fmtSigned(measure.dPct)}%)
                </span>
                {measure.bars !== null ? (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {measure.bars} bars
                  </span>
                ) : null}
                {measure.secs !== null ? (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {fmtSpan(measure.secs)}
                  </span>
                ) : null}
                <button
                  type="button"
                  data-testid="button-measure-dismiss"
                  aria-label="Dismiss measurement"
                  onClick={() => setMeasure(null)}
                  className="hover-elevate rounded p-0.5 text-muted-foreground"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </div>
            ) : null}

            {rr && rrSide ? (
              <div data-testid="chip-rr" className={CHIP_CLS}>
                <span
                  className={cn(
                    'font-sans text-[10px] font-semibold uppercase tracking-wide',
                    rrSide === 'LONG' ? 'text-long' : 'text-short',
                  )}
                >
                  {rrSide} plan
                </span>
                <span className="font-mono text-[11px] tabular-nums">
                  R:R {rrRatio !== null ? `1:${rrRatio.toFixed(1)}` : 'n/a'}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-long">
                  +{rrReward.toFixed(2)}%
                </span>
                <span className="font-mono text-[11px] tabular-nums text-short">
                  -{rrRisk.toFixed(2)}%
                </span>
                <button
                  type="button"
                  data-testid="button-rr-use-ticket"
                  onClick={() => propsRef.current.onPrefillLimit?.(rrSide, rr.entry)}
                  className="hover-elevate rounded border px-1.5 py-0.5 font-sans text-[10px] font-medium"
                >
                  Use in ticket
                </button>
                <button
                  type="button"
                  data-testid="button-rr-dismiss"
                  aria-label="Remove R/R plan"
                  onClick={() => propsRef.current.onRRRemove?.()}
                  className="hover-elevate rounded p-0.5 text-muted-foreground"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </div>
            ) : null}
          </div>

          {countdownLeft ? (
            <div
              data-testid="text-bar-countdown"
              className="pointer-events-none absolute bottom-7 left-2 z-10 font-mono text-[10px] tabular-nums text-muted-foreground/80"
            >
              {interval} closes in {countdownLeft}
            </div>
          ) : null}

          {manualScale ? (
            <button
              type="button"
              data-testid="button-chart-auto-reset"
              aria-label="Re-enable automatic price scale"
              onClick={() => {
                chartRef.current?.priceScale('right').applyOptions({ autoScale: true });
                propsRef.current.onAutoScaleReset?.();
              }}
              className="glass-pop hover-elevate absolute bottom-1.5 right-1.5 z-10 flex h-8 min-w-11 items-center justify-center rounded-md border px-2.5 font-mono text-[11px] font-semibold text-muted-foreground"
            >
              AUTO
            </button>
          ) : null}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {ctx ? (
          <>
            <ContextMenuLabel className="font-mono text-xs tabular-nums text-muted-foreground">
              {fmtPrice(ctx.price)}
            </ContextMenuLabel>
            <ContextMenuItem
              data-testid="context-buy-limit"
              onSelect={() => propsRef.current.onPrefillLimit?.('LONG', ctx.price)}
            >
              Buy limit at&nbsp;
              <span className="font-mono tabular-nums">{fmtPrice(ctx.price)}</span>
            </ContextMenuItem>
            <ContextMenuItem
              data-testid="context-sell-limit"
              onSelect={() => propsRef.current.onPrefillLimit?.('SHORT', ctx.price)}
            >
              Sell limit at&nbsp;
              <span className="font-mono tabular-nums">{fmtPrice(ctx.price)}</span>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              data-testid="context-add-level"
              onSelect={() => propsRef.current.onLevelAdd?.(ctx.price)}
            >
              Add level here
            </ContextMenuItem>
            {nearLevel ? (
              <ContextMenuItem
                data-testid="context-remove-level"
                onSelect={() => propsRef.current.onLevelRemove?.(nearLevel.id)}
              >
                Remove level&nbsp;
                <span className="font-mono tabular-nums">{fmtPrice(nearLevel.price)}</span>
              </ContextMenuItem>
            ) : null}
            <ContextMenuSeparator />
          </>
        ) : null}
        <ContextMenuItem data-testid="context-reset-zoom" onSelect={resetZoom}>
          Reset zoom
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
