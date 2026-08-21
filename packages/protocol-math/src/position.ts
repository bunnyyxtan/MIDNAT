/**
 * Dollar-denominated bridge over the canonical liquidation law.
 *
 * The off-chain engine and the UI both speak floating dollars; the protocol
 * speaks E6/E8 integers. Everything in this file converts at the boundary and
 * runs the SAME integer law underneath, so a surface that uses these helpers
 * cannot drift from `MidnatClearingHouse`.
 *
 * No product surface may restate these equations. Import them.
 */

import { e8ToPrice, priceToE8, usdToE6, e6ToUsd } from './fixed-point';
import {
  type CanonicalPosition,
  type LiquidationSettlement,
  type Side,
  equityE6At,
  isLiquidatableAt,
  liquidationPayoutAtThresholdE6,
  liquidationThreshold,
  maintenanceMarginE6,
  settleLiquidation,
  unitsE6For,
  unitsE6OrNull,
} from './liquidation';

/**
 * A position as the off-chain engine stores it (floating dollars), plus the
 * deployed maintenance requirement for its market.
 */
export interface UsdPosition {
  readonly side: Side;
  /** Execution price the position opened at. */
  readonly entryPrice: number;
  /** Notional fixed at open. */
  readonly sizeUsd: number;
  /** Collateral posted at open. */
  readonly collateralUsd: number;
  /** Funding accrued so far, positive = the trader owes. Defaults to 0. */
  readonly fundingPaidUsd?: number;
  /** Deployed maintenance requirement for the market, bps of open notional. */
  readonly maintenanceMarginBps: number;
}

/** Lift a stored dollar position into the exact integer representation. */
export function canonicalPosition(p: UsdPosition): CanonicalPosition {
  const sizeE6 = usdToE6(p.sizeUsd);
  const execE8 = priceToE8(p.entryPrice);
  return {
    side: p.side,
    sizeE6,
    collateralE6: usdToE6(p.collateralUsd),
    // Units are not stored off-chain; they are DERIVED exactly as the
    // clearing house derives them at open, from the same two inputs.
    unitsE6: unitsE6For(p.side, sizeE6, execE8),
    fundingOwedE6: usdToE6(p.fundingPaidUsd ?? 0),
    maintenanceMarginBps: p.maintenanceMarginBps,
  };
}

/**
 * The canonical liquidation price in dollars: the mark at which equity
 * reaches the deployed maintenance requirement.
 *
 * Returns `null` for the two degenerate cases the contract encodes as 0
 * (a LONG no positive mark can liquidate, a SHORT already past its
 * threshold). Callers that must emit a number use
 * {@link canonicalLiquidationPriceOrZero}, which reproduces the contract's
 * 0 convention.
 */
export function canonicalLiquidationPrice(p: UsdPosition): number | null {
  const threshold = liquidationThreshold(canonicalPosition(p));
  return threshold.kind === 'PRICE' ? e8ToPrice(threshold.priceE8) : null;
}

/** Contract-compatible variant: the degenerate cases collapse to 0, as on chain. */
export function canonicalLiquidationPriceOrZero(p: UsdPosition): number {
  return canonicalLiquidationPrice(p) ?? 0;
}

/** Maintenance requirement in dollars for a stored position. */
export function canonicalMaintenanceMarginUsd(p: UsdPosition): number {
  return e6ToUsd(maintenanceMarginE6(usdToE6(p.sizeUsd), p.maintenanceMarginBps));
}

/** Canonical equity at a mark: collateral + PnL - funding owed. */
export function canonicalEquityUsd(p: UsdPosition, markPrice: number): number {
  return e6ToUsd(equityE6At(canonicalPosition(p), priceToE8(markPrice)));
}

/**
 * THE trigger. The liquidation engine must ask this question and nothing
 * else -- never "has the mark crossed a price we stored at open".
 */
export function isLiquidatableAtPrice(p: UsdPosition, markPrice: number): boolean {
  return isLiquidatableAt(canonicalPosition(p), priceToE8(markPrice));
}

/** Liquidation settlement in dollars, mirroring the contract's fee and payout. */
export interface UsdLiquidationSettlement {
  readonly equityUsd: number;
  readonly liqFeeUsd: number;
  readonly payoutUsd: number;
  readonly shortfallUsd: number;
  readonly realizedPnlUsd: number;
}

export function settleLiquidationUsd(
  p: UsdPosition,
  markPrice: number,
  liqFeeBps: number,
): UsdLiquidationSettlement {
  const s: LiquidationSettlement = settleLiquidation(
    canonicalPosition(p),
    priceToE8(markPrice),
    liqFeeBps,
  );
  return {
    equityUsd: e6ToUsd(s.equityE6),
    liqFeeUsd: e6ToUsd(s.liqFeeE6),
    payoutUsd: e6ToUsd(s.payoutE6),
    shortfallUsd: e6ToUsd(s.shortfallE6),
    realizedPnlUsd: e6ToUsd(s.realizedPnlE6),
  };
}

/**
 * Settlement exactly AT the canonical threshold, for projections and
 * explanations: equity is the maintenance requirement, the protocol takes
 * its liquidation fee from it, and the trader keeps the remainder.
 *
 * This is what a liquidation costs when the keeper fires on the crossing
 * tick. A real liquidation against a gapped mark settles at that mark and
 * can be worse; use `settleLiquidationUsd` for that.
 */
export function settleAtThresholdUsd(
  p: UsdPosition,
  liqFeeBps: number,
): UsdLiquidationSettlement {
  const sizeE6 = usdToE6(p.sizeUsd);
  const mm = maintenanceMarginE6(sizeE6, p.maintenanceMarginBps);
  const payout = liquidationPayoutAtThresholdE6(sizeE6, p.maintenanceMarginBps, liqFeeBps);
  return {
    equityUsd: e6ToUsd(mm),
    liqFeeUsd: e6ToUsd(mm - payout),
    payoutUsd: e6ToUsd(payout),
    shortfallUsd: 0,
    realizedPnlUsd: e6ToUsd(payout - usdToE6(p.collateralUsd)),
  };
}

/**
 * Notional the engine books for a given collateral and leverage.
 *
 * Exported so the order ticket sizes a draft exactly as the open path will,
 * to the cent. If these two ever disagree the ticket's liquidation estimate
 * stops matching the position it becomes.
 */
export function notionalUsd(collateralUsd: number, leverage: number): number {
  return Math.round(collateralUsd * leverage * 100) / 100;
}

/** A not-yet-open order, as the ticket knows it. */
export interface UsdDraft {
  readonly side: Side;
  /** Expected execution price (quote), not the mid. */
  readonly entryPrice: number;
  readonly collateralUsd: number;
  readonly leverage: number;
  readonly maintenanceMarginBps: number;
}

/**
 * Pre-trade liquidation estimate: the same law with zero accrued funding,
 * which is exactly the position's state at t=0. Any later divergence is
 * funding, and is therefore real rather than an artifact of a second formula.
 */
export function draftLiquidationPrice(d: UsdDraft): number | null {
  return canonicalLiquidationPrice(draftAsPosition(d));
}

/**
 * Whether a draft is a position at all in the venue's own integer precision,
 * asked before any estimate is derived from it.
 *
 * A trader who types dust -- $0.00000001 of collateral -- has not asked for a
 * small position. Rounded into E6, that draft has zero size, and size zero has
 * no units, no liquidation price and no equity: the laws below it are not
 * conservative for such a draft, they are undefined. The honest answer is that
 * this is not yet a trade, which is what this function reports so the display
 * layer can say so instead of deriving nonsense or throwing.
 *
 * This is a precision floor, not the venue's minimum. The clearing house
 * enforces `minCollateralE6` and `minSizeE6`, both far above dust; a draft can
 * be perfectly representable here and still be refused there. Mirroring those
 * minimums is `pretradeOpen`'s job, and it states them in the contract's own
 * order.
 *
 * The order of the checks below is DERIVATION order -- each step is what the
 * next one needs in order to exist -- and deliberately not the contract's
 * refusal order, which starts at market mode and the minimums above. A caller
 * that needs to tell a trader *why the venue said no* must ask `pretradeOpen`;
 * this function only answers whether there is a position here to price.
 */
export type DraftFillability =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /**
       * `PRICE_UNUSABLE` -- no positive execution price to derive from.
       * `SIZE_ROUNDS_TO_ZERO` -- the notional is below one E6 unit.
       * `UNITS_ROUND_TO_ZERO` -- a representable notional that still buys no
       * units at this price (a real possibility for expensive symbols).
       * `MAINTENANCE_UNUSABLE` -- the maintenance requirement carried by the
       * draft is not one the law accepts (`maintenanceMarginE6` requires a
       * non-negative integer). This is a payload fault, not something the
       * trader typed, and callers must not describe it as one.
       */
      readonly reason:
        | 'PRICE_UNUSABLE'
        | 'SIZE_ROUNDS_TO_ZERO'
        | 'UNITS_ROUND_TO_ZERO'
        | 'MAINTENANCE_UNUSABLE';
    };

export function draftFillability(d: UsdDraft): DraftFillability {
  if (!Number.isFinite(d.entryPrice) || d.entryPrice <= 0) {
    return { ok: false, reason: 'PRICE_UNUSABLE' };
  }
  if (!Number.isFinite(d.collateralUsd) || !Number.isFinite(d.leverage)) {
    return { ok: false, reason: 'SIZE_ROUNDS_TO_ZERO' };
  }
  const p = draftAsPosition(d);
  const sizeE6 = usdToE6(p.sizeUsd);
  if (sizeE6 <= 0n) return { ok: false, reason: 'SIZE_ROUNDS_TO_ZERO' };
  const execE8 = priceToE8(p.entryPrice);
  if (execE8 <= 0n) return { ok: false, reason: 'PRICE_UNUSABLE' };
  if (unitsE6OrNull(p.side, sizeE6, execE8) === null) {
    return { ok: false, reason: 'UNITS_ROUND_TO_ZERO' };
  }
  // The maintenance requirement is the last thing the liquidation law reads,
  // and it throws on anything that is not a non-negative integer. An asking
  // form that stayed silent about it would be an asking form its own caller
  // could still crash behind.
  if (!Number.isInteger(p.maintenanceMarginBps) || p.maintenanceMarginBps < 0) {
    return { ok: false, reason: 'MAINTENANCE_UNUSABLE' };
  }
  return { ok: true };
}

/** The position a draft becomes at fill, used by both the estimate and its tests. */
export function draftAsPosition(d: UsdDraft): UsdPosition {
  return {
    side: d.side,
    entryPrice: d.entryPrice,
    sizeUsd: notionalUsd(d.collateralUsd, d.leverage),
    collateralUsd: d.collateralUsd,
    fundingPaidUsd: 0,
    maintenanceMarginBps: d.maintenanceMarginBps,
  };
}
