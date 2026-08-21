/**
 * Pinned-block snapshot regression for readProtocolState.
 *
 * The single snapshot must read every figure at ONE block, so the state it
 * describes is one the chain actually held. This pins two things with a fake
 * client that records the block each read was made at:
 *   1. live launchEnabled and launchReviewDigest are part of the snapshot and
 *      are read at the same pinned block as globalMode and the rest;
 *   2. launch state comes from the clearing house, not the deploy-time
 *      manifest -- the snapshot reports whatever the chain returns.
 */
import { describe, expect, it } from 'vitest';

import {
  readAccountState,
  readLimitOrders,
  readMarketState,
  readPositions,
  readProtocolState,
} from './reads';
import { PROTOCOL } from './registry';

const DIGEST = `0x${'ab'.repeat(32)}` as const;
const PINNED = 4242n;

/**
 * A minimal PublicClient stand-in. getBlockNumber returns a fixed head, and
 * readContract answers each clearing-house/vault view while recording the
 * blockNumber it was pinned to, so the test can assert every read used PINNED.
 */
function fakeClient(launchEnabled: boolean) {
  const blocksSeen: (bigint | undefined)[] = [];
  const answers: Record<string, unknown> = {
    globalMode: 0n,
    launchEnabled,
    launchReviewDigest: DIGEST,
    globalOiFactorBps: 20_000n,
    minCollateralE6: 10_000_000n,
    minSizeE6: 50_000_000n,
    totalOiE6: 0n,
    custodyLedgerE6: 0n,
    requiredBackingE6: 0n,
    netTraderPnlMinusFundingE6: 0n,
    totalUnpaidClaimE6: 0n,
    // vault reads consumed by readVaultState (function names as called there)
    totalAssets: 1_000_000_000_000_000_000n,
    totalSupply: 1_000_000_000_000_000_000_000n,
    convertToAssets: 1_000_000_000_000n,
    freeLiquidity: 1_000_000_000n,
    isInsolvent: false,
    decimals: 18,
    balanceOf: 1_000_000_000_000_000_000n,
  };
  const client = {
    getBlockNumber: async () => PINNED,
    readContract: async (args: { functionName: string; blockNumber?: bigint }) => {
      blocksSeen.push(args.blockNumber);
      if (!(args.functionName in answers)) {
        throw new Error(`unexpected read ${args.functionName}`);
      }
      return answers[args.functionName];
    },
  };
  return { client, blocksSeen };
}

describe('readProtocolState pins the whole snapshot, launch included', () => {
  it('includes live launchEnabled and launchReviewDigest from the chain', async () => {
    const { client } = fakeClient(true);
    const state = await readProtocolState(client as never);
    expect(state.launchEnabled).toBe(true);
    expect(state.launchReviewDigest).toBe(DIGEST);
    expect(state.blockNumber).toBe(PINNED);
  });

  it('reports launch disabled straight from the chain, not the manifest', async () => {
    const { client } = fakeClient(false);
    const state = await readProtocolState(client as never);
    expect(state.launchEnabled).toBe(false);
  });

  it('reads every view at the one pinned block', async () => {
    const { client, blocksSeen } = fakeClient(true);
    await readProtocolState(client as never);
    // Every clearing-house/vault read must carry the pinned block; none at head.
    expect(blocksSeen.length).toBeGreaterThan(0);
    expect(blocksSeen.every((b) => b === PINNED)).toBe(true);
  });

  it('does not conflate the snapshot with the deploy-time manifest field', () => {
    // The manifest field is explicitly named AtDeployment; live truth is on the
    // snapshot. This pins that the two are separate names, so a reader cannot
    // mistake historical evidence for runtime state.
    expect('launchEnabledAtDeployment' in PROTOCOL).toBe(true);
    expect('launchEnabled' in PROTOCOL).toBe(false);
  });
});

function multiSnapshotClient() {
  const blocksSeen: (bigint | undefined)[] = [];
  const symbolKey = PROTOCOL.markets[0]!.symbolKey;
  const address = '0x1111111111111111111111111111111111111111';
  const client = {
    getBlockNumber: async () => PINNED,
    getBalance: async (args: { blockNumber?: bigint }) => {
      blocksSeen.push(args.blockNumber);
      return 1n;
    },
    readContract: async (args: {
      functionName: string;
      blockNumber?: bigint;
    }) => {
      blocksSeen.push(args.blockNumber);
      switch (args.functionName) {
        case 'getMarket':
          return {
            listed: true,
            mode: 0n,
            params: {
              maxLeverageX: 5n,
              maintenanceMarginBps: 500n,
              openFeeBps: 10n,
              closeFeeBps: 10n,
              liqFeeBps: 50n,
              baseSpreadBps: 5n,
              impactScaleBps: 100n,
              impactMaxBps: 100n,
              marketOiFactorBps: 8_000n,
              sideOiFactorBps: 6_000n,
              maxConfidenceBps: 100n,
              maxPriceAgeSec: 120n,
            },
          };
        case 'getAgg':
          return {
            longOiE6: 0n,
            shortOiE6: 0n,
            fundingRateMilliBpsPerHour: 0n,
            lastFundingAccrualAt: 0n,
            cumFundingMilliBpsSec: 0n,
          };
        case 'latestFor':
          return { price: 100n, confidenceBps: 10n, timestamp: 1n };
        case 'markPriceE8':
          return 100n;
        case 'availableE6':
        case 'reservedE6':
        case 'balanceOf':
        case 'allowance':
        case 'maxWithdraw':
        case 'unpaidClaimE6':
        case 'convertToAssets':
          return 1n;
        case 'positionIdsOf':
        case 'limitOrderIdsOf':
          return [1n];
        case 'getPosition':
          return {
            owner: address,
            status: 2n,
            isLong: true,
            openedAt: 1n,
            symbolKey,
            sizeE6: 1n,
            collateralE6: 1n,
            entryPriceE8: 100n,
            unitsE6: 1n,
          };
        case 'getLimitOrder':
          return {
            owner: address,
            status: 2n,
            isLong: true,
            createdAt: 1n,
            expiry: 2n,
            symbolKey,
            collateralE6: 1n,
            sizeE6: 1n,
            limitPriceE8: 100n,
            reservedE6: 1n,
          };
        default:
          throw new Error(`unexpected read ${args.functionName}`);
      }
    },
  };
  return { client, blocksSeen, address };
}

describe('all multi-read public snapshots pin one block', () => {
  it.each([
    ['market', async (client: never, address: string) => readMarketState(client, 'AAPL')],
    ['account', async (client: never, address: string) => readAccountState(client, address as never)],
    ['positions', async (client: never, address: string) => readPositions(client, address as never)],
    ['orders', async (client: never, address: string) => readLimitOrders(client, address as never)],
  ])('pins the %s snapshot', async (_name, readSnapshot) => {
    const { client, blocksSeen, address } = multiSnapshotClient();
    await readSnapshot(client as never, address);
    expect(blocksSeen.length).toBeGreaterThan(0);
    expect(blocksSeen.every((block) => block === PINNED)).toBe(true);
  });
});
