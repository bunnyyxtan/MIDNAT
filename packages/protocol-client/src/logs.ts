/**
 * Trade events, read from the chain's own log index.
 *
 * WHY THIS EXISTS: activity figures (24h volume, a wallet's settled history)
 * have no view function on the clearing house. The only authority for "what
 * traded" is the events the contract emitted when it traded, so anything that
 * reports activity reconstructs it from here rather than from a second book
 * kept somewhere else.
 *
 * The X Layer testnet RPC refuses any `eth_getLogs` range wider than 100
 * blocks (`block range greater than 100 max`). That limit is a property of the
 * node, not of this code, so it is named and enforced here: a caller that asks
 * for a wider window gets a local error instead of a confusing RPC rejection
 * halfway through a backfill.
 */
import type { Hex, PublicClient } from 'viem';

import { clearingHouseAbi } from './abi.generated';
import { PROTOCOL, symbolForKey, type Address } from './registry';

/** Hard RPC ceiling for one getLogs call on the deployment's node. */
export const MAX_LOG_WINDOW_BLOCKS = 100;

export type TradeEventKind = 'OPENED' | 'CLOSED' | 'LIQUIDATED';

export interface TradeEvent {
  readonly kind: TradeEventKind;
  readonly positionId: bigint;
  readonly trader: Address;
  readonly symbolKey: Hex;
  /** null when the key is not in the deployment manifest (delisted, unknown). */
  readonly symbol: string | null;
  /**
   * Notional traded, E6. PositionOpened carries it directly; the close and
   * liquidation events do not, so it stays null here and the caller resolves
   * it from the position record rather than from a guess.
   */
  readonly sizeE6: bigint | null;
  /**
   * Realized PnL, E6, as the contract settled it. Only close and liquidation
   * events carry one: an open has realized nothing, so this is null there.
   */
  readonly pnlE6: bigint | null;
  readonly blockNumber: bigint;
  readonly logIndex: number;
  readonly txHash: Hex;
}

type EventAbiItem = (typeof clearingHouseAbi)[number] & { type: 'event' };

function eventAbi(name: string): EventAbiItem {
  const item = clearingHouseAbi.find((e) => e.type === 'event' && e.name === name);
  if (!item) throw new Error(`clearingHouseAbi has no event named ${name}`);
  return item as EventAbiItem;
}

const TRADE_EVENTS = ['PositionOpened', 'PositionClosed', 'PositionLiquidated'].map(eventAbi);

const KIND_BY_EVENT: Record<string, TradeEventKind> = {
  PositionOpened: 'OPENED',
  PositionClosed: 'CLOSED',
  PositionLiquidated: 'LIQUIDATED',
};

/**
 * Every trade event the clearing house emitted in `[fromBlock, toBlock]`,
 * inclusive. The range must fit the node's window; chunking is the caller's
 * job because only the caller knows how to persist its progress.
 */
export async function fetchTradeEvents(
  client: PublicClient,
  range: { fromBlock: bigint; toBlock: bigint },
): Promise<TradeEvent[]> {
  const { fromBlock, toBlock } = range;
  if (toBlock < fromBlock) {
    throw new Error(`fetchTradeEvents: toBlock ${toBlock} is behind fromBlock ${fromBlock}`);
  }
  const span = toBlock - fromBlock + 1n;
  if (span > BigInt(MAX_LOG_WINDOW_BLOCKS)) {
    throw new Error(
      `fetchTradeEvents: ${span} blocks exceeds the node's ${MAX_LOG_WINDOW_BLOCKS}-block getLogs window`,
    );
  }

  const logs = await client.getLogs({
    address: PROTOCOL.clearingHouse,
    events: TRADE_EVENTS,
    fromBlock,
    toBlock,
  });

  const out: TradeEvent[] = [];
  for (const log of logs) {
    const name = (log as { eventName?: string }).eventName;
    const kind = name ? KIND_BY_EVENT[name] : undefined;
    if (!kind) continue;
    // Removed logs belong to a reorged block: they describe a history the
    // chain no longer has, so they are not evidence of anything.
    if (log.removed) continue;
    const args = (log as { args?: Record<string, unknown> }).args ?? {};
    const positionId = args['id'] as bigint | undefined;
    const trader = args['trader'] as Address | undefined;
    const symbolKey = args['symbolKey'] as Hex | undefined;
    if (positionId === undefined || trader === undefined || symbolKey === undefined) continue;
    if (log.blockNumber === null || log.logIndex === null || log.transactionHash === null) continue;
    out.push({
      kind,
      positionId,
      trader,
      symbolKey,
      symbol: symbolForKey(symbolKey),
      sizeE6: kind === 'OPENED' ? ((args['sizeE6'] as bigint | undefined) ?? null) : null,
      pnlE6: kind === 'OPENED' ? null : ((args['pnlE6'] as bigint | undefined) ?? null),
      blockNumber: log.blockNumber,
      logIndex: log.logIndex,
      txHash: log.transactionHash,
    });
  }
  return out.sort((a, b) =>
    a.blockNumber === b.blockNumber
      ? a.logIndex - b.logIndex
      : a.blockNumber < b.blockNumber
        ? -1
        : 1,
  );
}
