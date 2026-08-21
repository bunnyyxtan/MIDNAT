import { describe, expect, it } from 'vitest';
import { encodeEventTopics, encodeAbiParameters, type Hex } from 'viem';

import { clearingHouseAbi } from './abi.generated';
import { decodeTradeLegs } from './tradeDetail';

/**
 * WHY THIS FILE EXISTS: the record decoded here is what a trader reads to
 * decide whether the protocol paid them. Two failures in it are invisible in
 * an ordinary settlement and severe in the settlement that matters:
 *
 *  1. A payout the vault could not fund is emitted as PayoutDeferred and is
 *     NOT in the trader's balance. Printing the settlement figure alone would
 *     tell them money arrived that has not.
 *  2. One transaction can settle several positions (a keeper batch), so every
 *     log has to be filtered by id -- including the deferral, or one trader's
 *     shortfall lands on another trader's record.
 */

const TRADER = '0x00000000000000000000000000000000000000aa' as const;
const OTHER = '0x00000000000000000000000000000000000000bb' as const;
const SYMBOL_KEY = `0x${'11'.repeat(32)}` as Hex;

function log(
  eventName: 'PositionClosed' | 'PayoutDeferred' | 'PositionLiquidated',
  args: Record<string, unknown>,
  nonIndexed: { name: string; type: string }[],
  indexedValues: unknown[],
) {
  const topics = encodeEventTopics({
    abi: clearingHouseAbi,
    eventName,
    // viem wants indexed args by name; they are passed through as given.
    args: indexedValues[0] as never,
  });
  return {
    address: '0x0000000000000000000000000000000000000001',
    topics: topics as readonly Hex[],
    data: encodeAbiParameters(
      nonIndexed.map((p) => ({ name: p.name, type: p.type })),
      nonIndexed.map((p) => args[p.name]) as never,
    ),
    blockNumber: 100n,
    transactionHash: `0x${'ab'.repeat(32)}` as Hex,
  };
}

function closedLog(id: bigint, trader: `0x${string}`, payoutE6: bigint) {
  return log(
    'PositionClosed',
    {
      markPriceE8: 30_000_000_000n,
      execPriceE8: 29_900_000_000n,
      pnlE6: -4_200n,
      fundingE6: 1n,
      closeFeeE6: 800n,
      payoutE6,
    },
    [
      { name: 'markPriceE8', type: 'uint256' },
      { name: 'execPriceE8', type: 'uint256' },
      { name: 'pnlE6', type: 'int256' },
      { name: 'fundingE6', type: 'int256' },
      { name: 'closeFeeE6', type: 'uint256' },
      { name: 'payoutE6', type: 'uint256' },
    ],
    [{ id, trader, symbolKey: SYMBOL_KEY }],
  );
}

function deferredLog(id: bigint, trader: `0x${string}`, unpaidE6: bigint) {
  return log(
    'PayoutDeferred',
    { unpaidE6 },
    [{ name: 'unpaidE6', type: 'uint256' }],
    [{ id, trader }],
  );
}

describe('settlement decoding tells credited from owed', () => {
  it('reports zero deferred when the vault funded the whole claim', () => {
    const { settle } = decodeTradeLegs([closedLog(5n, TRADER, 1_000_000n)], 5n);
    expect(settle?.payoutE6).toBe(1_000_000n);
    expect(settle?.deferredE6).toBe(0n);
  });

  it('carries the unpaid remainder when the vault was short of cash', () => {
    const { settle } = decodeTradeLegs(
      [closedLog(5n, TRADER, 1_000_000n), deferredLog(5n, TRADER, 250_000n)],
      5n,
    );
    expect(settle?.payoutE6).toBe(1_000_000n);
    // The trader was credited 0.75; the rest is a senior claim, not a loss.
    expect(settle!.payoutE6 - settle!.deferredE6).toBe(750_000n);
  });

  it('applies a deferral emitted before its settlement in the same receipt', () => {
    const { settle } = decodeTradeLegs(
      [deferredLog(5n, TRADER, 250_000n), closedLog(5n, TRADER, 1_000_000n)],
      5n,
    );
    expect(settle?.deferredE6).toBe(250_000n);
  });

  it('never takes another position\u2019s shortfall from the same transaction', () => {
    const { settle } = decodeTradeLegs(
      [
        closedLog(5n, TRADER, 1_000_000n),
        closedLog(6n, OTHER, 400_000n),
        deferredLog(6n, OTHER, 400_000n),
      ],
      5n,
    );
    expect(settle?.payoutE6).toBe(1_000_000n);
    expect(settle?.deferredE6).toBe(0n);
  });

  it('returns nothing for a receipt that never mentions the position', () => {
    const legs = decodeTradeLegs([closedLog(6n, OTHER, 400_000n)], 5n);
    expect(legs.open).toBeNull();
    expect(legs.settle).toBeNull();
  });
});
