/**
 * The order ticket's liquidation estimate is not an estimate of its own.
 *
 * The frontend is forbidden from inventing protocol economics: the ticket
 * runs the SAME law the clearing house runs, fed by the deployed maintenance
 * requirement the API publishes on the market. These tests pin that, and pin
 * the numbers themselves against the closed form so a drift in the shared
 * module cannot pass silently on both sides at once.
 */
import { describe, expect, it } from 'vitest';
import {
  RISK_TIERS,
  draftAsPosition,
  canonicalEquityUsd,
  canonicalMaintenanceMarginUsd,
  draftLiquidationPrice,
  isLiquidatableAtPrice,
  notionalUsd,
  type RiskTier,
  type Side,
} from '@midnat/protocol-math';
import { liqDistancePct } from '@/components/position-card';
import { estLiqPrice, fmtPrice, liqReadout } from './format';

const TIERS = Object.keys(RISK_TIERS) as RiskTier[];

describe('estLiqPrice runs the canonical law', () => {
  it('returns exactly what the shared protocol math returns', () => {
    for (const tier of TIERS) {
      const { maintenanceMarginBps, maxLeverageX } = RISK_TIERS[tier];
      for (const side of ['LONG', 'SHORT'] as Side[]) {
        for (const entry of [4.37, 183.5, 1250.25]) {
          for (const leverage of [1, 3, 10, maxLeverageX]) {
            for (const collateralUsd of [25, 1000]) {
              const args = { entry, side, leverage, collateralUsd, maintenanceMarginBps };
              expect(estLiqPrice(args)).toBe(
                draftLiquidationPrice({
                  side,
                  entryPrice: entry,
                  collateralUsd,
                  leverage,
                  maintenanceMarginBps,
                }),
              );
            }
          }
        }
      }
    }
  });

  it('quotes the mark at which equity reaches the deployed requirement', () => {
    for (const tier of TIERS) {
      const { maintenanceMarginBps, maxLeverageX } = RISK_TIERS[tier];
      for (const side of ['LONG', 'SHORT'] as Side[]) {
        for (const leverage of [2, 5, maxLeverageX]) {
          const entry = 183.5;
          const collateralUsd = 500;
          const price = estLiqPrice({ entry, side, leverage, collateralUsd, maintenanceMarginBps });
          expect(price).not.toBeNull();
          const position = draftAsPosition({
            side,
            entryPrice: entry,
            collateralUsd,
            leverage,
            maintenanceMarginBps,
          });
          const equityThere = canonicalEquityUsd(position, price!);
          const requirement = canonicalMaintenanceMarginUsd(position);
          // fixed-point rounding only: one E8 tick of equity plus integer
          // truncation
          const tol = (position.sizeUsd / entry) * 1e-8 + 2e-6;
          expect(Math.abs(equityThere - requirement)).toBeLessThanOrEqual(tol);
          // and it is the boundary: a cent past it liquidates, a cent short
          // of it does not
          expect(isLiquidatableAtPrice(position, side === 'LONG' ? price! - 0.01 : price! + 0.01)).toBe(
            true,
          );
          expect(isLiquidatableAtPrice(position, side === 'LONG' ? price! + 0.01 : price! - 0.01)).toBe(
            false,
          );
        }
      }
    }
  });

  it('tracks the deployed tier: a higher requirement liquidates sooner', () => {
    const args = { entry: 200, side: 'LONG' as Side, leverage: 10, collateralUsd: 500 };
    const standard = estLiqPrice({ ...args, maintenanceMarginBps: 100 })!;
    const high = estLiqPrice({ ...args, maintenanceMarginBps: 150 })!;
    expect(high).toBeGreaterThan(standard);
    // 200 x (1 - 1/10 + 0.01) = 182.00, 200 x (1 - 1/10 + 0.015) = 183.00
    expect(standard).toBeCloseTo(182, 2);
    expect(high).toBeCloseTo(183, 2);
    // the deleted shortcut answered 182.00 for BOTH, because it never read
    // the maintenance requirement at all
  });

  it('sizes the draft exactly as the open path will', () => {
    // If the ticket sized differently, its estimate would describe a position
    // the user never opens.
    expect(notionalUsd(333.33, 3)).toBe(999.99);
    const p = draftAsPosition({
      side: 'SHORT',
      entryPrice: 50,
      collateralUsd: 333.33,
      leverage: 3,
      maintenanceMarginBps: 125,
    });
    expect(p.sizeUsd).toBe(999.99);
  });

  it('costs an estimate, not the ticket, when the requirement is missing', () => {
    // A payload out of contract (older cached response, server without the
    // field) must not take the trade panel down, and must not be papered
    // over with an assumed requirement.
    const base = { entry: 200, side: 'LONG' as Side, leverage: 10, collateralUsd: 500 };
    for (const bad of [undefined, null, Number.NaN, 0, -100, 12.5]) {
      expect(
        estLiqPrice({ ...base, maintenanceMarginBps: bad as unknown as number }),
      ).toBeNull();
    }
    // and the same for the trader-supplied side of the draft
    expect(estLiqPrice({ ...base, collateralUsd: 0, maintenanceMarginBps: 100 })).toBeNull();
    expect(estLiqPrice({ ...base, entry: Number.NaN, maintenanceMarginBps: 100 })).toBeNull();
  });

  it('returns null rather than a fake price when no mark can liquidate', () => {
    // Sub-1x exposure: collateral exceeds notional, so a LONG cannot be
    // liquidated by any positive mark. The ticket must show nothing, not 0.00.
    expect(
      estLiqPrice({
        entry: 100,
        side: 'LONG',
        leverage: 0.5,
        collateralUsd: 1000,
        maintenanceMarginBps: 100,
      }),
    ).toBeNull();
  });
});

/**
 * The same honesty, one layer up: what an OPEN position's threshold renders
 * as. The API sends a nullable price beside a state, because the two
 * degenerate cases are opposite in meaning -- "nothing can liquidate this"
 * and "the keeper takes this on the next sweep" -- and both used to arrive as
 * a 0 that every surface printed as $0.00.
 */
describe('liqReadout never prints a degenerate threshold as a price', () => {
  it('prints the price when there is one', () => {
    const r = liqReadout({ liquidationPrice: 148.25, liquidationState: 'PRICE' });
    expect(r.price).toBe(148.25);
    expect(r.label).toBe(fmtPrice(148.25));
    expect(r.hint).toBeNull();
  });

  it('separates the two zeroes, and gives neither of them a number', () => {
    const unreachable = liqReadout({ liquidationPrice: null, liquidationState: 'UNREACHABLE' });
    const always = liqReadout({ liquidationPrice: null, liquidationState: 'ALWAYS' });

    for (const r of [unreachable, always]) {
      expect(r.price).toBeNull();
      expect(r.label).not.toMatch(/\d/);
      expect(r.hint).not.toBeNull();
    }
    // opposite meanings must not render as the same thing
    expect(unreachable.label).not.toBe(always.label);
    expect(unreachable.hint).not.toBe(always.hint);
    expect(always.hint).toMatch(/keeper/i);
  });

  it('refuses to invent a price for a state it does not understand', () => {
    // A newer server, an older client: silence beats a confident wrong number.
    const r = liqReadout({ liquidationPrice: 0, liquidationState: 'SOMETHING_NEW' });
    expect(r.price).toBeNull();
    expect(r.label).not.toMatch(/\d/);
    // the placeholder is the product's plain double hyphen: no em dash, no en
    // dash, and never a bare minus that could read as a negative number
    expect(r.label).toBe('--');
    expect(r.label).not.toMatch(/[\u2013\u2014]/);
    // and a PRICE state with no price is treated the same way
    expect(liqReadout({ liquidationPrice: null, liquidationState: 'PRICE' }).price).toBeNull();
  });

  it('gives the position card no distance to a threshold that is not a price', () => {
    const base = {
      side: 'LONG',
      markPrice: 100,
      liquidationPrice: null,
      liquidationState: 'UNREACHABLE',
    } as unknown as Parameters<typeof liqDistancePct>[0];
    expect(liqDistancePct(base)).toBeNull();
    // A threshold BELOW the mark is room a LONG still has, so the distance is
    // positive. It is signed by side rather than a magnitude -- the law, and
    // what it protects against, live in position-display.test.ts.
    expect(
      liqDistancePct({
        ...base,
        liquidationPrice: 90,
        liquidationState: 'PRICE',
      } as unknown as Parameters<typeof liqDistancePct>[0]),
    ).toBeCloseTo(10, 10);
  });
});
