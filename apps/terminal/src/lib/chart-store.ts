/**
 * Chart tool state and persistence (DESIGN.md terminal upgrade).
 *
 * Drawings are per market annotations (horizontal levels, fib retracements,
 * one risk/reward plan) that survive reloads via localStorage. Preferences
 * (price scale mode, auto scale, bar countdown, drawings visibility, last
 * interval) are global. Everything here is client-side truth about the
 * trader's workspace, never about the engine: order and position lines are
 * derived from the API elsewhere and are NOT stored here.
 */

import { preferencesAllowed } from '@/lib/privacy/runtime';

export type ChartTool = 'level' | 'fib' | 'measure' | 'rr';
export type ScaleMode = 'regular' | 'percent' | 'log';
export type TerminalTab = 'positions' | 'orders' | 'history';

export interface HLevel {
  id: string;
  price: number;
}

export interface FibDrawing {
  id: string;
  /** First anchor (clicked first). */
  p1: number;
  /** Second anchor. Levels interpolate from p2 (0) back to p1 (1). */
  p2: number;
}

export interface RRDrawing {
  entry: number;
  target: number;
  stop: number;
}

export interface SymbolDrawings {
  levels: HLevel[];
  fibs: FibDrawing[];
  rr: RRDrawing | null;
}

export interface ChartPrefs {
  scaleMode: ScaleMode;
  autoScale: boolean;
  countdown: boolean;
  drawingsHidden: boolean;
  /** Last chosen candle interval, validated against the API enum on read. */
  interval: string;
}

export const EMPTY_DRAWINGS: SymbolDrawings = { levels: [], fibs: [], rr: null };

export const DEFAULT_CHART_PREFS: ChartPrefs = {
  scaleMode: 'regular',
  autoScale: true,
  countdown: true,
  drawingsHidden: false,
  interval: '5m',
};

/** Classic retracement set. 0 sits at the second anchor, 1 at the first. */
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1] as const;

const PREFS_KEY = 'midnat.chart.prefs.v1';
const DRAWINGS_KEY = 'midnat.chart.drawings.v1';
const TAB_KEY = 'midnat.terminal.tab.v1';

export function newDrawingId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `d${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function loadChartPrefs(): ChartPrefs {
  // Not read, not just not written: a workspace saved before the visitor was
  // asked must not steer the terminal after they said no.
  if (!preferencesAllowed()) return DEFAULT_CHART_PREFS;
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_CHART_PREFS;
    const p = JSON.parse(raw) as Partial<ChartPrefs>;
    return {
      scaleMode:
        p.scaleMode === 'percent' || p.scaleMode === 'log' ? p.scaleMode : 'regular',
      autoScale: typeof p.autoScale === 'boolean' ? p.autoScale : true,
      countdown: typeof p.countdown === 'boolean' ? p.countdown : true,
      drawingsHidden: typeof p.drawingsHidden === 'boolean' ? p.drawingsHidden : false,
      interval: typeof p.interval === 'string' ? p.interval : '5m',
    };
  } catch {
    return DEFAULT_CHART_PREFS;
  }
}

export function saveChartPrefs(prefs: ChartPrefs): void {
  if (!preferencesAllowed()) return;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or blocked: prefs simply do not survive the session.
  }
}

type DrawingsMap = Record<string, SymbolDrawings>;

function readDrawingsMap(): DrawingsMap {
  if (!preferencesAllowed()) return {};
  try {
    const raw = localStorage.getItem(DRAWINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object') return {};
    return parsed as DrawingsMap;
  } catch {
    return {};
  }
}

export function loadDrawings(symbol: string): SymbolDrawings {
  const entry = readDrawingsMap()[symbol];
  if (!entry) return EMPTY_DRAWINGS;
  const levels = Array.isArray(entry.levels)
    ? entry.levels.filter((l) => l && typeof l.id === 'string' && isFiniteNum(l.price))
    : [];
  const fibs = Array.isArray(entry.fibs)
    ? entry.fibs.filter(
        (f) => f && typeof f.id === 'string' && isFiniteNum(f.p1) && isFiniteNum(f.p2),
      )
    : [];
  const rr =
    entry.rr && isFiniteNum(entry.rr.entry) && isFiniteNum(entry.rr.target) && isFiniteNum(entry.rr.stop)
      ? entry.rr
      : null;
  return { levels, fibs, rr };
}

export function saveDrawings(symbol: string, drawings: SymbolDrawings): void {
  if (!preferencesAllowed()) return;
  try {
    const map = readDrawingsMap();
    if (drawings.levels.length === 0 && drawings.fibs.length === 0 && drawings.rr === null) {
      delete map[symbol];
    } else {
      map[symbol] = drawings;
    }
    localStorage.setItem(DRAWINGS_KEY, JSON.stringify(map));
  } catch {
    // Same policy as prefs: drawing persistence is best-effort.
  }
}

export function loadTerminalTab(): TerminalTab {
  if (!preferencesAllowed()) return 'positions';
  try {
    const raw = localStorage.getItem(TAB_KEY);
    if (raw === 'positions' || raw === 'history' || raw === 'orders') return raw;
    // A trader whose last session ended on an order tab has a saved value
    // for a tab that no longer exists. Land them on positions rather than on
    // a tablist with nothing selected.
  } catch {
    // fall through
  }
  return 'positions';
}

export function saveTerminalTab(tab: TerminalTab): void {
  if (!preferencesAllowed()) return;
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // best-effort
  }
}

/** "1m" -> 60, "4h" -> 14400, "1d" -> 86400. Null when unparseable. */
export function intervalToSeconds(interval: string): number | null {
  const m = /^(\d+)([mhd])$/i.exec(interval.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2]!.toLowerCase();
  const mult = unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400;
  return n * mult;
}
