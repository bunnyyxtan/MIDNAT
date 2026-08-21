/**
 * What the positions surface MEANS, pinned.
 *
 * `liquidation.canonical.test.ts` (api-server) already proves the THRESHOLD
 * over 500+ cases, and `liquidation-chain-parity.test.ts` proves the ticket's
 * estimate against the deployed contract. Neither can fail when the number is
 * right and the row around it lies: a notional printed under a column the
 * trader reads as collateral, a derived float leaking division noise into the
 * leverage cell, or a distance that reports a position PAST its threshold as
 * comfortably far from one.
 *
 * These are the display laws for an OPEN position, fixed against the real
 * integers of a live NVDA position on X Layer Testnet (chain 1952).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { ChainPosition } from '@midnat/protocol-client';
import { e8ToPrice, equityE6At, liquidationThreshold, notionalUsd } from '@midnat/protocol-math';
import { describe, expect, it } from 'vitest';

import { liqDistancePct } from '@/components/position-card';

import { toPositionView } from './chain/positions';
import { fmtLeverage, fmtLiqDistance, liqReadout, positionContextNote } from './format';

/**
 * Position id 7, exactly as the clearing house stores it. Recorded by
 * `contracts/scripts/liquidation-verify.mjs` against the deployed
 * ClearingHouse: a 1x NVDA LONG, $1.00 of collateral, opened at $226.15635,
 * with funding already accrued.
 */
const LIVE = {
  sizeE6: 1_000_000n,
  collateralE6: 1_000_000n,
  unitsE6: 4421n,
  entryPriceE8: 22_615_635_000n,
  fundingOwedE6: 1_013n,
  equityE6: 976_028n,
  maintenanceMarginE6: 12_500n,
  /** eth_call liquidationPriceE8(7) -- $3.05677448 */
  liquidationPriceE8: 305_677_448n,
  /** NVDA's deployed maintenance requirement. */
  maintenanceMarginBps: 125,
  /** mark at the time of recording, $221.00 */
  markE8: 22_100_000_000n,
} as const;

function chainPosition(over: Partial<ChainPosition> = {}): ChainPosition {
  return {
    id: 7n,
    owner: '0x4b7399Dcb00Df2D382C7145DB983B5a12aCc2d9D',
    status: 1,
    isLong: true,
    openedAt: 1_755_000_000,
    symbol: 'NVDA',
    symbolKey: '0xe108948b',
    sizeE6: LIVE.sizeE6,
    collateralE6: LIVE.collateralE6,
    entryPriceE8: LIVE.entryPriceE8,
    unitsE6: LIVE.unitsE6,
    equityE6: LIVE.equityE6,
    liquidationPriceE8: LIVE.liquidationPriceE8,
    fundingOwedE6: LIVE.fundingOwedE6,
    maintenanceMarginE6: LIVE.maintenanceMarginE6,
    ...over,
  } as ChainPosition;
}

describe('the live position renders the contract, not a second model', () => {
  it('reproduces the deployed threshold from the stored integers', () => {
    // The app never recomputes this for an open position -- it reads
    // liquidationPriceE8 -- but if the canonical law and the contract ever
    // part company, every estimate the ticket draws is wrong too.
    const t = liquidationThreshold({
      side: 'LONG',
      sizeE6: LIVE.sizeE6,
      collateralE6: LIVE.collateralE6,
      unitsE6: LIVE.unitsE6,
      fundingOwedE6: LIVE.fundingOwedE6,
      maintenanceMarginBps: LIVE.maintenanceMarginBps,
    });
    expect(t.kind).toBe('PRICE');
    if (t.kind !== 'PRICE') return;
    expect(t.priceE8).toBe(LIVE.liquidationPriceE8);
  });

  it('carries the chain price through to the cell, unrounded until it prints', () => {
    const v = toPositionView(chainPosition(), LIVE.markE8);
    expect(v.liquidationState).toBe('PRICE');
    expect(v.liquidationPrice).toBe(3.05677448);
    expect(liqReadout(v).label).toBe('3.06');
  });

  it('states the distance to that threshold as a percent of mark', () => {
    const v = toPositionView(chainPosition(), LIVE.markE8);
    const dist = liqDistancePct(v);
    expect(dist).not.toBeNull();
    // (221.00 - 3.05677448) / 221.00 = 98.617...%
    expect(dist as number).toBeCloseTo(98.617, 3);
    expect(fmtLiqDistance(dist, { digits: 1 })).toBe('98.6%');
  });

  it('is a 1x position, so collateral and notional are the same dollar', () => {
    const v = toPositionView(chainPosition(), LIVE.markE8);
    expect(v.sizeUsd).toBe(1);
    expect(v.collateralUsd).toBe(1);
    expect(fmtLeverage(v.leverage)).toBe('1x');
  });
});

describe('SIZE is notional, and never the collateral at risk', () => {
  it('separates the two at 5x', () => {
    const v = toPositionView(
      chainPosition({ collateralE6: 100_000_000n, sizeE6: 500_000_000n }),
      LIVE.markE8,
    );
    expect(v.collateralUsd).toBe(100);
    // The SIZE column: gross exposure, fixed at open. Not the $100 that can
    // actually be lost, and not a quantity of shares.
    expect(v.sizeUsd).toBe(500);
    expect(v.sizeUsd).not.toBe(v.collateralUsd);
    expect(fmtLeverage(v.leverage)).toBe('5x');
  });

  it('does not surface units anywhere in the view', () => {
    // The chain stores unitsE6; the product deliberately speaks in dollars.
    // If a units column is ever added it must come from position.unitsE6, not
    // be re-derived from sizeUsd / entryPrice.
    const v = toPositionView(chainPosition(), LIVE.markE8);
    expect(Object.keys(v)).not.toContain('units');
    expect(Object.keys(v)).not.toContain('unitsE6');
  });
});

describe('leverage prints as a trader would write it', () => {
  it('survives the float division that produces it', () => {
    // Leverage is DERIVED: notional / collateral, both floats off E6
    // integers. $1.07 at 5x is an ordinary cent-denominated ticket and it
    // does not divide back cleanly.
    const collateralUsd = 1.07;
    const sizeUsd = notionalUsd(collateralUsd, 5);
    const v = toPositionView(
      chainPosition({
        collateralE6: BigInt(Math.round(collateralUsd * 1e6)),
        sizeE6: BigInt(Math.round(sizeUsd * 1e6)),
      }),
      LIVE.markE8,
    );
    expect(v.leverage).not.toBe(5); // the raw ratio really is not 5
    expect(fmtLeverage(v.leverage)).toBe('5x');
  });

  it('keeps a genuinely fractional leverage instead of rounding it away', () => {
    const v = toPositionView(
      chainPosition({ collateralE6: 3_000_000n, sizeE6: 10_000_000n }),
      LIVE.markE8,
    );
    expect(fmtLeverage(v.leverage)).toBe('3.33x');
  });

  it('says nothing rather than 0x when there is no collateral to divide by', () => {
    expect(fmtLeverage(0)).toBe('--');
    expect(fmtLeverage(Number.NaN)).toBe('--');
  });

  it('does not leak the raw ratio into the Ask thread either', () => {
    // The inspector's context note is shown to the trader AND sent as context
    // for the answer, so it is a display surface like any cell.
    const collateralUsd = 1.07;
    const v = toPositionView(
      chainPosition({
        collateralE6: BigInt(Math.round(collateralUsd * 1e6)),
        sizeE6: BigInt(Math.round(notionalUsd(collateralUsd, 5) * 1e6)),
      }),
      LIVE.markE8,
    );
    expect(positionContextNote(v)).toBe('Long 5x');
    expect(positionContextNote({ ...v, side: 'SHORT' })).toBe('Short 5x');
  });
});

describe('a position past its threshold is never reported as far from it', () => {
  it('goes negative for a LONG whose mark has crossed the threshold', () => {
    // Between the crossing and the keeper's next sweep this is exactly what
    // the trader is looking at.
    const v = toPositionView(chainPosition(), 300_000_000n); // $3.00 < $3.0567
    const dist = liqDistancePct(v);
    expect(dist).not.toBeNull();
    expect(dist as number).toBeLessThan(0);
    expect(fmtLiqDistance(dist)).toBe('at risk');
    expect(fmtLiqDistance(dist)).not.toContain('%');
  });

  it('goes negative for a SHORT whose mark has risen through it', () => {
    const v = toPositionView(
      chainPosition({ isLong: false, liquidationPriceE8: 20_000_000_000n }),
      21_000_000_000n, // $210 > $200
    );
    const dist = liqDistancePct(v);
    expect(dist as number).toBeLessThan(0);
    expect(fmtLiqDistance(dist)).toBe('at risk');
  });

  it('measures a SHORT upward, so a safe SHORT is still a positive distance', () => {
    const v = toPositionView(
      chainPosition({ isLong: false, liquidationPriceE8: 25_000_000_000n }),
      22_600_000_000n, // $226 mark, liquidates at $250
    );
    const dist = liqDistancePct(v);
    // (250 - 226) / 226 = 10.6%
    expect(dist as number).toBeCloseTo(10.619, 3);
    expect(fmtLiqDistance(dist, { digits: 1 })).toBe('10.6%');
  });

  it('orders the book by urgency, with the crossed position first', () => {
    // Every risk ladder and the positions page sort on this number ascending.
    //
    // The fixture has to be DEEPLY crossed to mean anything: a shallow
    // crossing has a small magnitude, so `Math.abs` sorted it first too and
    // the test would pass against the very bug it exists to catch. At a $1.00
    // mark this LONG is ~206% past its threshold -- a bigger magnitude than
    // the comfortable position's 98.6% distance -- so under the old code it
    // sorted LAST, as the safest row in the book.
    const crossed = toPositionView(chainPosition({ id: 1n }), 100_000_000n); // $1.00
    const comfortable = toPositionView(chainPosition({ id: 2n }), LIVE.markE8);
    const crossedDist = liqDistancePct(crossed) as number;
    const comfortableDist = liqDistancePct(comfortable) as number;

    // the fixture is discriminating: the magnitude really does invert
    expect(Math.abs(crossedDist)).toBeGreaterThan(comfortableDist);
    expect(crossedDist).toBeLessThan(0);

    const byDistance = [comfortable, crossed].sort(
      (a, b) =>
        (liqDistancePct(a) ?? Number.POSITIVE_INFINITY) -
        (liqDistancePct(b) ?? Number.POSITIVE_INFINITY),
    );
    expect(byDistance[0]!.id).toBe(1);
  });

  it('does not round a hair-thin distance down to a comfortable 0.0%', () => {
    // One E8 tick above the threshold: still alive, but by nothing. The
    // surfaces that ask for one decimal would print "0.0%", which reads as
    // "at the threshold, but fine". The percent formatter's dust branch
    // outranks the requested precision here on purpose.
    const v = toPositionView(chainPosition(), LIVE.liquidationPriceE8 + 1n);
    const dist = liqDistancePct(v);
    expect(dist as number).toBeGreaterThan(0);
    expect(fmtLiqDistance(dist, { digits: 1 })).toBe('<0.000001%');
    expect(fmtLiqDistance(dist, { digits: 1 })).not.toBe('0.0%');
  });

  it('has no distance to report when the threshold is not a price', () => {
    const unreachable = toPositionView(
      chainPosition({ liquidationPriceE8: 0n }),
      LIVE.markE8,
    );
    expect(unreachable.liquidationState).toBe('UNREACHABLE');
    expect(liqDistancePct(unreachable)).toBeNull();
    expect(fmtLiqDistance(null)).toBe('--');
  });
});

/*
 * The UI leg over the CURRENT recording.
 *
 * The fixture above is frozen on purpose -- stable integers give stable
 * expected strings. But a frozen fixture cannot notice that the positions
 * actually open on the deployed clearing house today have moved somewhere the
 * display mishandles. `liquidation-verify.mjs` records them straight off the
 * chain; the api-server's recorded-parity test replays that recording through
 * the served risk module, and this replays the same rows through the APP's
 * view builder, in the app's own compile path, with no network.
 *
 * Refresh with: node contracts/scripts/liquidation-verify.mjs
 */
interface RecordedPosition {
  readonly id: string;
  readonly symbol: string;
  readonly side: 'LONG' | 'SHORT';
  readonly sizeE6: string;
  readonly collateralE6: string;
  readonly unitsE6: string;
  readonly entryPriceE8: string;
  readonly markE8: string;
  readonly maintenanceMarginBps: number;
  readonly maintenanceMarginE6: string;
  readonly fundingOwedE6: string;
  readonly equityE6: string;
  readonly liquidationPriceE8: string;
  readonly owner: string;
  readonly openedAt: string | null;
}

const RECORDING = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../../contracts/deployments/liquidation-open-positions-1952.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { readonly atBlock: number; readonly positions: readonly RecordedPosition[] };

describe(`every open position on chain renders honestly (block ${RECORDING.atBlock})`, () => {
  it('has positions to check', () => {
    expect(RECORDING.positions.length).toBeGreaterThan(0);
  });

  for (const p of RECORDING.positions) {
    const recorded = BigInt(p.liquidationPriceE8);
    const markE8 = BigInt(p.markE8);
    const view = () =>
      toPositionView(
        chainPosition({
          id: BigInt(p.id),
          owner: p.owner,
          symbol: p.symbol,
          isLong: p.side === 'LONG',
          sizeE6: BigInt(p.sizeE6),
          collateralE6: BigInt(p.collateralE6),
          unitsE6: BigInt(p.unitsE6),
          entryPriceE8: BigInt(p.entryPriceE8),
          equityE6: BigInt(p.equityE6),
          liquidationPriceE8: recorded,
          fundingOwedE6: BigInt(p.fundingOwedE6),
          maintenanceMarginE6: BigInt(p.maintenanceMarginE6),
        }),
        markE8,
      );

    describe(`position #${p.id} -- ${p.symbol} ${p.side}`, () => {
      it("reproduces the chain's threshold and equity from the stored integers", () => {
        const canonical = {
          side: p.side,
          sizeE6: BigInt(p.sizeE6),
          collateralE6: BigInt(p.collateralE6),
          unitsE6: BigInt(p.unitsE6),
          fundingOwedE6: BigInt(p.fundingOwedE6),
          maintenanceMarginBps: p.maintenanceMarginBps,
        } as const;
        const t = liquidationThreshold(canonical);
        expect(t.kind).toBe('PRICE');
        if (t.kind !== 'PRICE') return;
        expect(t.priceE8).toBe(recorded);
        expect(equityE6At(canonical, markE8)).toBe(BigInt(p.equityE6));
      });

      it('carries that threshold into the view unrounded, and prints it', () => {
        const v = view();
        expect(v.liquidationPrice).toBe(e8ToPrice(recorded));

        // What the cell actually shows. Re-deriving the expected string with
        // the same formatter would prove nothing, so require the shape and
        // require the printed number to still be the threshold: a two-decimal
        // price that reads back within half a cent of the exact value.
        const r = liqReadout(v);
        expect(r.price).toBe(e8ToPrice(recorded));
        expect(r.label).toMatch(/^\d[\d,]*\.\d{2}$/);
        expect(Math.abs(Number(r.label.replace(/,/g, '')) - e8ToPrice(recorded))).toBeLessThanOrEqual(
          0.005,
        );
      });

      it('signs the distance the way the mark actually sits', () => {
        const crossed = p.side === 'LONG' ? markE8 <= recorded : markE8 >= recorded;
        const dist = liqDistancePct(view()) as number;
        expect(dist).not.toBeNull();
        expect(dist <= 0).toBe(crossed);
      });

      it('prints a leverage a trader would recognise', () => {
        // No float division noise reaches the cell, whatever the collateral.
        expect(fmtLeverage(view().leverage)).toMatch(/^(--|\d+(\.\d{1,2})?x)$/);
      });
    });
  }
});
