/**
 * The anchored mark, and why it is not the price at the top of the screen.
 *
 * MIDNAT carries two prices on purpose. The live price comes from the engine,
 * which tracks the reference feed every couple of seconds, and it is what the
 * chart draws. The anchored mark is the last signed report posted to the
 * oracle contract on X Layer, and the clearing house prices against that
 * report and nothing else: fills, unrealized PnL, the liquidation threshold
 * and funding all read it. Between two posts the live price keeps moving
 * while the anchor holds, so the two numbers differ by design, and any
 * surface describing a position has to show the anchored one.
 *
 * This module is the only place that ages an anchor. The header stat and the
 * positions table both read it, so they cannot reach different conclusions
 * about the same report.
 */

export type AnchorState = 'FRESH' | 'AGING' | 'EXPIRED' | 'UNAVAILABLE';

/** The fields of a chain market read this module needs. */
export interface AnchorSource {
  readonly markPriceE8: bigint | null;
  readonly anchor: { readonly timestamp: number };
  readonly rules: { readonly maxPriceAgeSec: number };
}

export interface AnchorReadout {
  /** What the contract answers right now. null when it refuses to price. */
  readonly price: number | null;
  /** Seconds since the report was signed. null when nothing was ever posted. */
  readonly ageSec: number | null;
  readonly state: AnchorState;
  /** The contract's own ceiling: past this age it stops pricing the market. */
  readonly maxAgeSec: number | null;
}

/**
 * Age of the anchored report in whole seconds. A browser clock running behind
 * the signer's would read as a negative age, and a report cannot come from the
 * future, so zero is the floor.
 */
export function anchorAgeSec(anchoredAtSec: number | null, nowMs: number): number | null {
  if (anchoredAtSec === null || !Number.isFinite(anchoredAtSec) || anchoredAtSec <= 0) return null;
  const age = Math.floor(nowMs / 1000) - anchoredAtSec;
  return age < 0 ? 0 : age;
}

/**
 * FRESH until half the contract's window has passed, because the poster aims
 * to land a new report well inside it: crossing the halfway mark means a post
 * was missed. EXPIRED is the contract's own boundary, where it stops pricing.
 */
export function anchorStateOf(ageSec: number | null, maxAgeSec: number | null): AnchorState {
  if (ageSec === null || maxAgeSec === null || maxAgeSec <= 0) return 'UNAVAILABLE';
  if (ageSec >= maxAgeSec) return 'EXPIRED';
  if (ageSec >= maxAgeSec / 2) return 'AGING';
  return 'FRESH';
}

export function anchorReadout(
  market: AnchorSource | null | undefined,
  nowMs: number,
): AnchorReadout {
  if (!market) return { price: null, ageSec: null, state: 'UNAVAILABLE', maxAgeSec: null };
  const maxAgeSec = market.rules.maxPriceAgeSec > 0 ? market.rules.maxPriceAgeSec : null;
  const ageSec = anchorAgeSec(market.anchor.timestamp, nowMs);
  const price = market.markPriceE8 === null ? null : Number(market.markPriceE8) / 1e8;
  const byClock = anchorStateOf(ageSec, maxAgeSec);
  // The chain outranks the browser clock in both directions.
  //
  // A refusal to price is the contract's own answer, so it is EXPIRED whatever
  // our arithmetic says. But a price the contract DID return was accepted
  // against the chain's clock, not ours, so a browser running fast must not
  // announce a refusal that has not happened. The strongest honest reading
  // there is AGING; if the report really has aged out, the next read comes
  // back with no price and the state says EXPIRED on the chain's authority.
  const state =
    price === null
      ? ageSec === null
        ? 'UNAVAILABLE'
        : 'EXPIRED'
      : byClock === 'EXPIRED'
        ? 'AGING'
        : byClock;
  return { price, ageSec, state, maxAgeSec };
}

/**
 * How far the live price has travelled since the anchor was posted, in bps.
 * This is the gap a trader sees between the header and their position row.
 */
export function anchorDeltaBps(
  anchorPrice: number | null,
  livePrice: number | null,
): number | null {
  if (anchorPrice === null || livePrice === null) return null;
  if (!Number.isFinite(anchorPrice) || !Number.isFinite(livePrice)) return null;
  if (anchorPrice <= 0) return null;
  return ((livePrice - anchorPrice) / anchorPrice) * 10_000;
}
