/**
 * Seeding a limit-price field from the mark.
 *
 * The order ticket offers the current mark as a starting point for a limit
 * price, both when the ticket rotates to a new symbol and through an explicit
 * "use mark" control. The mark is nullable: the chain read can be missing, the
 * market can be unpriced, and the reference can be unavailable.
 *
 * Coercing that absence to zero is not a neutral default. `0.00` in a price
 * field is not a blank -- it is a specific price, it is wrong, and it is
 * submittable. The trader sees a number the app never read and cannot defend,
 * in the one field that decides what they pay.
 *
 * So a seed exists only when a real, finite, positive mark exists. Everything
 * else yields an empty draft, which the field renders as the placeholder it
 * always had, and the caller is expected to withhold the "use mark" action.
 */
export function markSeed(mark: number | null | undefined): string {
  if (typeof mark !== "number" || !Number.isFinite(mark) || mark <= 0) return "";
  const seeded = mark.toFixed(2);
  // A positive mark below half a cent renders as "0.00". Guarding the number
  // that was read is not enough -- the field receives the *string*, so that is
  // what has to be positive. Otherwise the exact zero this module exists to
  // keep out of a price field walks straight back in through rounding.
  if (Number.parseFloat(seeded) <= 0) return "";
  return seeded;
}

/** Whether a mark can seed a limit draft at all. */
export const canSeedFromMark = (mark: number | null | undefined): boolean =>
  markSeed(mark) !== "";
