/**
 * The API leg of the four-authority reconciliation, without a network.
 *
 * `liquidation.live.test.ts` is the strongest proof we have, but it is gated
 * on MIDNAT_LIVE=1 and pinned to one closed live-fire position with no funding
 * accrued. It therefore cannot speak for the positions actually open on the
 * deployed clearing house right now -- the ones a trader is looking at, with
 * funding ticking against them.
 *
 * `contracts/scripts/liquidation-verify.mjs` records those positions
 * straight off the chain (eth_call only, no API, no UI) into
 * `deployments/liquidation-open-positions-<chain>.json`. This test replays that
 * recording through THE SERVED RISK MODULE -- the same `riskFromRow` /
 * `liquidationPriceFor` path the desk, the keeper and every answer use -- and
 * requires it to land on the contract's own integer.
 *
 * What it is: proof that the API's law and market parameters agree with the
 * contract for real open positions, refreshable in one command.
 * What it is NOT: a live call. The recording is a snapshot at `atBlock`; the
 * positions it names may since have closed. Refresh with:
 *
 *   node contracts/scripts/liquidation-verify.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { e8ToPrice, priceToE8 } from "@midnat/protocol-math";
import { describe, expect, it } from "vitest";

import {
  equityFor,
  isLiquidatable,
  liquidationPriceFor,
  maintenanceMarginBpsFor,
  maintenanceMarginFor,
  riskFromRow,
} from "./risk";

interface RecordedPosition {
  readonly id: string;
  readonly symbol: string;
  readonly side: "LONG" | "SHORT";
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
}

interface Recording {
  readonly chainId: number;
  readonly atBlock: number;
  readonly clearingHouse: string;
  readonly positions: readonly RecordedPosition[];
}

const RECORDING: Recording = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../../contracts/deployments/liquidation-open-positions-1952.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as Recording;

const usd6 = (v: string) => Number(v) / 1e6;

/** The recorded row, narrowed exactly as a served position is narrowed. */
const asRisk = (p: RecordedPosition) =>
  riskFromRow({
    symbol: p.symbol,
    side: p.side,
    entryPrice: e8ToPrice(BigInt(p.entryPriceE8)),
    sizeUsd: usd6(p.sizeE6),
    collateralUsd: usd6(p.collateralE6),
    fundingPaid: usd6(p.fundingOwedE6),
  });

describe(`the served risk module against the chain's own answer (block ${RECORDING.atBlock})`, () => {
  it("recorded at least one open position to reconcile", () => {
    // A recording with no open positions proves nothing. Fail loudly rather
    // than pass an empty loop -- the fix is to open a position and re-record,
    // not to delete this test.
    expect(RECORDING.positions.length).toBeGreaterThan(0);
    expect(RECORDING.chainId).toBe(1952);
  });

  for (const p of RECORDING.positions) {
    describe(`position #${p.id} -- ${p.symbol} ${p.side}`, () => {
      it("serves the maintenance requirement the market was deployed with", () => {
        // If the API's market table drifts from the deployed params, every
        // threshold it quotes is wrong in a way no self-consistent test sees.
        expect(maintenanceMarginBpsFor(p.symbol)).toBe(p.maintenanceMarginBps);
        expect(maintenanceMarginFor(asRisk(p))).toBeCloseTo(usd6(p.maintenanceMarginE6), 9);
      });

      it("lands on the contract's liquidation integer", () => {
        expect(priceToE8(liquidationPriceFor(asRisk(p)))).toBe(BigInt(p.liquidationPriceE8));
      });

      it("agrees with the contract's equity at the recorded mark", () => {
        expect(equityFor(asRisk(p), e8ToPrice(BigInt(p.markE8)))).toBeCloseTo(
          usd6(p.equityE6),
          6,
        );
      });

      it("liquidates AT that threshold and not one tick above it", () => {
        const risk = asRisk(p);
        const threshold = BigInt(p.liquidationPriceE8);
        // The contract's one-tick correction means the quoted price itself
        // satisfies the inequality; the tick on the safe side must not.
        const safeSide = p.side === "LONG" ? threshold + 1n : threshold - 1n;
        expect(isLiquidatable(risk, e8ToPrice(threshold))).toBe(true);
        expect(isLiquidatable(risk, e8ToPrice(safeSide))).toBe(false);
      });
    });
  }
});
