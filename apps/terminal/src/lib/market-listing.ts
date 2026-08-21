import type { Market } from '@midnat/api-client-react';

/**
 * The deployed clearing house carries fewer markets than the reference engine
 * prices. `chainListed` is the deployment's own fact and the only thing that
 * decides whether a position can ever be opened against a symbol.
 * `listingStatus` is the ENGINE's lifecycle: it reads ACTIVE for a symbol that
 * was never listed here, which is how four reference-only symbols reached the
 * app looking like markets that happened to be paused.
 *
 * Undefined is deliberately NOT reference-only. A response cached before the
 * field existed, or served by an older API during a rolling deploy, would
 * otherwise relabel every real market as untradable -- a false statement about
 * the venue. Execution stays safe in that window regardless: the ticket gates
 * on `canOpen`, and the contract refuses a call for a market it does not hold.
 */
export function isReferenceOnly(market: Pick<Market, 'chainListed'> | { chainListed?: boolean }): boolean {
  return market.chainListed === false;
}

/**
 * Which status chip a market row should display, in precedence order.
 *
 * NOT_LISTED wins over engine lifecycle chips: a market that was never
 * carried by the clearing house must not wear PAUSED (which implies it exists
 * here and is resting). HALTED and PAUSED are engine states and only apply to
 * chain-listed markets.
 */
export type MarketChip = 'NOT_LISTED' | 'HALTED' | 'PAUSED' | null;

export function marketChip(
  market: Pick<Market, 'chainListed' | 'state' | 'canOpen'> | { chainListed?: boolean; state: string; canOpen: boolean },
): MarketChip {
  if (isReferenceOnly(market)) return 'NOT_LISTED';
  if (market.state === 'HALTED') return 'HALTED';
  if (!market.canOpen) return 'PAUSED';
  return null;
}

/**
 * Split a flat market list into chain-listed and reference-only groups.
 * The markets page and the picker sheet both render two sections in this
 * order: listed markets first, then a labelled reference-only block.
 */
export function groupMarkets<T extends (Pick<Market, 'chainListed'> | { chainListed?: boolean })>(
  markets: T[],
): { listed: T[]; referenceOnly: T[] } {
  return {
    listed: markets.filter((m) => !isReferenceOnly(m)),
    referenceOnly: markets.filter(isReferenceOnly),
  };
}

/**
 * The markets a trader may act on: the Trade terminal's entire universe.
 *
 * Every Trade surface -- the desktop switcher, the mobile picker, deep-link
 * resolution -- derives its list from this one filter over the API's own
 * `chainListed`, which the server sets from the deployment manifest. There is
 * deliberately no second list of symbols anywhere in the client: one would let
 * the terminal disagree with the contract the moment a market is listed or
 * delisted on chain, and the terminal would have no way to know it was wrong.
 */
export function tradableMarkets<T extends (Pick<Market, 'chainListed'> | { chainListed?: boolean })>(
  markets: T[],
): T[] {
  return markets.filter((m) => !isReferenceOnly(m));
}

export type TradeSymbolResolution =
  | { kind: 'PENDING' }
  | { kind: 'OK' }
  | {
      kind: 'REDIRECT';
      to: string;
      /** The symbol the reader actually asked for, so the move can be explained. */
      requested: string;
      /**
       * REFERENCE_ONLY: priced here, never listed on the clearing house.
       * UNKNOWN: not a symbol this deployment carries at all.
       */
      reason: 'REFERENCE_ONLY' | 'UNKNOWN';
    };

/**
 * What /trade/:symbol should do with the symbol in the URL.
 *
 * A symbol the clearing house does not carry has no trading ticket to render,
 * in any form. A disabled ticket is not a safe compromise: it still presents
 * the symbol as a MIDNAT market that happens to be unavailable, which is a
 * false statement about the venue. Such a link resolves to a market that can
 * actually be traded, or to the Markets page when none can.
 *
 * PENDING while the list is empty: nothing is known yet, so nothing is
 * decided. An unknown symbol is only unknown once the list has arrived.
 *
 * The resolution carries WHY it moved. Landing on another market with no
 * explanation reads as the venue quietly ignoring the request -- the caller
 * uses `requested` and `reason` to say what happened.
 */
export function resolveTradeSymbol<T extends { symbol: string; chainListed?: boolean }>(
  markets: T[],
  symbol: string,
): TradeSymbolResolution {
  if (markets.length === 0) return { kind: 'PENDING' };
  const current = markets.find((m) => m.symbol === symbol);
  if (current !== undefined && !isReferenceOnly(current)) return { kind: 'OK' };
  const fallback = tradableMarkets(markets)[0];
  return {
    kind: 'REDIRECT',
    to: fallback ? `/trade/${fallback.symbol}` : '/markets',
    requested: symbol,
    reason: current === undefined ? 'UNKNOWN' : 'REFERENCE_ONLY',
  };
}

/**
 * The sentence shown when a link is moved off the symbol it asked for.
 *
 * It names the symbol, states the venue fact that decided it, and names
 * where the reader ended up. Nothing here is a guess: REFERENCE_ONLY means
 * the API returned the symbol with `chainListed: false`.
 */
export function unlistedRedirectMessage(
  requested: string,
  reason: 'REFERENCE_ONLY' | 'UNKNOWN',
  landedOn: string | null,
): string {
  const landing = landedOn === null ? 'Showing the markets list.' : `Showing ${landedOn}.`;
  return reason === 'REFERENCE_ONLY'
    ? `${requested} is priced here for reference only. The clearing house does not carry it, so no position can be opened against it. ${landing}`
    : `${requested} is not a market on this deployment. ${landing}`;
}

/**
 * Whether the 24h price change for a market row should be shown with
 * gain/loss colour. Reference-only symbols carry a real price but must not
 * read as live markets the trader can act on: the change is rendered muted
 * rather than coloured green or red.
 */
export function isPriceChangeColored(market: Pick<Market, 'chainListed'> | { chainListed?: boolean }): boolean {
  return !isReferenceOnly(market);
}
