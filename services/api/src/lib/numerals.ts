/**
 * Display numerals for trader-facing prose.
 *
 * A deterministic answer once told a trader that funding was running at
 * "0.0048000000000000004% per hour". The number was true: it is what
 * `0.0048` looks like when a binary float is interpolated straight into a
 * string. It was also unreadable, and it advertised that nobody had decided
 * how the product writes numbers.
 *
 * This module is that decision, in one place. It is display only -- it never
 * changes a value, and nothing that computes economics imports it. Callers
 * keep the exact value for the numeric guardrail (which authorises what the
 * model may repeat) and use these helpers for the words.
 *
 * The laws:
 *
 *   MONEY   two decimals, the trader's unit. Below a cent, two significant
 *           digits down to the six decimals the collateral token has, so a
 *           live half-cent loss can never print as "$0.00" or "-$0.00".
 *
 *   PERCENT three significant digits, floored at two decimals so ordinary
 *           percentages keep their familiar shape and capped at six. A
 *           funding rate of 0.0048 prints 0.0048%; the contract's own clamp
 *           of 0.0125 prints 0.0125%; a 12.3456% move prints 12.35%.
 *
 *   BPS     an integer count of basis points. Fractions of a basis point are
 *           below anything the protocol stores.
 *
 * The app's `format.ts` carries the same two laws for the interface, so a
 * rate quoted in an answer and the same rate on the terminal read alike.
 */

const MONEY_MAX_DECIMALS = 6;
const MONEY_EPSILON = 0.5 * Math.pow(10, -MONEY_MAX_DECIMALS);
const PCT_SIG_DIGITS = 3;
const PCT_MAX_DECIMALS = 6;
const PCT_EPSILON = 0.5 * Math.pow(10, -PCT_MAX_DECIMALS);

function fixed(abs: number, maxDecimals: number): string {
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
    useGrouping: false,
  }).format(abs);
}

function moneyDecimals(abs: number): number {
  if (!(abs > 0) || abs >= 0.01) return 2;
  return Math.min(MONEY_MAX_DECIMALS, 1 - Math.floor(Math.log10(abs)));
}

function pctDecimals(abs: number): number {
  if (!(abs > 0)) return 2;
  return Math.min(
    PCT_MAX_DECIMALS,
    Math.max(2, PCT_SIG_DIGITS - 1 - Math.floor(Math.log10(abs))),
  );
}

/**
 * Money, sign leading the symbol: "$1234.56", "-$0.96", "-$0.0055".
 *
 * Grouping is deliberately off: these strings are read back by the numeric
 * guardrail and by the model, and a comma inside a number is one more thing
 * for both to get wrong.
 */
export function usdText(n: number): string {
  if (!Number.isFinite(n)) return "unavailable";
  if (n === 0) return "$0.00";
  const abs = Math.abs(n);
  // Below the token's own resolution, state the side of zero rather than
  // rounding a live amount away.
  if (abs < MONEY_EPSILON) return n < 0 ? "greater than -$0.000001" : "less than $0.000001";
  return `${n < 0 ? "-" : ""}$${fixed(abs, moneyDecimals(abs))}`;
}

/** Percent magnitude with its sign dropped: "0.0048%", "12.35%". */
export function pctText(n: number): string {
  if (!Number.isFinite(n)) return "unavailable";
  const abs = Math.abs(n);
  if (n !== 0 && abs < PCT_EPSILON) return "less than 0.000001%";
  return `${fixed(abs, pctDecimals(abs))}%`;
}

/** Percent carrying its sign: "+0.0048%", "-1.20%", "0.00%" for exact zero. */
export function signedPctText(n: number): string {
  if (!Number.isFinite(n)) return "unavailable";
  if (n === 0) return "0.00%";
  const body = pctText(n);
  if (body.startsWith("less than")) return n < 0 ? `greater than -0.000001%` : body;
  return `${n < 0 ? "-" : "+"}${body}`;
}

/** Basis points, always whole: "37 bps". */
export function bpsText(n: number): string {
  if (!Number.isFinite(n)) return "unavailable";
  return `${Math.round(n)} bps`;
}
