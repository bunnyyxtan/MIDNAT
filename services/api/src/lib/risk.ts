/**
 * Server-side entry point to THE canonical liquidation law.
 *
 * This module owns no economics. It resolves a market's DEPLOYED risk
 * parameters from the registry tier and hands them to
 * `@midnat/protocol-math`, which mirrors `MidnatClearingHouse` bit-for-bit.
 * Every server surface -- open path, limit fills, the liquidation sweep,
 * order intelligence, Ask MIDNAT, the Scenario Engine -- must come through
 * here, so there is exactly one answer to "when is this position liquidated".
 *
 * The pre-2.0 shortcut -- a fixed fraction of collateral scaled by inverse
 * leverage -- is deleted, not deprecated. It ignored the deployed
 * maintenance requirement, ignored funding, and quoted a price the protocol
 * would not honour.
 */

import {
  type UsdDraft,
  type UsdLiquidationSettlement,
  type UsdPosition,
  canonicalEquityUsd,
  canonicalLiquidationPrice,
  canonicalLiquidationPriceOrZero,
  canonicalMaintenanceMarginUsd,
  canonicalPosition,
  draftLiquidationPrice,
  e8ToPrice,
  isLiquidatableAtPrice,
  liquidationThreshold,
  liqFeeBpsForTier,
  maintenanceMarginBpsForTier,
  notionalUsd,
  settleAtThresholdUsd,
  settleLiquidationUsd,
} from "@midnat/protocol-math";
import { getMarket } from "./registry";

/**
 * Version stamp carried by receipts and intelligence context hashes.
 * 2.0.0: liquidation is the deployed maintenance-margin law, not a
 * leverage approximation. The bump is deliberate -- anything that pinned
 * 1.x pinned numbers the protocol would not honour.
 */
export const RISK_ENGINE_VERSION = "midnat-risk-engine/2.0.0";

/** Thrown when risk math is requested for a symbol the registry does not list. */
export class UnknownMarket extends Error {
  constructor(readonly symbol: string) {
    super(`No deployed risk parameters for ${symbol}`);
    this.name = "UnknownMarket";
  }
}

/** Deployed maintenance requirement (bps of open notional) for a market. */
export function maintenanceMarginBpsFor(symbol: string): number {
  const def = getMarket(symbol);
  if (!def) throw new UnknownMarket(symbol);
  return maintenanceMarginBpsForTier(def.tier);
}

/** Deployed liquidation fee (bps of open notional) for a market. */
export function liqFeeBpsFor(symbol: string): number {
  const def = getMarket(symbol);
  if (!def) throw new UnknownMarket(symbol);
  return liqFeeBpsForTier(def.tier);
}

/** The stored fields the canonical law needs from an open position. */
export interface RiskPosition {
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  sizeUsd: number;
  collateralUsd: number;
  /** Accrued funding, positive = the trader owes. Absent means none accrued. */
  fundingPaid?: number;
}

/**
 * Narrow a stored position row into the fields the canonical law reads.
 * Units and the maintenance requirement are DERIVED, never stored, so a row
 * can never carry a liquidation threshold that disagrees with the protocol.
 */
export function riskFromRow(row: {
  symbol: string;
  side: string;
  entryPrice: number;
  sizeUsd: number;
  collateralUsd: number;
  fundingPaid: number;
}): RiskPosition {
  return {
    symbol: row.symbol,
    side: row.side === "LONG" ? "LONG" : "SHORT",
    entryPrice: row.entryPrice,
    sizeUsd: row.sizeUsd,
    collateralUsd: row.collateralUsd,
    fundingPaid: row.fundingPaid,
  };
}

/**
 * The same narrowing for a row read off the chain, where the funding charge
 * can be unreadable.
 *
 * Null in, null out. Substituting 0 for an unreadable charge quotes a
 * liquidation threshold that is wrong in the trader's favour, which is the
 * worst direction for that number to be wrong in: it says there is more room
 * than there is. A caller that gets null must say the threshold is unknown
 * rather than draw one.
 */
export function riskFromChainRow(row: {
  symbol: string;
  side: string;
  entryPrice: number;
  sizeUsd: number;
  collateralUsd: number;
  fundingPaid: number | null;
}): RiskPosition | null {
  if (row.fundingPaid === null) return null;
  return riskFromRow({ ...row, fundingPaid: row.fundingPaid });
}

/** Lift a stored position into the canonical representation. */
export function asUsdPosition(p: RiskPosition): UsdPosition {
  return {
    side: p.side,
    entryPrice: p.entryPrice,
    sizeUsd: p.sizeUsd,
    collateralUsd: p.collateralUsd,
    fundingPaidUsd: p.fundingPaid ?? 0,
    maintenanceMarginBps: maintenanceMarginBpsFor(p.symbol),
  };
}

/**
 * THE liquidation price: the mark at which canonical equity reaches the
 * deployed maintenance requirement, given funding accrued so far.
 *
 * Deliberately unrounded. The contract's threshold carries a one-tick
 * correction that makes the price itself satisfy the liquidation
 * inequality; rounding it to cents would quote a price that does not.
 *
 * Returns 0 in the two degenerate cases the contract also encodes as 0
 * (a LONG no positive mark can liquidate, a SHORT already past threshold).
 */
export function liquidationPriceFor(p: RiskPosition): number {
  return canonicalLiquidationPriceOrZero(asUsdPosition(p));
}

/** Same threshold, but `null` rather than 0 when no price can express it. */
export function liquidationPriceOrNull(p: RiskPosition): number | null {
  return canonicalLiquidationPrice(asUsdPosition(p));
}

/**
 * The threshold shaped for a screen or an answer.
 *
 * The contract collapses two OPPOSITE degenerate cases into the same 0: a
 * LONG no positive mark can liquidate, and a SHORT that is already past its
 * threshold. Rendering that 0 through a price formatter tells the trader the
 * position liquidates at $0.00 -- reassuring nonsense in the first case,
 * dangerous nonsense in the second. Every display surface consumes this
 * instead, so the state travels with the number.
 */
export type LiquidationDisplay =
  | { state: "PRICE"; price: number }
  | { state: "UNREACHABLE"; price: null }
  | { state: "ALWAYS"; price: null };

export function liquidationDisplayFor(p: RiskPosition): LiquidationDisplay {
  const threshold = liquidationThreshold(canonicalPosition(asUsdPosition(p)));
  switch (threshold.kind) {
    case "PRICE":
      return { state: "PRICE", price: e8ToPrice(threshold.priceE8) };
    case "UNREACHABLE":
      return { state: "UNREACHABLE", price: null };
    case "ALWAYS":
      return { state: "ALWAYS", price: null };
  }
}

/**
 * THE trigger the liquidation engine evaluates: equity <= maintenance at the
 * current mark, with funding accrued to now. Never "did the mark cross a
 * number we stored at open" -- that number goes stale as funding accrues.
 */
export function isLiquidatable(p: RiskPosition, markUsd: number): boolean {
  return isLiquidatableAtPrice(asUsdPosition(p), markUsd);
}

/** Canonical equity at a mark: collateral + PnL - funding owed. */
export function equityFor(p: RiskPosition, markUsd: number): number {
  return canonicalEquityUsd(asUsdPosition(p), markUsd);
}

/** Deployed maintenance requirement in dollars for a position. */
export function maintenanceMarginFor(p: RiskPosition): number {
  return canonicalMaintenanceMarginUsd(asUsdPosition(p));
}

/** Liquidation settlement at a mark, mirroring the contract's fee and payout. */
export function settleLiquidationFor(
  p: RiskPosition,
  markUsd: number,
): UsdLiquidationSettlement {
  return settleLiquidationUsd(asUsdPosition(p), markUsd, liqFeeBpsFor(p.symbol));
}

/**
 * Settlement AT the canonical threshold: what a liquidation costs when the
 * keeper fires on the crossing tick. Projections and explanations use this
 * so they agree with the engine instead of reporting a total wipe.
 */
export function settleAtThresholdFor(p: RiskPosition): UsdLiquidationSettlement {
  return settleAtThresholdUsd(asUsdPosition(p), liqFeeBpsFor(p.symbol));
}

/** A not-yet-open order, as the open and fill paths know it. */
export interface RiskDraft {
  symbol: string;
  side: "LONG" | "SHORT";
  /** Expected or actual execution price -- never the mid. */
  entryPrice: number;
  collateralUsd: number;
  leverage: number;
}

/**
 * Pre-trade liquidation estimate: the canonical law with zero accrued
 * funding, which is exactly the position's state at t=0.
 */
export function draftLiquidationPriceFor(d: RiskDraft): number {
  const draft: UsdDraft = {
    side: d.side,
    entryPrice: d.entryPrice,
    collateralUsd: d.collateralUsd,
    leverage: d.leverage,
    maintenanceMarginBps: maintenanceMarginBpsFor(d.symbol),
  };
  return draftLiquidationPrice(draft) ?? 0;
}

/** Notional the engine books for a collateral/leverage pair. Re-exported so
 * callers size drafts exactly as the open path does. */
export { notionalUsd };
