/**
 * A single position's lifecycle, read from the transactions that made it.
 *
 * WHY THIS EXISTS: the trade index stores what activity figures need (who
 * traded what, when, for how much, and what it settled) and nothing else.
 * A trader looking at one row wants the rest of it -- the price they were
 * actually filled at, what they paid to get in, the funding they carried,
 * what the contract paid out -- and every one of those numbers is already in
 * the event the chain emitted. So the detail is decoded from the transaction
 * on demand rather than duplicated into a second book that could disagree
 * with the chain.
 *
 * Nothing here is derived. Every field is an argument of PositionOpened,
 * PositionClosed or PositionLiquidated, at the contract's own precision.
 */
import { parseEventLogs, type Hex, type PublicClient } from 'viem';

import { clearingHouseAbi } from './abi.generated';
import { symbolForKey, type Address } from './registry';

/** The opening half of a position, from PositionOpened. */
export interface TradeOpenLeg {
  readonly txHash: Hex;
  readonly blockNumber: bigint;
  readonly isLong: boolean;
  readonly symbol: string | null;
  readonly sizeE6: bigint;
  readonly collateralE6: bigint;
  /** The anchored mark the contract priced against when it opened. */
  readonly markPriceE8: bigint;
  /** What the trader was actually filled at, after the spread the book charged. */
  readonly execPriceE8: bigint;
  readonly unitsE6: bigint;
  readonly openFeeE6: bigint;
}

/** The settling half, from PositionClosed or PositionLiquidated. */
export interface TradeSettleLeg {
  readonly kind: 'CLOSED' | 'LIQUIDATED';
  readonly txHash: Hex;
  readonly blockNumber: bigint;
  readonly markPriceE8: bigint;
  /**
   * Fill price on the way out. A liquidation is executed at the mark by the
   * keeper and emits no separate execution price, so this is null there --
   * null because the event does not carry one, never because it was zero.
   */
  readonly execPriceE8: bigint | null;
  readonly pnlE6: bigint;
  /** Positive means the position paid funding over its life. */
  readonly fundingE6: bigint;
  /** Close fee, or the liquidation fee the keeper took. */
  readonly feeE6: bigint;
  /**
   * The settlement equity the contract owed on this position. It is what the
   * position was worth, NOT necessarily what reached the trader's balance:
   * when the vault holds less cash than the claim, the shortfall is deferred
   * (see `deferredE6`) rather than haircut.
   */
  readonly payoutE6: bigint;
  /**
   * The part of `payoutE6` the vault could not fund at settlement, from
   * PayoutDeferred. It is a senior claim the trader collects later, not a
   * loss -- and a record that printed only `payoutE6` would tell a trader
   * money had arrived that has not. Zero on a fully funded settlement.
   */
  readonly deferredE6: bigint;
  /** The keeper that liquidated it; null on an ordinary close. */
  readonly keeper: Address | null;
}

type AnyArgs = Record<string, unknown>;

function bigintArg(args: AnyArgs, name: string): bigint | null {
  const v = args[name];
  return typeof v === 'bigint' ? v : null;
}

/**
 * Decodes the position lifecycle events for `positionId` out of one
 * transaction's receipt.
 *
 * A transaction can carry events for more than one position (a keeper batch,
 * a router call), so every log is filtered by id rather than assumed to be
 * the caller's. A receipt that does not mention the position returns nulls:
 * the caller reports what it could read and never fills the gap in.
 */
export function decodeTradeLegs(
  logs: readonly { address: string; topics: readonly Hex[]; data: Hex; blockNumber: bigint | null; transactionHash: Hex | null }[],
  positionId: bigint,
): { open: TradeOpenLeg | null; settle: TradeSettleLeg | null } {
  const parsed = parseEventLogs({
    abi: clearingHouseAbi,
    logs: logs as never,
    eventName: [
      'PositionOpened',
      'PositionClosed',
      'PositionLiquidated',
      'PayoutDeferred',
    ],
  });

  let open: TradeOpenLeg | null = null;
  let settle: TradeSettleLeg | null = null;
  // A deferral is emitted after the settlement event in the same transaction,
  // so it is collected in its own pass and applied at the end rather than
  // depending on log order.
  let deferredE6 = 0n;

  for (const log of parsed) {
    const args = (log.args ?? {}) as AnyArgs;
    if (args['id'] !== positionId) continue;
    const blockNumber = log.blockNumber ?? 0n;
    const txHash = (log.transactionHash ?? '0x') as Hex;

    if (log.eventName === 'PayoutDeferred') {
      deferredE6 += bigintArg(args, 'unpaidE6') ?? 0n;
      continue;
    }

    if (log.eventName === 'PositionOpened') {
      const sizeE6 = bigintArg(args, 'sizeE6');
      const collateralE6 = bigintArg(args, 'collateralE6');
      const markPriceE8 = bigintArg(args, 'markPriceE8');
      const execPriceE8 = bigintArg(args, 'execPriceE8');
      const unitsE6 = bigintArg(args, 'unitsE6');
      const openFeeE6 = bigintArg(args, 'openFeeE6');
      if (
        sizeE6 === null ||
        collateralE6 === null ||
        markPriceE8 === null ||
        execPriceE8 === null ||
        unitsE6 === null ||
        openFeeE6 === null
      ) {
        continue;
      }
      const symbolKey = args['symbolKey'];
      open = {
        txHash,
        blockNumber,
        isLong: args['isLong'] === true,
        symbol:
          typeof args['symbol'] === 'string' && args['symbol'].length > 0
            ? (args['symbol'] as string)
            : typeof symbolKey === 'string'
              ? symbolForKey(symbolKey as Hex)
              : null,
        sizeE6,
        collateralE6,
        markPriceE8,
        execPriceE8,
        unitsE6,
        openFeeE6,
      };
      continue;
    }

    const liquidated = log.eventName === 'PositionLiquidated';
    const markPriceE8 = bigintArg(args, 'markPriceE8');
    const pnlE6 = bigintArg(args, 'pnlE6');
    const fundingE6 = bigintArg(args, 'fundingE6');
    const feeE6 = bigintArg(args, liquidated ? 'liqFeeE6' : 'closeFeeE6');
    const payoutE6 = bigintArg(args, 'payoutE6');
    if (
      markPriceE8 === null ||
      pnlE6 === null ||
      fundingE6 === null ||
      feeE6 === null ||
      payoutE6 === null
    ) {
      continue;
    }
    const keeper = args['keeper'];
    settle = {
      kind: liquidated ? 'LIQUIDATED' : 'CLOSED',
      txHash,
      blockNumber,
      markPriceE8,
      execPriceE8: liquidated ? null : bigintArg(args, 'execPriceE8'),
      pnlE6,
      fundingE6,
      feeE6,
      payoutE6,
      deferredE6: 0n,
      keeper: liquidated && typeof keeper === 'string' ? (keeper as Address) : null,
    };
  }

  if (settle !== null && deferredE6 > 0n) {
    settle = { ...settle, deferredE6 };
  }

  return { open, settle };
}

/**
 * Reads one transaction receipt and decodes whatever lifecycle events it
 * carries for `positionId`.
 */
export async function fetchTradeLegsFromTx(
  client: PublicClient,
  txHash: Hex,
  positionId: bigint,
): Promise<{ open: TradeOpenLeg | null; settle: TradeSettleLeg | null }> {
  const receipt = await client.getTransactionReceipt({ hash: txHash });
  return decodeTradeLegs(
    receipt.logs.map((l) => ({
      address: l.address,
      topics: l.topics,
      data: l.data,
      blockNumber: l.blockNumber,
      transactionHash: l.transactionHash,
    })),
    positionId,
  );
}
