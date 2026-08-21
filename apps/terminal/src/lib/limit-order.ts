/**
 * The limit price a trader types, turned into the bound the contract stores.
 *
 * A limit order on MIDNAT rests in the clearing house. `placeLimitOrder`
 * reserves the collateral and the open fee, stores `limitPriceE8`, and leaves
 * the order alone until someone calls `executeLimitOrder`, which re-tests
 * capacity, oracle freshness and the execution price against that bound at
 * fill time.
 *
 * Whether an order will fill is therefore never decided here. The contract
 * exposes `limitOrderFillability`, which walks the same ordered gate the
 * executing call walks and returns its own reason code; the app mirrors that
 * answer and does not compute a second one. This module handles the one part
 * that is genuinely the app's: reading the digits in the price field exactly.
 */

/**
 * A plain decimal price. No sign, no exponent, no separators: those arrive
 * already refused by the field's own edit rule, and re-accepting them here
 * would let a pasted value reach the contract by a second door.
 */
const PRICE = /^(\d+)(?:\.(\d*))?$/;

/** The venue prices in E8. More precision than that cannot be represented. */
const PRICE_DECIMALS = 8;

/**
 * The largest E8 price the ticket will carry, which is the largest one it can
 * also tell the truth about.
 *
 * The bound itself is a bigint and would survive anything, but the entry and
 * liquidation estimates beside it are floats. Past the exact-integer range the
 * displayed price and the submitted price quietly stop being the same number,
 * and a limit order is precisely the case where they must be. The ceiling is
 * about ninety million dollars a share, which no listed market approaches, so
 * the refusal costs a real trader nothing.
 */
const MAX_PRICE_E8 = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Exact decimal string to an E8 price, or null when the string is not a price
 * this venue can quote.
 *
 * Exact: the digits are read as integers and scaled, never multiplied through
 * a float. `Math.round(x * 1e8)` is correct for the prices on this desk today
 * and silently wrong for the first one that is not, which is the kind of
 * defect that only ever shows up in someone's fill.
 *
 * More than eight decimals is refused rather than rounded. Rounding would
 * price an order the trader did not type, and the bound is the one number in
 * the ticket whose whole job is to be the number they chose.
 */
export function limitPriceToE8(value: string): bigint | null {
  const matched = PRICE.exec(value.trim());
  if (!matched) return null;
  const whole = matched[1] as string;
  const frac = matched[2] ?? "";
  if (frac.length > PRICE_DECIMALS) return null;
  const scaled =
    BigInt(whole) * 10n ** BigInt(PRICE_DECIMALS) +
    (frac === "" ? 0n : BigInt(frac.padEnd(PRICE_DECIMALS, "0")));
  if (scaled <= 0n || scaled > MAX_PRICE_E8) return null;
  return scaled;
}

/** Good till cancelled, as both the ticket's chip value and the contract's. */
export const GTC = 0;

/**
 * The expiry the contract stores, from the lifetime the trader picked.
 *
 * Two different quantities wear the same word here and confusing them is a
 * silent, total failure. The ticket offers a LIFETIME: an hour, a day, a week.
 * `placeLimitOrder` stores an ABSOLUTE unix second and refuses anything at or
 * before the current block, so handing it a lifetime hands it a 1970 stamp and
 * every timed order reverts BadExpiry while good-till-cancelled keeps working.
 * That is the shape of bug that passes every demo, because the demo uses GTC.
 *
 * The draft therefore keeps the lifetime, which is what the trader chose and
 * what survives a dismissed sheet unchanged, and the absolute stamp is built
 * here at the last moment, once, from the clock. A draft that stored a stamp
 * would go stale sitting on screen and start reverting on its own.
 */
export function expiryTimestamp(
  lifetimeSeconds: number,
  nowSeconds: number,
): bigint {
  if (!Number.isFinite(lifetimeSeconds) || lifetimeSeconds <= GTC) return 0n;
  return BigInt(Math.floor(nowSeconds) + Math.floor(lifetimeSeconds));
}
