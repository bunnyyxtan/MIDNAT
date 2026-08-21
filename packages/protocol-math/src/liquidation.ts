/**
 * THE canonical liquidation law. One specification, mirrored bit-for-bit from
 * the deployed clearing house; every product surface must consume this module
 * rather than restate the economics.
 *
 * Source of truth: contracts/src/MidnatClearingHouse.sol
 *   - `liquidate()`            :577-610  the law itself
 *   - `liquidationPriceE8()`   :749-770  the displayed threshold
 *   - `_unitsFor()`            :881-885  units fixed at open
 *   - `_pnlOf()`               :889-893  one PnL law
 *   - `_fundingOwed()`         :898-903  funding owed over an index delta
 *   - `maintenanceMarginE6()`  :737-741  maintenance requirement
 *
 * The law, in one line:
 *
 *   liquidatable  <=>  equity <= maintenanceMargin
 *   equity        =    collateral + pnl(mark) - fundingOwed
 *   maintenance   =    ceil(sizeE6 * maintenanceMarginBps / 1e4)
 *
 * `size` is the notional FIXED AT OPEN (`Position.sizeE6`), so the
 * maintenance requirement does not move with the mark. `units` are likewise
 * fixed at open, which is what makes the threshold invertible into a price.
 *
 * Deliberately absent: any leverage shortcut. A displayed liquidation price
 * is the mark at which canonical equity reaches the deployed maintenance
 * requirement -- never `entry * (1 +/- k / leverage)`.
 */

import { BPS, FUNDING_DIVISOR, PRICE_SCALE, ceilDiv } from './fixed-point';

export type Side = 'LONG' | 'SHORT';

/** A position expressed exactly as the clearing house stores it. */
export interface CanonicalPosition {
  readonly side: Side;
  /** `Position.sizeE6`: notional fixed at open. */
  readonly sizeE6: bigint;
  /** `Position.collateralE6`: collateral posted at open (fees excluded). */
  readonly collateralE6: bigint;
  /** `Position.unitsE6`: units fixed at open. */
  readonly unitsE6: bigint;
  /** Funding owed right now, E6, positive = the trader owes. */
  readonly fundingOwedE6: bigint;
  /** Deployed maintenance requirement for this market, bps of open notional. */
  readonly maintenanceMarginBps: number;
}

/**
 * The liquidation threshold. The contract returns 0 for two opposite
 * degenerate cases; this type keeps them apart so a "0.00" can never reach a
 * screen as if it were a price.
 */
export type LiquidationThreshold =
  | { readonly kind: 'PRICE'; readonly priceE8: bigint }
  /** LONG only: no positive mark can liquidate (collateral exceeds notional). */
  | { readonly kind: 'UNREACHABLE' }
  /** SHORT only: already liquidatable at any mark. */
  | { readonly kind: 'ALWAYS' };

/**
 * Units fixed at open. Mirrors `_unitsFor`: LONG floors (understates upside),
 * SHORT ceils (overstates buyback cost) -- both against the trader.
 */
export function unitsE6For(side: Side, sizeE6: bigint, execE8: bigint): bigint {
  if (execE8 <= 0n) throw new RangeError('unitsE6For: execution price must be positive');
  if (sizeE6 <= 0n) throw new RangeError('unitsE6For: size must be positive');
  const units = unitsE6OrNull(side, sizeE6, execE8);
  if (units === null) throw new RangeError('unitsE6For: zero units');
  return units;
}

/**
 * The same law, asked rather than asserted: `null` where {@link unitsE6For}
 * would throw.
 *
 * A position with no representable units is not a rounding detail, it is the
 * absence of a position, and every law downstream of units is undefined for
 * it. Throwing is right when a caller has already promised the inputs are a
 * real position. It is wrong for a display surface deriving an estimate from
 * whatever is currently typed in a field, where the answer "this is not yet a
 * trade" is a legitimate outcome rather than a bug -- and where an exception
 * escapes into the component tree and takes the whole ticket down with it.
 *
 * Both entry points run the identical arithmetic; the law is stated once.
 */
export function unitsE6OrNull(side: Side, sizeE6: bigint, execE8: bigint): bigint | null {
  if (execE8 <= 0n || sizeE6 <= 0n) return null;
  const num = sizeE6 * PRICE_SCALE;
  const units = side === 'LONG' ? num / execE8 : ceilDiv(num, execE8);
  return units === 0n ? null : units;
}

/**
 * One PnL law. Mirrors `_pnlOf`: LONG floor(units*price/1e8) - size,
 * SHORT size - ceil(units*price/1e8). Truncation runs against the trader.
 */
export function pnlE6At(side: Side, unitsE6: bigint, sizeE6: bigint, markE8: bigint): bigint {
  const gross = unitsE6 * markE8;
  if (side === 'LONG') return gross / PRICE_SCALE - sizeE6;
  return sizeE6 - ceilDiv(gross, PRICE_SCALE);
}

/**
 * Funding owed over a cumulative-index delta (milli-bps-seconds).
 * Mirrors `_fundingOwed`: positive (trader pays) rounds up, negative
 * (trader receives) truncates toward zero.
 */
export function fundingOwedE6(side: Side, sizeE6: bigint, deltaCumMilliBpsSec: bigint): bigint {
  const dir = side === 'LONG' ? 1n : -1n;
  const num = dir * sizeE6 * deltaCumMilliBpsSec;
  if (num > 0n) return ceilDiv(num, FUNDING_DIVISOR);
  if (num < 0n) return -(-num / FUNDING_DIVISOR);
  return 0n;
}

/** Maintenance requirement, E6. Mirrors `maintenanceMarginE6`. */
export function maintenanceMarginE6(sizeE6: bigint, maintenanceMarginBps: number): bigint {
  if (!Number.isInteger(maintenanceMarginBps) || maintenanceMarginBps < 0) {
    throw new RangeError('maintenanceMarginE6: bps must be a non-negative integer');
  }
  return ceilDiv(sizeE6 * BigInt(maintenanceMarginBps), BPS);
}

/** Liquidation fee, E6, charged against residual equity. Mirrors `liquidate()` :593. */
export function liqFeeE6(sizeE6: bigint, liqFeeBps: number): bigint {
  if (!Number.isInteger(liqFeeBps) || liqFeeBps < 0) {
    throw new RangeError('liqFeeE6: bps must be a non-negative integer');
  }
  return ceilDiv(sizeE6 * BigInt(liqFeeBps), BPS);
}

/** Position equity at a mark. Mirrors `equityE6` :730-735 and `liquidate()` :589. */
export function equityE6At(position: CanonicalPosition, markE8: bigint): bigint {
  const pnl = pnlE6At(position.side, position.unitsE6, position.sizeE6, markE8);
  return position.collateralE6 + pnl - position.fundingOwedE6;
}

/**
 * THE liquidation predicate. Mirrors `liquidate()` :591 exactly -- the
 * contract reverts `NotLiquidatable` when `equity > maintenance`, so the
 * trigger is `equity <= maintenance`.
 */
export function isLiquidatableAt(position: CanonicalPosition, markE8: bigint): boolean {
  const mm = maintenanceMarginE6(position.sizeE6, position.maintenanceMarginBps);
  return equityE6At(position, markE8) <= mm;
}

/**
 * Canonical displayed liquidation price. Mirrors `liquidationPriceE8`
 * :749-770 exactly, including the +/-1 tick corrections that make the
 * displayed price satisfy the very same inequality `liquidate()` evaluates.
 *
 * LONG:  liquidatable when mark <= returned price.
 * SHORT: liquidatable when mark >= returned price.
 */
export function liquidationThreshold(position: CanonicalPosition): LiquidationThreshold {
  const { side, sizeE6, collateralE6, unitsE6, fundingOwedE6: funding } = position;
  if (unitsE6 <= 0n) throw new RangeError('liquidationThreshold: units must be positive');
  const mm = maintenanceMarginE6(sizeE6, position.maintenanceMarginBps);

  if (side === 'LONG') {
    // Liquidatable iff floor(units*P/1e8) <= x, i.e. P <= ceil((x+1)*1e8/units) - 1.
    const x = mm - collateralE6 + sizeE6 + funding;
    if (x < 0n) return { kind: 'UNREACHABLE' };
    return { kind: 'PRICE', priceE8: ceilDiv((x + 1n) * PRICE_SCALE, unitsE6) - 1n };
  }

  // Liquidatable iff ceil(units*P/1e8) >= y, i.e. P >= floor((y-1)*1e8/units) + 1.
  const y = collateralE6 + sizeE6 - funding - mm;
  if (y <= 0n) return { kind: 'ALWAYS' };
  return { kind: 'PRICE', priceE8: ((y - 1n) * PRICE_SCALE) / unitsE6 + 1n };
}

/**
 * Liquidation settlement, mirroring `liquidate()` :593-596: the fee is taken
 * from residual equity, the payout is what survives it, and a negative equity
 * is a shortfall the vault absorbs rather than a debt chased from the trader.
 */
export interface LiquidationSettlement {
  readonly equityE6: bigint;
  readonly liqFeeE6: bigint;
  readonly payoutE6: bigint;
  readonly shortfallE6: bigint;
  /** Realized PnL booked against the position: payout - collateral. */
  readonly realizedPnlE6: bigint;
}

/**
 * Payout at the canonical threshold.
 *
 * At the liquidation price, equity has fallen to the maintenance requirement
 * (within one price tick, by construction of the threshold). The fee comes
 * out of that residue and the trader keeps the rest, so the outcome depends
 * only on the notional and the deployed tier parameters. Projections use
 * this instead of guessing a total wipe.
 */
export function liquidationPayoutAtThresholdE6(
  sizeE6: bigint,
  maintenanceMarginBps: number,
  liqFeeBps: number,
): bigint {
  const residual = maintenanceMarginE6(sizeE6, maintenanceMarginBps) - liqFeeE6(sizeE6, liqFeeBps);
  return residual > 0n ? residual : 0n;
}

export function settleLiquidation(
  position: CanonicalPosition,
  markE8: bigint,
  liqFeeBps: number,
): LiquidationSettlement {
  const equity = equityE6At(position, markE8);
  const fee = liqFeeE6(position.sizeE6, liqFeeBps);
  const residual = equity - fee;
  const payout = residual > 0n ? residual : 0n;
  const shortfall = equity < 0n ? -equity : 0n;
  return {
    equityE6: equity,
    liqFeeE6: fee,
    payoutE6: payout,
    shortfallE6: shortfall,
    realizedPnlE6: payout - position.collateralE6,
  };
}
