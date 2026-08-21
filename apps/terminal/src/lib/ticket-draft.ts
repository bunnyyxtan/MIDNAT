/**
 * The order ticket draft, hoisted out of the ticket component so the same
 * brain serves the desktop aside and the mobile trade sheet, and so a draft
 * survives sheet dismissal and rotation (DESIGN-MOBILE.md §7).
 */
export type TicketOrderType = 'MARKET' | 'LIMIT';
export type TicketSide = 'LONG' | 'SHORT';

export interface TicketDraft {
  orderType: TicketOrderType;
  side: TicketSide;
  collateralStr: string;
  limitStr: string;
  leverage: number;
  /**
   * How long a LIMIT order should rest, in seconds. 0 means
   * good-till-cancelled.
   *
   * A LIFETIME, not a timestamp. The contract stores an absolute unix second,
   * but a draft outlives the moment it was written -- it survives sheet
   * dismissal and rotation -- and a stored timestamp would age on screen until
   * it fell into the past and started reverting. The absolute stamp is built
   * from this at submit time by `expiryTimestamp`.
   */
  expirySeconds: number;
  /**
   * Which market the draft was written for. A mismatch against the mounted
   * ticket's market marks the limit price as stale, so the ticket rebases it
   * on the new mark in one coordinated transition (architect review fix).
   */
  symbol: string;
}

export const DEFAULT_TICKET_DRAFT: TicketDraft = {
  orderType: 'MARKET',
  side: 'LONG',
  collateralStr: '1',
  limitStr: '',
  leverage: 1,
  expirySeconds: 0,
  symbol: '',
};

export interface ParsedTicketDraft {
  side: TicketSide;
  orderType: TicketOrderType;
  leverage: number;
  /** NaN when the collateral field does not parse to a positive number. */
  collateral: number;
  /** Only meaningful for LIMIT drafts; null when absent or unparsable. */
  limitPrice: number | null;
  /** Complete enough to analyze. Blocked or halted markets are still valid:
   * the engine explains WHY an order would be rejected, which is exactly
   * when a trader most needs the intelligence surface (V2 §35). */
  valid: boolean;
}

/** One shared parse of the raw draft strings for every intelligence surface. */
export function parseTicketDraft(draft: TicketDraft): ParsedTicketDraft {
  const collateralRaw = Number.parseFloat(draft.collateralStr);
  const collateral =
    Number.isFinite(collateralRaw) && collateralRaw > 0 ? collateralRaw : Number.NaN;
  const limitRaw = Number.parseFloat(draft.limitStr);
  const limitPrice =
    draft.orderType === 'LIMIT' && Number.isFinite(limitRaw) && limitRaw > 0
      ? limitRaw
      : null;
  const valid =
    Number.isFinite(collateral) &&
    draft.leverage >= 1 &&
    (draft.orderType === 'LIMIT' ? limitPrice !== null : true);
  return {
    side: draft.side,
    orderType: draft.orderType,
    leverage: draft.leverage,
    collateral,
    limitPrice,
    valid,
  };
}
