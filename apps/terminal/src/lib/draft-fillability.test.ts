/**
 * A draft that rounds to nothing is not a position.
 *
 * The canonical law throws for a size of zero, which is correct for a caller
 * holding a real position and catastrophic for a display surface deriving an
 * estimate from a field the trader is still typing in: the exception escapes
 * into the render and replaces the order ticket with an error boundary. This
 * suite pins the asking form of the same law, and pins that both forms agree.
 */

import { describe, expect, it } from 'vitest';
import { draftFillability, draftLiquidationPrice, unitsE6For, unitsE6OrNull } from '@midnat/protocol-math';
import type { UsdDraft } from '@midnat/protocol-math';

const draft = (over: Partial<UsdDraft> = {}): UsdDraft => ({
  side: 'LONG',
  entryPrice: 230,
  collateralUsd: 100,
  leverage: 5,
  maintenanceMarginBps: 50,
  ...over,
});

describe('draftFillability', () => {
  it('accepts an ordinary draft', () => {
    expect(draftFillability(draft())).toEqual({ ok: true });
  });

  it('refuses dust that a `> 0` check lets through', () => {
    // The exact input that took the live ticket down: positive as a float,
    // zero once rounded into the venue's E6 precision.
    expect(draftFillability(draft({ collateralUsd: 0.00000001, leverage: 2 }))).toEqual({
      ok: false,
      reason: 'SIZE_ROUNDS_TO_ZERO',
    });
  });

  it('refuses a non-positive or unusable entry price', () => {
    for (const entryPrice of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(draftFillability(draft({ entryPrice })).ok).toBe(false);
    }
  });

  it('refuses a non-finite collateral or leverage instead of throwing', () => {
    expect(() => draftFillability(draft({ collateralUsd: Number.NaN }))).not.toThrow();
    expect(draftFillability(draft({ collateralUsd: Number.NaN })).ok).toBe(false);
    expect(draftFillability(draft({ leverage: Number.POSITIVE_INFINITY })).ok).toBe(false);
  });

  it('refuses a representable notional that still buys no units', () => {
    // A cent of notional against a symbol priced above $10,000: the size
    // survives E6 rounding, the units floor to nothing. A SHORT of the same
    // draft rounds the other way and does buy a unit, which is the contract's
    // own asymmetry, not a bug to smooth over here.
    const d = draft({ collateralUsd: 0.01, leverage: 1, entryPrice: 20_000 });
    expect(draftFillability(d)).toEqual({ ok: false, reason: 'UNITS_ROUND_TO_ZERO' });
    expect(draftFillability({ ...d, side: 'SHORT' })).toEqual({ ok: true });
  });

  it('agrees with the throwing law on every draft it accepts', () => {
    for (const collateralUsd of [0.01, 1, 100, 25_000]) {
      for (const leverage of [1, 2.5, 10]) {
        for (const side of ['LONG', 'SHORT'] as const) {
          const d = draft({ collateralUsd, leverage, side });
          expect(draftFillability(d).ok).toBe(true);
          expect(() => draftLiquidationPrice(d)).not.toThrow();
        }
      }
    }
  });

  it('refuses a maintenance requirement the law itself would throw on', () => {
    // Not something a trader can type -- a payload fault -- so it carries its
    // own reason and must never be reported as an amount being too small.
    for (const maintenanceMarginBps of [12.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(draftFillability(draft({ maintenanceMarginBps }))).toEqual({
        ok: false,
        reason: 'MAINTENANCE_UNUSABLE',
      });
    }
    // Zero is a requirement the law accepts, so the asking form must too.
    expect(draftFillability(draft({ maintenanceMarginBps: 0 }))).toEqual({ ok: true });
  });

  it('is exactly the set of drafts the throwing law survives', () => {
    // Nothing may be refused here that the canonical law would have priced,
    // and nothing accepted that it would have thrown on. The sweep includes
    // the maintenance requirement, which is the last input the law reads.
    for (const collateralUsd of [0, 1e-9, 1e-8, 1e-7, 1e-6, 1e-5, 0.5, 100]) {
      for (const leverage of [1, 3]) {
        for (const maintenanceMarginBps of [0, 50, 500, 12.5, -1, Number.NaN]) {
          for (const entryPrice of [230, 20_000]) {
            const d = draft({ collateralUsd, leverage, maintenanceMarginBps, entryPrice });
            const fillable = draftFillability(d).ok;
            let priced = true;
            try {
              draftLiquidationPrice(d);
            } catch {
              priced = false;
            }
            expect({ ...d, fillable }).toEqual({ ...d, fillable: priced });
          }
        }
      }
    }
  });
});

describe('unitsE6OrNull', () => {
  it('returns what unitsE6For returns wherever it does not throw', () => {
    for (const [size, exec] of [
      [1_000_000n, 23_000_000_000n],
      [1n, 100_000_000n],
      [999_999_999n, 1n],
    ] as const) {
      for (const side of ['LONG', 'SHORT'] as const) {
        expect(unitsE6OrNull(side, size, exec)).toBe(unitsE6For(side, size, exec));
      }
    }
  });

  it('returns null on each precondition the throwing form rejects', () => {
    expect(unitsE6OrNull('LONG', 0n, 100_000_000n)).toBeNull();
    expect(unitsE6OrNull('LONG', -5n, 100_000_000n)).toBeNull();
    expect(unitsE6OrNull('LONG', 1_000_000n, 0n)).toBeNull();
    expect(unitsE6OrNull('LONG', 1_000_000n, -1n)).toBeNull();
    // Zero units: a LONG floors to nothing against a price this large.
    expect(unitsE6OrNull('LONG', 1n, 1_000_000_000_000_000n)).toBeNull();
  });
});
