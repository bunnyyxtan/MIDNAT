/**
 * The order ticket's liquidation estimate must survive whatever is typed.
 *
 * Found on the live domain, not here: entering a dust collateral amount threw
 * `RangeError: unitsE6For: size must be positive` out of the estimate and the
 * whole ticket was replaced by "Something went wrong". A trading control that
 * a keystroke can destroy is worse than one that estimates nothing, so every
 * input below must produce a value or a null -- never an exception.
 */

import { describe, expect, it } from 'vitest';
import { estLiqPrice } from './format';

const base = {
  entry: 230,
  side: 'LONG' as const,
  leverage: 5,
  collateralUsd: 100,
  maintenanceMarginBps: 50,
};

describe('estLiqPrice', () => {
  it('prices an ordinary draft', () => {
    const liq = estLiqPrice(base);
    expect(liq).not.toBeNull();
    expect(liq as number).toBeGreaterThan(0);
    expect(liq as number).toBeLessThan(base.entry);
  });

  it('returns null rather than throwing on dust collateral', () => {
    // The exact live repro.
    expect(() => estLiqPrice({ ...base, collateralUsd: 0.00000001, leverage: 2 })).not.toThrow();
    expect(estLiqPrice({ ...base, collateralUsd: 0.00000001, leverage: 2 })).toBeNull();
  });

  it('never throws across the whole hostile input sweep', () => {
    const collaterals = [
      0, 1e-9, 1e-8, 1e-7, 1e-6, 0.000001, 0.005, 1, 999_999_999, Number.NaN,
      Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5,
    ];
    const leverages = [0, 1e-9, 1, 1.5, 25, 1e9, Number.NaN, Number.POSITIVE_INFINITY];
    const entries = [0, -1, 1e-8, 230, 1_000_000, Number.NaN, Number.POSITIVE_INFINITY];
    for (const collateralUsd of collaterals) {
      for (const leverage of leverages) {
        for (const entry of entries) {
          for (const side of ['LONG', 'SHORT'] as const) {
            const call = () => estLiqPrice({ ...base, collateralUsd, leverage, entry, side });
            expect(call).not.toThrow();
            const out = call();
            // A returned number is a real price, never NaN or Infinity
            // dressed as one.
            if (out !== null) expect(Number.isFinite(out)).toBe(true);
          }
        }
      }
    }
  });

  it('still refuses the inputs it always refused', () => {
    expect(estLiqPrice({ ...base, collateralUsd: 0 })).toBeNull();
    expect(estLiqPrice({ ...base, entry: 0 })).toBeNull();
    expect(estLiqPrice({ ...base, leverage: 0 })).toBeNull();
    expect(estLiqPrice({ ...base, maintenanceMarginBps: 0 })).toBeNull();
    // A non-integer requirement is a payload the contract never produced.
    expect(estLiqPrice({ ...base, maintenanceMarginBps: 12.5 })).toBeNull();
  });
});
