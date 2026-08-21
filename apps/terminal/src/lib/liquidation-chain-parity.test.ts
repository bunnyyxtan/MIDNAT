/**
 * The UI leg of the live liquidation proof, run by the app itself.
 *
 * The api-server's live test reconciles the deployed contract, the canonical
 * module and the served API against one real position on X Layer Testnet.
 * It cannot speak for the UI: the app is not on its compile path, and calling
 * the shared module a second time from that process would only prove the
 * module equals itself.
 *
 * So the live run hands over what the chain said, plus the raw integers the
 * position was opened with, and this test -- in the app package, with the app's
 * own code path and no network -- has to arrive at the same E8 integer. If the
 * ticket's estimate ever drifts from the deployed protocol, this fails here
 * even though every api-server test still passes.
 *
 * It runs in two modes, and they are not equally strong:
 *
 *   LIVE   MIDNAT_CHAIN_EVIDENCE points at a temporary file the live run just
 *          wrote from its own eth_call, and the live run executes this test
 *          inside that same command. Nothing on disk can be edited into
 *          agreement: this is the UI leg of the live proof.
 *   OFFLINE  no env var, so it reads the committed evidence file. That is a
 *          regression fixture -- it catches drift in the ticket's estimate
 *          between live runs, and it is not itself a live reconciliation.
 *
 * Refresh the committed copy (and run the live mode) with:
 *   MIDNAT_LIVE=1 pnpm --filter @midnat/api exec vitest run src/lib/liquidation.live.test.ts
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { e8ToPrice, priceToE8 } from '@midnat/protocol-math';
import { describe, expect, it } from 'vitest';

import { estLiqPrice } from './format';

interface ChainCheck {
  readonly chainId: number;
  readonly atBlock: number;
  readonly clearingHouse: string;
  readonly position: {
    readonly id: number;
    readonly symbol: string;
    readonly side: 'LONG' | 'SHORT';
    readonly execE8: string;
    readonly sizeE6: string;
    readonly collateralE6: string;
    readonly fundingOwedE6: string;
    readonly maintenanceMarginBps: number;
  };
  readonly chainLiquidationPriceE8: string;
}

const COMMITTED = fileURLToPath(
  new URL('../../../../contracts/deployments/liquidation-chain-check-1952.json', import.meta.url),
);
/** Set by the live run to its own ephemeral eth_call result. */
const EVIDENCE = process.env.MIDNAT_CHAIN_EVIDENCE ?? COMMITTED;
const MODE = process.env.MIDNAT_CHAIN_EVIDENCE === undefined ? 'committed fixture' : 'live run';

describe('the order ticket reproduces the deployed contract', () => {
  it(`matches the chain threshold exactly, at E8 (${MODE})`, () => {
    const check = JSON.parse(readFileSync(EVIDENCE, 'utf8')) as ChainCheck;
    const p = check.position;

    // The ticket estimates a position with no funding accrued yet. The
    // recorded position must be in that state for the comparison to mean
    // anything -- if a later recording carries funding, the evidence has to
    // come from the funding-aware surface instead of being fudged here.
    expect(p.fundingOwedE6).toBe('0');

    const entry = e8ToPrice(BigInt(p.execE8));
    const sizeUsd = Number(BigInt(p.sizeE6)) / 1e6;
    const collateralUsd = Number(BigInt(p.collateralE6)) / 1e6;

    const est = estLiqPrice({
      entry,
      side: p.side,
      leverage: sizeUsd / collateralUsd,
      collateralUsd,
      maintenanceMarginBps: p.maintenanceMarginBps,
    });

    expect(est).not.toBeNull();
    expect(priceToE8(est as number)).toBe(BigInt(check.chainLiquidationPriceE8));
  });

  it('is pinned to the deployed maintenance requirement, not to a leverage shortcut', () => {
    const check = JSON.parse(readFileSync(EVIDENCE, 'utf8')) as ChainCheck;
    const p = check.position;
    const entry = e8ToPrice(BigInt(p.execE8));
    const sizeUsd = Number(BigInt(p.sizeE6)) / 1e6;
    const collateralUsd = Number(BigInt(p.collateralE6)) / 1e6;
    const leverage = sizeUsd / collateralUsd;

    // The shortcut this whole release blocker existed to delete. It must not
    // land on the chain's answer -- if it does, the test above proves nothing.
    const shortcut = p.side === 'LONG' ? entry * (1 - 0.9 / leverage) : entry * (1 + 0.9 / leverage);
    expect(priceToE8(shortcut)).not.toBe(BigInt(check.chainLiquidationPriceE8));

    // Moving the requirement must move the threshold: the estimate reads the
    // deployed parameter rather than carrying its own constant.
    const atDeployed = estLiqPrice({
      entry,
      side: p.side,
      leverage,
      collateralUsd,
      maintenanceMarginBps: p.maintenanceMarginBps,
    });
    const atDouble = estLiqPrice({
      entry,
      side: p.side,
      leverage,
      collateralUsd,
      maintenanceMarginBps: p.maintenanceMarginBps * 2,
    });
    expect(atDouble).not.toBe(atDeployed);
  });
});
