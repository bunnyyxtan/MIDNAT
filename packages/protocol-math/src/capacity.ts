/**
 * Vault-backed capacity: how much open interest the protocol will carry.
 *
 * The clearing house sizes every exposure limit as a fraction of the vault's
 * net asset value, so capacity moves with the vault rather than sitting in a
 * constant. Three limits nest:
 *
 *   global  navE6 * globalOiFactorBps / BPS      -- the whole venue
 *   market  navE6 * marketOiFactorBps / BPS      -- one symbol
 *   side    marketCap * sideOiFactorBps / BPS    -- long or short within it
 *
 * Mirrors contracts/src/MidnatClearingHouse.sol (the `maxTotal`,
 * `marketCapE6` and `sideCap` lines of the open-interest check). Integer
 * division truncates on chain, so it truncates here: capacity is a limit, and
 * rounding a limit upward would let a surface promise a trade the contract
 * refuses.
 *
 * Every surface that shows capacity, utilisation or headroom -- the vault
 * page, the API's vault stats, the pre-trade check -- reads these functions.
 * A second copy of the formula is a second answer waiting to disagree.
 */

import { BPS } from './fixed-point';

function requireBps(name: string, bps: number): bigint {
  if (!Number.isInteger(bps) || bps < 0) {
    throw new RangeError(`${name}: basis points must be a non-negative integer`);
  }
  return BigInt(bps);
}

function requireNonNegative(name: string, value: bigint): bigint {
  if (value < 0n) throw new RangeError(`${name}: must be non-negative`);
  return value;
}

/**
 * Venue-wide open-interest capacity in E6 money.
 *
 * A vault whose NAV has gone to zero has no capacity, which is the honest
 * answer: nothing backs a new position.
 */
export function globalCapacityE6(navE6: bigint, globalOiFactorBps: number): bigint {
  if (navE6 <= 0n) return 0n;
  return (navE6 * requireBps('globalCapacityE6', globalOiFactorBps)) / BPS;
}

/** Per-symbol open-interest capacity in E6 money. */
export function marketCapacityE6(navE6: bigint, marketOiFactorBps: number): bigint {
  if (navE6 <= 0n) return 0n;
  return (navE6 * requireBps('marketCapacityE6', marketOiFactorBps)) / BPS;
}

/** Per-side capacity within one symbol, as a fraction of that symbol's cap. */
export function sideCapacityE6(marketCapE6: bigint, sideOiFactorBps: number): bigint {
  if (marketCapE6 <= 0n) return 0n;
  return (marketCapE6 * requireBps('sideCapacityE6', sideOiFactorBps)) / BPS;
}

/**
 * Room left under a capacity limit, never negative.
 *
 * Open interest can exceed a limit after the fact -- the vault takes a loss,
 * NAV falls, and positions opened under the old capacity stay open. The
 * protocol does not force them closed, so headroom is zero, not a negative
 * number that would read as owed capacity.
 */
export function capacityHeadroomE6(capacityE6: bigint, usedE6: bigint): bigint {
  requireNonNegative('capacityHeadroomE6', capacityE6);
  requireNonNegative('capacityHeadroomE6', usedE6);
  return capacityE6 > usedE6 ? capacityE6 - usedE6 : 0n;
}

/**
 * Utilisation as a percentage of capacity, or null when capacity is zero.
 *
 * Zero capacity has no meaningful utilisation: dividing by it would report
 * either infinity or a fabricated 0%, and both read as a fact about how busy
 * the venue is. Null says the ratio does not exist.
 */
export function capacityUtilizationPct(capacityE6: bigint, usedE6: bigint): number | null {
  if (capacityE6 <= 0n) return null;
  requireNonNegative('capacityUtilizationPct', usedE6);
  return (Number(usedE6) / Number(capacityE6)) * 100;
}
