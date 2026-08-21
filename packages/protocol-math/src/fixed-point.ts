/**
 * Fixed-point scales and integer helpers shared with the deployed contracts.
 *
 * The protocol is integer-exact: money is E6, prices are E8, risk parameters
 * are ordinary basis points, and the funding index is milli-bps-seconds.
 * Every helper here mirrors a specific line of Solidity so the TypeScript
 * surfaces can reproduce a contract result bit-for-bit rather than
 * approximating it in floating point.
 *
 * Mirrors: contracts/src/MidnatClearingHouse.sol
 *   BPS = 1e4, PRICE_SCALE = 1e8, money in E6, FUNDING_DIVISOR = 3.6e10.
 */

/** Basis-point denominator (`BPS` on-chain). */
export const BPS = 10_000n;

/** Price scale: prices are E8 integers (`PRICE_SCALE` on-chain). */
export const PRICE_SCALE = 100_000_000n;

/** Money scale: collateral, size, PnL and funding are E6 integers. */
export const MONEY_SCALE = 1_000_000n;

/**
 * Funding divisor: 3600 (s/h) * 1e4 (bps) * 1e3 (milli) = 3.6e10.
 * Mirrors `FUNDING_DIVISOR` on-chain.
 */
export const FUNDING_DIVISOR = 36_000_000_000n;

/**
 * Ceiling division for non-negative bigints, matching OpenZeppelin's
 * `Math.ceilDiv` as used throughout the clearing house. Solidity's `ceilDiv`
 * is only ever applied to non-negative numerators in the liquidation path,
 * so this refuses negative input rather than guessing a rounding direction.
 */
export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new RangeError('ceilDiv: divisor must be positive');
  if (a < 0n) throw new RangeError('ceilDiv: numerator must be non-negative');
  if (a === 0n) return 0n;
  return (a - 1n) / b + 1n;
}

/**
 * Convert a floating-dollar amount to E6 money.
 *
 * The off-chain engine stores dollars as `double precision`; the canonical
 * math is integer. Conversion rounds to the nearest E6 unit (one millionth of
 * a dollar), which is below any value the product displays, so the bridge
 * never moves a number a user can see.
 */
export function usdToE6(usd: number): bigint {
  if (!Number.isFinite(usd)) throw new RangeError('usdToE6: non-finite input');
  return BigInt(Math.round(usd * 1e6));
}

/** Convert a floating price to an E8 integer price. */
export function priceToE8(price: number): bigint {
  if (!Number.isFinite(price)) throw new RangeError('priceToE8: non-finite input');
  return BigInt(Math.round(price * 1e8));
}

/** Convert E6 money back to floating dollars. */
export function e6ToUsd(e6: bigint): number {
  return Number(e6) / 1e6;
}

/** Convert an E8 price back to a floating price. */
export function e8ToPrice(e8: bigint): number {
  return Number(e8) / 1e8;
}

/**
 * 1% = 100 bps = 100,000 milli-bps.
 *
 * The clearing house stores funding rates in milli-basis-points per hour, so
 * every surface that prints a funding percentage divides by this. It is a
 * named constant because the alternative -- `/ 100_000` written inline -- is
 * indistinguishable from a typo at a glance.
 */
export const MILLI_BPS_PER_PERCENT = 100_000;

/** Hourly funding rate as a percent of notional. Sign is preserved. */
export function fundingRatePctPerHour(milliBpsPerHour: number | bigint): number {
  return Number(milliBpsPerHour) / MILLI_BPS_PER_PERCENT;
}

/**
 * Hourly funding rate as a plain fraction of notional (0.0001 = 1 bp).
 *
 * Use this to multiply against a dollar notional; use `fundingRatePctPerHour`
 * to display. Mixing the two is the classic 100x funding bug.
 */
export function fundingRateFractionPerHour(milliBpsPerHour: number | bigint): number {
  return fundingRatePctPerHour(milliBpsPerHour) / 100;
}
