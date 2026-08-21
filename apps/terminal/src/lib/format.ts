/**
 * Number formatting for the MIDNAT terminal.
 * Contract (DESIGN.md): numerals are always rendered in JetBrains Mono with
 * tabular-nums; these helpers only produce the strings.
 */

import { draftFillability, draftLiquidationPrice } from '@midnat/protocol-math';

const num2 = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/* ---------------------------------------------------------------------------
 * The money precision law. One law, every money surface.
 *
 * Two decimals is the trader's unit and stays the default, but it cannot be
 * the whole law. A real -0.005519 loss printed at two decimals reads
 * "-$0.00": it claims the position is flat while it is losing, and it prints
 * a signed zero, which is not a quantity. Below a cent the value carries two
 * significant digits instead, down to the six decimals the collateral token
 * actually has -- USD-T0 is an E6 token, so 0.000001 is the smallest amount
 * the protocol can express and therefore the smallest amount worth printing.
 *
 * Three rules hold everywhere:
 *   1. exact zero prints $0.00, unsigned;
 *   2. a non-zero value never prints as zero and never carries a minus on a
 *      zero magnitude;
 *   3. anything at or above a cent keeps the restrained two-decimal form.
 * ------------------------------------------------------------------------ */

const MONEY_MAX_DECIMALS = 6;
/** Smallest magnitude that still rounds to something at MONEY_MAX_DECIMALS. */
const MONEY_EPSILON = 0.5 * Math.pow(10, -MONEY_MAX_DECIMALS);

function moneyDecimals(abs: number): number {
  if (!(abs > 0) || abs >= 0.01) return 2;
  // Two significant digits below a cent: 0.005519 -> 4 places -> 0.0055.
  return Math.min(MONEY_MAX_DECIMALS, 1 - Math.floor(Math.log10(abs)));
}

/** Grouped magnitude with adaptive precision. Never signed, never zero-padded past need. */
function moneyBody(abs: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: moneyDecimals(abs),
  }).format(abs);
}

/**
 * Dust below the token's own resolution. Unreachable from chain values, which
 * are exact multiples of 1e-6, but float arithmetic upstream could still land
 * here and it must not become "$0.00". The comparison is written the way it
 * is true: a tiny loss is GREATER than -$0.000001.
 */
function moneyDust(n: number): string {
  return n < 0 ? '>-$0.000001' : '<$0.000001';
}

/** $1,234.56 for unsigned money. Sub-cent values keep their precision. */
export function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return '--';
  if (n === 0) return '$0.00';
  const abs = Math.abs(n);
  if (abs < MONEY_EPSILON) return moneyDust(n);
  return `${n < 0 ? '-' : ''}$${moneyBody(abs)}`;
}

/** 1,234.56 (no symbol; for price columns where the unit is implied).
 *  null / undefined → "--" so boot-window markets render as a dash rather
 *  than crashing or showing 0.00. */
export function fmtPrice(n: number | null | undefined): string {
  if (n === null || n === undefined) return "--";
  return num2.format(n);
}

/**
 * Leverage as a trader would write it: 5x, 3.33x, 1x.
 *
 * An OPEN position's leverage is not the integer the ticket sent. It is
 * derived off chain as notional / collateral from two E6 integers, so it is a
 * float ratio: $1.07 of collateral at 5x stores 5.35 and 1.07, which divide
 * back to 4.999999999999999. Printed raw that is a broken-looking venue, and
 * the trader cannot tell a rounding artefact from a real 4.99x position.
 *
 * Two decimals is finer than any leverage the protocol accepts and restores
 * the round number; trailing zeros are dropped so 5x never prints as 5.00x.
 */
export function fmtLeverage(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '--';
  return `${Number(n.toFixed(2))}x`;
}

/**
 * The one-line description of an open position that rides along with an Ask
 * thread. Shown to the trader and sent as context for the answer, so its
 * leverage is subject to the same law as the leverage in any cell.
 */
export function positionContextNote(p: { side: 'LONG' | 'SHORT'; leverage: number }): string {
  return `${p.side === 'LONG' ? 'Long' : 'Short'} ${fmtLeverage(p.leverage)}`;
}

/**
 * How a position's liquidation threshold may be shown.
 *
 * The clearing house collapses two OPPOSITE degenerate cases into the same 0:
 * a LONG no positive mark can liquidate, and a SHORT already past its
 * threshold. Printing that 0 through a price formatter tells the trader the
 * position liquidates at $0.00 -- false comfort in the first case, a hidden
 * warning in the second. Every surface that shows a liquidation goes through
 * here, and distance arithmetic is only valid when `price` is non-null.
 */
export interface LiqReadout {
  /** what to print where the price would go */
  label: string;
  /** why, when the label is not a price */
  hint: string | null;
  /** the threshold, when one exists as a price */
  price: number | null;
}

export function liqReadout(p: {
  liquidationPrice: number | null;
  liquidationState: string;
}): LiqReadout {
  if (p.liquidationState === 'PRICE' && p.liquidationPrice !== null) {
    return { label: fmtPrice(p.liquidationPrice), hint: null, price: p.liquidationPrice };
  }
  if (p.liquidationState === 'UNREACHABLE') {
    return {
      label: 'none',
      hint: 'Collateral covers the maintenance requirement at any positive mark, so no price liquidates this position.',
      price: null,
    };
  }
  if (p.liquidationState === 'ALWAYS') {
    return {
      label: 'at risk',
      hint: 'Already at the maintenance threshold. The keeper closes this position on its next sweep.',
      price: null,
    };
  }
  // A state this client does not know, or PRICE with no price: say nothing
  // rather than invent a number.
  return {
    label: '--',
    hint: 'No liquidation threshold was served for this position.',
    price: null,
  };
}

/**
 * How close a position actually is to being closed by the keeper, as one word
 * every liquidation surface shares.
 *
 * The colour used to be a property of the COLUMN: the liquidation price was
 * painted amber whether the threshold sat 1% away or 99% away. A $1 position
 * at 1x, whose liquidation price is a couple of dollars against an entry over
 * two hundred, then reads as an alarm about a position that is nowhere near
 * risk, which is worse than no colour at all: it spends the alarm before
 * anything is wrong. Tone belongs to the DISTANCE, never to the field.
 */
export type LiqTone = 'CRITICAL' | 'NEAR' | 'CALM' | 'UNKNOWN';

export function liqTone(
  dist: number | null | undefined,
  state: string | null | undefined,
): LiqTone {
  // Already at the maintenance threshold: the keeper takes it on its next
  // sweep, and the contract says so regardless of any distance arithmetic.
  if (state === 'ALWAYS') return 'CRITICAL';
  if (state === 'UNREACHABLE') return 'CALM';
  if (dist === null || dist === undefined || !Number.isFinite(dist)) return 'UNKNOWN';
  if (dist <= 0) return 'CRITICAL';
  return dist < 10 ? 'NEAR' : 'CALM';
}

/** Tone for the threshold itself. Calm inherits, so a far price is just data. */
export function liqPriceToneClass(tone: LiqTone): string {
  if (tone === 'CRITICAL') return 'text-short';
  if (tone === 'NEAR') return 'text-warn';
  if (tone === 'UNKNOWN') return 'text-muted-foreground';
  return '';
}

/** Tone for the distance readout, which recedes when there is room. */
export function liqDistToneClass(tone: LiqTone): string {
  if (tone === 'CRITICAL') return 'text-short';
  if (tone === 'NEAR') return 'text-warn';
  return 'text-muted-foreground';
}

/** Tone for a liquidation rail. Same ladder, expressed as a fill. */
export function liqBarToneClass(tone: LiqTone): string {
  if (tone === 'CRITICAL') return 'bg-short';
  if (tone === 'NEAR') return 'bg-warn';
  return 'bg-muted-foreground/40';
}

/**
 * Sort key for "which position bites first", shared by every summary that
 * names a single one.
 *
 * A position the contract reports as ALWAYS carries no distance, so ranking
 * on distance alone quietly drops the most urgent position in the book out of
 * the readout, exactly as an unsigned distance once filed a crossed position
 * as the safest. Null means the position has no claim on the readout at all.
 */
export function liqUrgency(
  dist: number | null | undefined,
  state: string | null | undefined,
): number | null {
  // State first, always. A distance arriving alongside UNREACHABLE is
  // malformed, and reading it would let a nonsense negative outrank every
  // real position in the book.
  if (state === 'UNREACHABLE') return null;
  if (state === 'ALWAYS') return Number.NEGATIVE_INFINITY;
  if (dist === null || dist === undefined || !Number.isFinite(dist)) return null;
  // A crossed position keeps its signed distance: the further past the
  // threshold, the more urgent, and all of them sort under anything positive.
  return dist;
}

/**
 * Distance readout that keeps a state-only liquidation honest.
 *
 * A position the contract reports as ALWAYS has no distance to print, and
 * `fmtLiqDistance(null)` correctly refuses to invent one. On a summary line
 * that renders as "NVDA -- ", which is exactly the wrong face for the single
 * most urgent position in the book, so the state speaks when the number
 * cannot.
 */
export function liqDistanceLabel(
  dist: number | null | undefined,
  state: string | null | undefined,
  opts?: { digits?: number; suffix?: string },
): string {
  // The contract's own verdict outranks the arithmetic, in both directions:
  // a position it calls ALWAYS is at risk whatever number arrives with it,
  // and one it calls UNREACHABLE has no distance to report at all.
  if (state === 'UNREACHABLE') return 'none';
  if (state === 'ALWAYS') return 'at risk';
  return fmtLiqDistance(dist, opts);
}

/**
 * The threshold said the way a trader reads it: as the move required, not as
 * a bare number. "3.11" against an entry of 226.16 looks like a bug until it
 * is spelled out as a 98.6% fall, which is the whole point of a 1x position.
 *
 * Returns null when there is nothing to spell out: no priced threshold, or a
 * position already at risk, where the label carries the message on its own.
 */
export function liqFallSentence(
  p: {
    symbol: string;
    side: string;
    liquidationPrice: number | null;
    liquidationState: string;
    markPrice: number | null;
  },
  dist: number | null,
): string | null {
  const liq = liqReadout(p);
  if (liq.price === null || p.markPrice === null) return null;
  if (dist === null || !Number.isFinite(dist) || dist <= 0) return null;
  const verb = p.side === 'LONG' ? 'fall' : 'rise';
  return `${p.symbol} would have to ${verb} ${fmtPct(dist, { signed: false, digits: 1 })} from the anchored mark to ${fmtPrice(liq.price)} before the keeper can close this.`;
}

/** $1.24M / $831K / $412.50, for stat surfaces */
export function fmtUsdCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return fmtUsd(n);
}

/** 1.2M / 84.1K plain */
export function fmtCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${new Intl.NumberFormat('en-US').format(abs)}`;
}

/* ---------------------------------------------------------------------------
 * The percent precision law.
 *
 * Percentages here span six orders of magnitude: a 12.34% daily move and a
 * 0.0048% hourly funding rate are both "a percent". A fixed two decimals
 * flattens the funding rate to 0.00%; a fixed four pads the daily move to
 * 12.3400%. Neither is a number a trader would write. The law keeps three
 * significant digits, floors at two decimals so ordinary percentages keep
 * their familiar shape, and stops at six -- the same resolution as money.
 *
 * A caller may still pin `digits` where a column has to align, but no surface
 * needs to hand-tune precision to avoid a lie.
 * ------------------------------------------------------------------------ */

const PCT_SIG_DIGITS = 3;
const PCT_MAX_DECIMALS = 6;
const PCT_EPSILON = 0.5 * Math.pow(10, -PCT_MAX_DECIMALS);

function pctDecimals(abs: number): number {
  if (!(abs > 0)) return 2;
  const forSignificance = PCT_SIG_DIGITS - 1 - Math.floor(Math.log10(abs));
  return Math.min(PCT_MAX_DECIMALS, Math.max(2, forSignificance));
}

/** +1.24% / -0.80% / +0.0048%, always signed unless signed=false; "--" when value is null or undefined */
export function fmtPct(n: number | null | undefined, opts?: { signed?: boolean; digits?: number }): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '--';
  const signed = opts?.signed ?? true;
  const sign = n < 0 ? '-' : '+';
  const abs = Math.abs(n);
  if (n !== 0 && abs < PCT_EPSILON) {
    // Below the law's resolution but not zero: say which side of zero it is
    // on rather than rounding a live rate away.
    const dust = n < 0 ? '>-0.000001%' : '<0.000001%';
    return signed ? dust : '<0.000001%';
  }
  const digits = opts?.digits ?? pctDecimals(abs);
  const body = `${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: Math.min(2, digits),
    maximumFractionDigits: digits,
  }).format(abs)}%`;
  if (!signed) return body;
  return `${sign}${body}`;
}

/**
 * Distance from the mark to the liquidation threshold.
 *
 * The distance is SIGNED at source (`liqDistancePct`): positive is room left
 * before the threshold, zero or negative means the mark has already reached
 * it and the position is waiting on the keeper's next sweep. A magnitude
 * would print "5.00% away" for a position that is 5% PAST liquidating --
 * false comfort at the one moment the number is load-bearing -- so that state
 * gets the same words the contract's ALWAYS case already uses.
 */
export function fmtLiqDistance(
  pct: number | null | undefined,
  opts?: { digits?: number; suffix?: string },
): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '--';
  if (pct <= 0) return 'at risk';
  return `${fmtPct(pct, { signed: false, digits: opts?.digits })}${opts?.suffix ?? ''}`;
}

/**
 * Signed USD for PnL: +$12.40 / -$3.10 / -$0.0055 / $0.00.
 *
 * Exact zero is unsigned, because a flat position has no direction. Every
 * other value carries its sign, and no live value is ever rounded into
 * looking flat.
 */
export function fmtPnl(n: number): string {
  if (!Number.isFinite(n)) return '--';
  if (n === 0) return '$0.00'; // covers -0: Object.is aside, -0 === 0
  const abs = Math.abs(n);
  if (abs < MONEY_EPSILON) return moneyDust(n);
  return `${n < 0 ? '-' : '+'}$${moneyBody(abs)}`;
}

/** 0x1a2b…c3d4 */
export function shortAddr(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}\u2026${addr.slice(-4)}`;
}

/** Seconds since a unix-seconds timestamp, clamped at 0 */
export function secsSince(unixSec: number, nowMs?: number): number {
  const now = nowMs ?? Date.now();
  return Math.max(0, Math.round(now / 1000 - unixSec));
}

/** "2s" / "3m" / "1h 4m" / "2d" */
export function timeAgo(unixSec: number, nowMs?: number): string {
  const s = secsSince(unixSec, nowMs);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * The clock time a thing happened, in the reader's own timezone:
 * "20 Aug 2026, 14:32:07".
 *
 * WHY BOTH THIS AND timeAgo EXIST. "4h 21m" answers how fresh something is and
 * nothing else. A trader reconciling a fill against a chart, an explorer tab or
 * their own notes needs the stamp itself, to the second, because that is what
 * the block carries and what every other tool will show them.
 */
export function fmtStamp(unixSec: number): string {
  if (!Number.isFinite(unixSec)) return '--';
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/** How long a span lasted, from its length in seconds: "3d 4h" / "5h 12m" / "42m" / "18s" */
export function fmtHeld(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '--';
  let s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** "02:13:45" countdown to a unix-seconds target; "00:00:00" when passed */
export function fmtCountdown(targetUnixSec: number, nowMs?: number): string {
  const now = nowMs ?? Date.now();
  let s = Math.max(0, Math.floor(targetUnixSec - now / 1000));
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/** "1d 14h" / "5h 12m" / "42m" / "<1m" remaining until a unix-seconds target */
export function fmtDurationShort(targetUnixSec: number, nowMs?: number): string {
  const now = nowMs ?? Date.now();
  let s = Math.max(0, Math.floor(targetUnixSec - now / 1000));
  if (s < 60) return '<1m';
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Percent move of the perp mark vs the last completed cash close */
export function sinceCashClosePct(mark: number, cashClose: number): number {
  if (!(cashClose > 0)) return 0;
  return ((mark - cashClose) / cashClose) * 100;
}

/** Tailwind text class for a signed value: up, down, or neutral (null-safe) */
export function signCls(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'text-muted-foreground';
  if (n > 0) return 'text-long';
  if (n < 0) return 'text-short';
  return 'text-muted-foreground';
}

/**
 * Est. liquidation preview.
 *
 * The frontend does not model protocol economics. This is the canonical
 * law from `@midnat/protocol-math` -- the same function the API, the
 * Scenario Engine and the liquidation keeper run -- evaluated with zero
 * accrued funding, which is exactly the position's state at t=0.
 *
 * `maintenanceMarginBps` is the DEPLOYED requirement for the market, and
 * must be taken from the market's tier rather than assumed.
 *
 * Returns null when no positive mark expresses the threshold, so a caller
 * can render an honest dash instead of a fabricated 0.00.
 *
 * The inputs are re-checked here rather than trusted from the schema: the
 * requirement arrives over the wire, and a payload that omits it (an older
 * cached response, a server out of contract) must cost the trader an
 * estimate, not the whole ticket. Nothing is substituted for a missing
 * requirement -- a guessed maintenance margin is exactly the class of
 * invention this estimate exists to eliminate.
 */
export function estLiqPrice(args: {
  entry: number;
  side: 'LONG' | 'SHORT';
  leverage: number;
  collateralUsd: number;
  maintenanceMarginBps: number;
}): number | null {
  const usable =
    Number.isFinite(args.entry) &&
    args.entry > 0 &&
    Number.isFinite(args.collateralUsd) &&
    args.collateralUsd > 0 &&
    Number.isFinite(args.leverage) &&
    args.leverage > 0 &&
    Number.isInteger(args.maintenanceMarginBps) &&
    args.maintenanceMarginBps > 0;
  if (!usable) return null;
  const draft = {
    side: args.side,
    entryPrice: args.entry,
    collateralUsd: args.collateralUsd,
    leverage: args.leverage,
    maintenanceMarginBps: args.maintenanceMarginBps,
  };
  // `collateralUsd > 0` is not the same question as "is this a position".
  // A float can be positive and still round to zero size in the venue's E6
  // precision, and the canonical law is undefined -- it throws -- for a draft
  // with no units. Inside a render that exception is not a caught error, it is
  // the whole order ticket replaced by an error boundary while the trader is
  // typing. Ask first; an estimate that cannot exist is null, like every other
  // unusable input here.
  if (!draftFillability(draft).ok) return null;
  return draftLiquidationPrice(draft);
}
