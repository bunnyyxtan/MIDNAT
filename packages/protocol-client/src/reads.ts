/**
 * Chain reads: the authoritative view of protocol state.
 *
 * CONTRACT STATE IS THE ECONOMIC AUTHORITY. Everything a trader is told about
 * their money (balances, positions, entry, equity, liquidation price, funding
 * owed, vault holdings) is read from the deployed contracts here. No database
 * row, cache or index may contradict this file; when they differ, this file
 * is right.
 *
 * Derived values are asked of the contract wherever the contract can compute
 * them (equityE6, liquidationPriceE8, fundingOwedE6, quoteExec, convertToAssets),
 * so the app can never drift from settlement.
 */
import type { Hex, PublicClient } from 'viem';
import {
  globalCapacityE6,
  marketCapacityE6,
  sideCapacityE6,
} from '@midnat/protocol-math';

import { clearingHouseAbi, erc20Abi, oracleAnchorAbi, vaultAbi } from './abi.generated';
import type { AccountFunds, AnchorReading, GlobalRules, MarketOi, MarketRules } from './pretrade';
import { ASSET_SCALE_E6, PROTOCOL, symbolForKey, symbolKeyFor, type Address } from './registry';

export const STATUS_OPEN = 1;
export const STATUS_CLOSED = 2;
export const STATUS_LIQUIDATED = 3;

/**
 * Resting limit order status, mirroring the clearing house's own constants.
 *
 * Declared here as named values rather than re-derived anywhere else: a second
 * private copy of an on-chain status code is how a surface ends up confidently
 * describing an order that is in a different state than it says.
 */
export const ORDER_RESTING = 1;
export const ORDER_FILLED = 2;
export const ORDER_CANCELLED = 3;
export const ORDER_EXPIRED = 4;

/**
 * Why `executeLimitOrder` would refuse right now, straight from the contract.
 *
 * The clearing house answers this itself through `limitOrderFillable`, which
 * walks the SAME ordered gate the executing form walks. Nothing in the product
 * may predict fillability independently: a second prediction law disagrees
 * with settlement the moment either side changes, and the disagreement always
 * lands on the trader.
 */
export const ORDER_FILL_REASON = {
  0: 'FILLABLE',
  1: 'NOT_RESTING',
  2: 'EXPIRED',
  3: 'NOT_LISTED',
  4: 'HALTED',
  5: 'OPENS_NOT_ALLOWED',
  6: 'BELOW_MIN_COLLATERAL',
  7: 'BELOW_MIN_SIZE',
  8: 'LEVERAGE_BELOW_FLOOR',
  9: 'LEVERAGE_ABOVE_CAP',
  10: 'CAPACITY_EXHAUSTED',
  11: 'PRICE_UNREADABLE',
  12: 'LIMIT_NOT_REACHED',
  13: 'OPEN_FEE_ROSE',
} as const;

export type OrderFillReason = (typeof ORDER_FILL_REASON)[keyof typeof ORDER_FILL_REASON];

/**
 * A reason code the contract emitted that this build has no name for.
 *
 * A newer clearing house can add a gate. Mapping an unknown code onto a known
 * name would describe the wrong refusal; mapping it onto "fillable" would
 * invite a transaction that reverts. It degrades to its own state instead.
 */
export const ORDER_FILL_REASON_UNKNOWN = 'UNKNOWN' as const;

export function orderFillReason(code: number): OrderFillReason | typeof ORDER_FILL_REASON_UNKNOWN {
  return ORDER_FILL_REASON[code as keyof typeof ORDER_FILL_REASON] ?? ORDER_FILL_REASON_UNKNOWN;
}

export interface ChainLimitOrder {
  readonly id: bigint;
  readonly owner: Address;
  readonly status: number;
  readonly isLong: boolean;
  readonly createdAt: number;
  /** 0 means good-till-cancelled. Otherwise the last second it may fill. */
  readonly expiry: number;
  readonly symbol: string;
  readonly symbolKey: Hex;
  readonly collateralE6: bigint;
  readonly sizeE6: bigint;
  readonly limitPriceE8: bigint;
  /** Balance locked behind this order: collateral plus the fee quoted then. */
  readonly reservedE6: bigint;
  /**
   * The contract's own answer to "would this fill now", present only while the
   * order rests. A settled order has no live fillability, and inventing one
   * would put a live-sounding verdict on a finished row.
   */
  readonly fill: OrderFillability | null;
}

export type OrderCapacityConstraintKind = 'GLOBAL' | 'MARKET' | 'SIDE';

/**
 * The first capacity gate that refuses a resting order, evaluated from the
 * same pinned block as the clearing house's own fillability verdict.
 *
 * The contract intentionally emits one CAPACITY_EXHAUSTED reason for all three
 * gates. This diagnostic does not replace that verdict; it explains which
 * ordered gate produced it and how much notional headroom that gate had.
 */
export interface OrderCapacityConstraint {
  readonly kind: OrderCapacityConstraintKind;
  readonly limitE6: bigint;
  readonly usedE6: bigint;
  readonly remainingE6: bigint;
}

export interface OrderFillability {
  readonly fillable: boolean;
  /**
   * The execution price the fill would use. null when the gate refused before
   * a price was derived: an unpriceable market has no execution price, and 0
   * would read as free.
   */
  readonly execE8: bigint | null;
  readonly reasonCode: number;
  readonly reason: OrderFillReason | typeof ORDER_FILL_REASON_UNKNOWN;
  readonly capacityConstraint: OrderCapacityConstraint | null;
}

export interface VaultState {
  /** Collateral held by the vault, in token units. */
  readonly totalAssets: bigint;
  /** Same figure in protocol E6 money, the way capacity uses it. */
  readonly navE6: bigint;
  readonly totalShares: bigint;
  /** Cash not committed to backing open positions, in E6. */
  readonly freeLiquidityE6: bigint;
  /**
   * The collateral the vault physically holds, in E6 -- the same quantity the
   * clearing house divides down in _processClaims before paying the deferred
   * queue. It is NOT freeLiquidityE6: free liquidity is the LP withdrawal cap
   * and subtracts both required backing and the whole unpaid claim queue, so
   * it can be zero while the vault still holds cash that pays claims.
   */
  readonly cashE6: bigint;
  readonly isInsolvent: boolean;
  readonly shareDecimals: number;
  /**
   * What one whole share converts to in E6 money, straight from the vault's
   * own conversion. Never divided by hand: the contract owns the rounding and
   * the virtual-share offset. null when no shares have been issued.
   */
  readonly sharePriceE6: bigint | null;
}

export interface ProtocolState {
  readonly globalMode: number;
  /**
   * Live launch state, read from the clearing house at the pinned block, not
   * from the deployment manifest. The manifest records what launch was set to
   * at deploy time; this is what it is now. While false, the clearing house
   * and vault revert LaunchLocked() on deposit, openPosition, placeLimitOrder
   * and vault deposit; custody exits are never launch-gated.
   */
  readonly launchEnabled: boolean;
  /**
   * The launch review digest the clearing house currently holds, at the same
   * pinned block, so what activated launch is visible next to whether it is on.
   */
  readonly launchReviewDigest: Hex;
  readonly globalOiFactorBps: number;
  readonly minCollateralE6: bigint;
  readonly minSizeE6: bigint;
  readonly totalOiE6: bigint;
  readonly custodyLedgerE6: bigint;
  readonly requiredBackingE6: bigint;
  readonly netTraderPnlMinusFundingE6: bigint;
  readonly totalUnpaidClaimE6: bigint;
  readonly vault: VaultState;
  /** Block the snapshot was taken at, so staleness is visible, not assumed. */
  readonly blockNumber: bigint;
}

export interface MarketState {
  readonly symbol: string;
  readonly symbolKey: Hex;
  readonly rules: MarketRules;
  readonly oi: MarketOi;
  readonly anchor: AnchorReading;
  readonly fundingRateMilliBpsPerHour: bigint;
  readonly lastFundingAccrualAt: number;
  readonly cumFundingMilliBpsSec: bigint;
  /** null when the contract refuses to price the market (stale, no price). */
  readonly markPriceE8: bigint | null;
}

/** The clearing house's aggregate for one market: its book and its rate. */
export interface MarketAgg {
  readonly symbol: string;
  readonly symbolKey: Hex;
  readonly longOiE6: bigint;
  readonly shortOiE6: bigint;
  /** Rate the contract charges, milli-bps per hour. Positive: longs pay. */
  readonly fundingRateMilliBpsPerHour: bigint;
  readonly lastFundingAccrualAt: number;
}

export interface ChainPosition {
  readonly id: bigint;
  readonly owner: Address;
  readonly status: number;
  readonly isLong: boolean;
  readonly openedAt: number;
  readonly symbol: string;
  readonly symbolKey: Hex;
  readonly sizeE6: bigint;
  readonly collateralE6: bigint;
  readonly entryPriceE8: bigint;
  readonly unitsE6: bigint;
  /** Equity at the anchored mark, funding included. null when unpriceable. */
  readonly equityE6: bigint | null;
  /** Contract's own liquidation threshold. 0n means "no finite threshold". */
  readonly liquidationPriceE8: bigint | null;
  readonly fundingOwedE6: bigint | null;
  readonly maintenanceMarginE6: bigint | null;
}

export interface AccountState {
  readonly address: Address;
  readonly funds: AccountFunds;
  /**
   * Collateral locked behind resting limit orders.
   *
   * Custodied exactly like free balance, and deliberately NOT part of it: it
   * cannot be withdrawn, cannot open a position directly and cannot back a
   * second order. A surface that adds the two together tells a trader they can
   * spend money the contract will refuse to release.
   */
  readonly reservedE6: bigint;
  /** Vault LP shares and what they are currently worth in token units. */
  readonly vaultShares: bigint;
  readonly vaultAssets: bigint;
  readonly vaultMaxWithdraw: bigint;
  /** Allowance the vault holds over the wallet's collateral, in E6. */
  readonly vaultAllowanceE6: bigint;
  /** Deferred payout the clearing house owes but the vault could not fund. */
  readonly unpaidClaimE6: bigint;
}

const chRead = { address: PROTOCOL.clearingHouse, abi: clearingHouseAbi } as const;
const vaultRead = { address: PROTOCOL.vault, abi: vaultAbi } as const;
const tokenRead = { address: PROTOCOL.collateral.address, abi: erc20Abi } as const;
const anchorRead = { address: PROTOCOL.oracleAnchor, abi: oracleAnchorAbi } as const;

/** A view that reverts is a fact, not a crash: it means "not priceable now". */
async function orNull<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

/**
 * @param blockNumber pin every read to one block so the returned figures
 *        describe a state that actually existed together. Omitted means
 *        `latest`, which is only safe when the caller does not combine these
 *        numbers with other reads.
 */
export async function readVaultState(
  client: PublicClient,
  blockNumber?: bigint,
): Promise<VaultState> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [totalAssets, totalShares, freeLiquidityE6, isInsolvent, shareDecimals, cashTokens] =
    await Promise.all([
      client.readContract({ ...vaultRead, ...at, functionName: 'totalAssets' }),
      client.readContract({ ...vaultRead, ...at, functionName: 'totalSupply' }),
      client.readContract({ ...vaultRead, ...at, functionName: 'freeLiquidity' }),
      client.readContract({ ...vaultRead, ...at, functionName: 'isInsolvent' }),
      client.readContract({ ...vaultRead, ...at, functionName: 'decimals' }),
      client.readContract({
        ...tokenRead,
        ...at,
        functionName: 'balanceOf',
        args: [PROTOCOL.vault],
      }),
    ]);
  const sharePriceE6 =
    totalShares > 0n
      ? (await client.readContract({
          ...vaultRead,
          ...at,
          functionName: 'convertToAssets',
          args: [10n ** BigInt(shareDecimals)],
        })) / ASSET_SCALE_E6
      : null;
  return {
    totalAssets,
    navE6: totalAssets / ASSET_SCALE_E6,
    totalShares,
    freeLiquidityE6,
    cashE6: cashTokens / ASSET_SCALE_E6,
    isInsolvent,
    shareDecimals: Number(shareDecimals),
    sharePriceE6,
  };
}

/**
 * A block-consistent snapshot of the protocol.
 *
 * WHY THE BLOCK IS FIXED FIRST: NAV, open interest, required backing and the
 * claim queue are combined downstream into capacity, utilisation and custody
 * reconciliation. Reading each at `latest` lets the head advance mid-flight,
 * so the figures can come from different blocks and describe a state that
 * never existed -- a utilisation that was never true, a custody check that
 * fails on nothing. Every read below is pinned to the block reported in
 * `blockNumber`, so the snapshot is a state the chain actually held.
 */
export async function readProtocolState(client: PublicClient): Promise<ProtocolState> {
  const blockNumber = await client.getBlockNumber();
  const at = { blockNumber } as const;
  const [
    globalMode,
    launchEnabled,
    launchReviewDigest,
    globalOiFactorBps,
    minCollateralE6,
    minSizeE6,
    totalOiE6,
    custodyLedgerE6,
    requiredBackingE6,
    netTraderPnlMinusFundingE6,
    totalUnpaidClaimE6,
    vault,
  ] = await Promise.all([
    client.readContract({ ...chRead, ...at, functionName: 'globalMode' }),
    client.readContract({ ...chRead, ...at, functionName: 'launchEnabled' }),
    client.readContract({ ...chRead, ...at, functionName: 'launchReviewDigest' }),
    client.readContract({ ...chRead, ...at, functionName: 'globalOiFactorBps' }),
    client.readContract({ ...chRead, ...at, functionName: 'minCollateralE6' }),
    client.readContract({ ...chRead, ...at, functionName: 'minSizeE6' }),
    client.readContract({ ...chRead, ...at, functionName: 'totalOiE6' }),
    client.readContract({ ...chRead, ...at, functionName: 'custodyLedgerE6' }),
    client.readContract({ ...chRead, ...at, functionName: 'requiredBackingE6' }),
    client.readContract({ ...chRead, ...at, functionName: 'netTraderPnlMinusFundingE6' }),
    client.readContract({ ...chRead, ...at, functionName: 'totalUnpaidClaimE6' }),
    readVaultState(client, blockNumber),
  ]);
  return {
    globalMode: Number(globalMode),
    launchEnabled: Boolean(launchEnabled),
    launchReviewDigest: launchReviewDigest as Hex,
    globalOiFactorBps: Number(globalOiFactorBps),
    minCollateralE6,
    minSizeE6,
    totalOiE6,
    custodyLedgerE6,
    requiredBackingE6,
    netTraderPnlMinusFundingE6,
    totalUnpaidClaimE6,
    vault,
    blockNumber,
  };
}

/**
 * Live launch state, read on its own from the clearing house.
 *
 * The write path needs the freshest possible launch truth immediately before
 * a wallet prompt, without paying for a whole protocol snapshot. This reads
 * only launchEnabled, straight from the chain, so a decision to open exposure
 * is made against what the chain says now -- never the deploy-time manifest.
 * It throws if the read fails; the caller fails closed rather than guessing.
 */
export async function readLaunchEnabled(client: PublicClient): Promise<boolean> {
  const launchEnabled = await client.readContract({ ...chRead, functionName: 'launchEnabled' });
  return Boolean(launchEnabled);
}

/** The subset of ProtocolState that pretrade validation consumes. */
export function globalRulesFrom(state: ProtocolState): GlobalRules {
  return {
    globalMode: state.globalMode,
    globalOiFactorBps: state.globalOiFactorBps,
    minCollateralE6: state.minCollateralE6,
    minSizeE6: state.minSizeE6,
    totalOiE6: state.totalOiE6,
    navE6: state.vault.navE6,
  };
}

export async function readMarketState(
  client: PublicClient,
  symbol: string,
  blockNumber?: bigint,
): Promise<MarketState | null> {
  const symbolKey = symbolKeyFor(symbol);
  if (!symbolKey) return null;
  const snapshotBlock = blockNumber ?? (await client.getBlockNumber());
  const at = { blockNumber: snapshotBlock } as const;
  const [market, agg, anchored, markPriceE8] = await Promise.all([
    client.readContract({ ...chRead, ...at, functionName: 'getMarket', args: [symbolKey] }),
    client.readContract({ ...chRead, ...at, functionName: 'getAgg', args: [symbolKey] }),
    client.readContract({ ...anchorRead, ...at, functionName: 'latestFor', args: [symbol] }),
    orNull(client.readContract({ ...chRead, ...at, functionName: 'markPriceE8', args: [symbolKey] })),
  ]);
  const p = market.params;
  return {
    symbol,
    symbolKey,
    rules: {
      listed: market.listed,
      mode: Number(market.mode),
      maxLeverageX: Number(p.maxLeverageX),
      maintenanceMarginBps: Number(p.maintenanceMarginBps),
      openFeeBps: Number(p.openFeeBps),
      closeFeeBps: Number(p.closeFeeBps),
      liqFeeBps: Number(p.liqFeeBps),
      baseSpreadBps: Number(p.baseSpreadBps),
      impactScaleBps: Number(p.impactScaleBps),
      impactMaxBps: Number(p.impactMaxBps),
      marketOiFactorBps: Number(p.marketOiFactorBps),
      sideOiFactorBps: Number(p.sideOiFactorBps),
      maxConfidenceBps: Number(p.maxConfidenceBps),
      maxPriceAgeSec: Number(p.maxPriceAgeSec),
    },
    oi: { longOiE6: agg.longOiE6, shortOiE6: agg.shortOiE6 },
    anchor: {
      priceE8: anchored.price,
      confidenceBps: Number(anchored.confidenceBps),
      timestamp: Number(anchored.timestamp),
    },
    fundingRateMilliBpsPerHour: agg.fundingRateMilliBpsPerHour,
    lastFundingAccrualAt: Number(agg.lastFundingAccrualAt),
    cumFundingMilliBpsSec: agg.cumFundingMilliBpsSec,
    markPriceE8,
  };
}

/**
 * The clearing house's own aggregate for one market: the open interest it is
 * actually carrying and the funding rate it is actually charging.
 *
 * One contract call, deliberately: this is the read a surface makes when it
 * needs the market's live book and nothing else, so it stays cheap enough to
 * poll on a public testnet RPC. `readMarketState` remains the full snapshot.
 */
export async function readMarketAgg(client: PublicClient, symbol: string): Promise<MarketAgg | null> {
  const symbolKey = symbolKeyFor(symbol);
  if (!symbolKey) return null;
  const agg = await client.readContract({ ...chRead, functionName: 'getAgg', args: [symbolKey] });
  return {
    symbol,
    symbolKey,
    longOiE6: agg.longOiE6,
    shortOiE6: agg.shortOiE6,
    fundingRateMilliBpsPerHour: agg.fundingRateMilliBpsPerHour,
    lastFundingAccrualAt: Number(agg.lastFundingAccrualAt),
  };
}

/** One position by id, whatever its status. Settled positions keep their
    record on chain, so this answers for closed and liquidated ids too. */
export async function readPositionById(client: PublicClient, id: bigint): Promise<ChainPosition | null> {
  return hydratePosition(client, id, await client.getBlockNumber());
}

export async function readAllMarkets(client: PublicClient): Promise<MarketState[]> {
  const blockNumber = await client.getBlockNumber();
  const states = await Promise.all(
    PROTOCOL.markets.map((m) =>
      readMarketState(client, m.symbol, blockNumber),
    ),
  );
  return states.filter((s): s is MarketState => s !== null);
}

/**
 * The contract's own execution quote: anchored mark plus spread and size
 * impact, computed by the same code that will price the fill. The client does
 * not reimplement it.
 */
export async function quoteExecution(
  client: PublicClient,
  args: { symbol: string; isLong: boolean; increase: boolean; sizeE6: bigint },
): Promise<{ markE8: bigint; execE8: bigint } | null> {
  const symbolKey = symbolKeyFor(args.symbol);
  if (!symbolKey || args.sizeE6 <= 0n) return null;
  const result = await orNull(
    client.readContract({
      ...chRead,
      functionName: 'quoteExec',
      args: [symbolKey, args.isLong, args.increase, args.sizeE6],
    }),
  );
  if (!result) return null;
  return { markE8: result[0], execE8: result[1] };
}

export async function readAccountState(client: PublicClient, address: Address): Promise<AccountState> {
  const blockNumber = await client.getBlockNumber();
  const at = { blockNumber } as const;
  const [
    availableE6,
    reservedE6,
    walletTokens,
    allowanceTokens,
    vaultAllowanceTokens,
    gasWei,
    shares,
    maxWithdraw,
    unpaidClaimE6,
  ] = await Promise.all([
    client.readContract({ ...chRead, ...at, functionName: 'availableE6', args: [address] }),
    client.readContract({ ...chRead, ...at, functionName: 'reservedE6', args: [address] }),
    client.readContract({ ...tokenRead, ...at, functionName: 'balanceOf', args: [address] }),
    client.readContract({ ...tokenRead, ...at, functionName: 'allowance', args: [address, PROTOCOL.clearingHouse] }),
    client.readContract({ ...tokenRead, ...at, functionName: 'allowance', args: [address, PROTOCOL.vault] }),
    client.getBalance({ address, blockNumber }),
    client.readContract({ ...vaultRead, ...at, functionName: 'balanceOf', args: [address] }),
    client.readContract({ ...vaultRead, ...at, functionName: 'maxWithdraw', args: [address] }),
    client.readContract({ ...chRead, ...at, functionName: 'unpaidClaimE6', args: [address] }),
  ]);
  const vaultAssets =
    shares > 0n
      ? await client.readContract({
          ...vaultRead,
          ...at,
          functionName: 'convertToAssets',
          args: [shares],
        })
      : 0n;
  return {
    address,
    reservedE6,
    funds: {
      availableE6,
      walletE6: walletTokens / ASSET_SCALE_E6,
      allowanceE6: allowanceTokens / ASSET_SCALE_E6,
      gasWei,
    },
    vaultShares: shares,
    vaultAssets,
    vaultMaxWithdraw: maxWithdraw,
    vaultAllowanceE6: vaultAllowanceTokens / ASSET_SCALE_E6,
    unpaidClaimE6,
  };
}

async function hydratePosition(
  client: PublicClient,
  id: bigint,
  blockNumber: bigint,
): Promise<ChainPosition | null> {
  const at = { blockNumber } as const;
  const p = await client.readContract({ ...chRead, ...at, functionName: 'getPosition', args: [id] });
  const symbol = symbolForKey(p.symbolKey) ?? p.symbolKey;
  const base = {
    id,
    owner: p.owner as Address,
    status: Number(p.status),
    isLong: p.isLong,
    openedAt: Number(p.openedAt),
    symbol,
    symbolKey: p.symbolKey,
    sizeE6: p.sizeE6,
    collateralE6: p.collateralE6,
    entryPriceE8: p.entryPriceE8,
    unitsE6: p.unitsE6,
  };
  if (Number(p.status) !== STATUS_OPEN) {
    return { ...base, equityE6: null, liquidationPriceE8: null, fundingOwedE6: null, maintenanceMarginE6: null };
  }
  const [equityE6, liquidationPriceE8, fundingOwedE6, maintenanceMarginE6] = await Promise.all([
    orNull(client.readContract({ ...chRead, ...at, functionName: 'equityE6', args: [id] })),
    orNull(client.readContract({ ...chRead, ...at, functionName: 'liquidationPriceE8', args: [id] })),
    orNull(client.readContract({ ...chRead, ...at, functionName: 'fundingOwedE6', args: [id] })),
    orNull(client.readContract({ ...chRead, ...at, functionName: 'maintenanceMarginE6', args: [id] })),
  ]);
  return { ...base, equityE6, liquidationPriceE8, fundingOwedE6, maintenanceMarginE6 };
}

/**
 * Every position the clearing house has ever recorded for this wallet, open
 * and settled, reconstructed from contract state alone. No index, no cache,
 * no server: if the app can reach the chain it can rebuild the account.
 */
export async function readPositions(client: PublicClient, address: Address): Promise<ChainPosition[]> {
  const blockNumber = await client.getBlockNumber();
  const ids = await client.readContract({
    ...chRead,
    blockNumber,
    functionName: 'positionIdsOf',
    args: [address],
  });
  const positions = await Promise.all(
    ids.map((id) => hydratePosition(client, id, blockNumber)),
  );
  return positions.filter((p): p is ChainPosition => p !== null).sort((a, b) => (a.id < b.id ? 1 : -1));
}

export async function readOpenPositions(client: PublicClient, address: Address): Promise<ChainPosition[]> {
  return (await readPositions(client, address)).filter((p) => p.status === STATUS_OPEN);
}

/**
 * Ask the contract whether an order would fill, and why not.
 *
 * The view itself does not revert, so a throw here is a transport failure, not
 * an answer. It propagates rather than being flattened into "not fillable":
 * an unreachable node is not a refusal, and printing one as the other tells a
 * trader their order is blocked when nothing about it has changed.
 */
export async function readOrderFillability(
  client: PublicClient,
  id: bigint,
  blockNumber?: bigint,
): Promise<OrderFillability> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const [fillable, execE8, reason] = await client.readContract({
    ...chRead,
    ...at,
    functionName: 'limitOrderFillable',
    args: [id],
  });
  const code = Number(reason);
  return {
    fillable,
    // The contract returns 0 both for "no price was derived" and, in
    // principle, for a genuinely zero price. Zero is not a tradeable price
    // here, so it is reported as absent rather than printed as a number.
    execE8: execE8 === 0n ? null : execE8,
    reasonCode: code,
    reason: orderFillReason(code),
    capacityConstraint: null,
  };
}

async function readOrderCapacityConstraint(
  client: PublicClient,
  order: {
    readonly symbolKey: Hex;
    readonly isLong: boolean;
    readonly sizeE6: bigint;
  },
  blockNumber: bigint,
): Promise<OrderCapacityConstraint | null> {
  const at = { blockNumber } as const;
  const [globalOiFactorBps, totalOiE6, vault, market, agg] = await Promise.all([
    client.readContract({ ...chRead, ...at, functionName: 'globalOiFactorBps' }),
    client.readContract({ ...chRead, ...at, functionName: 'totalOiE6' }),
    readVaultState(client, blockNumber),
    client.readContract({
      ...chRead,
      ...at,
      functionName: 'getMarket',
      args: [order.symbolKey],
    }),
    client.readContract({
      ...chRead,
      ...at,
      functionName: 'getAgg',
      args: [order.symbolKey],
    }),
  ]);

  const remaining = (limitE6: bigint, usedE6: bigint) =>
    limitE6 > usedE6 ? limitE6 - usedE6 : 0n;
  const globalLimitE6 = globalCapacityE6(vault.navE6, Number(globalOiFactorBps));
  if (totalOiE6 + order.sizeE6 > globalLimitE6) {
    return {
      kind: 'GLOBAL',
      limitE6: globalLimitE6,
      usedE6: totalOiE6,
      remainingE6: remaining(globalLimitE6, totalOiE6),
    };
  }

  const marketUsedE6 = agg.longOiE6 + agg.shortOiE6;
  const marketLimitE6 = marketCapacityE6(
    vault.navE6,
    Number(market.params.marketOiFactorBps),
  );
  if (marketUsedE6 + order.sizeE6 > marketLimitE6) {
    return {
      kind: 'MARKET',
      limitE6: marketLimitE6,
      usedE6: marketUsedE6,
      remainingE6: remaining(marketLimitE6, marketUsedE6),
    };
  }

  const sideUsedE6 = order.isLong ? agg.longOiE6 : agg.shortOiE6;
  const sideLimitE6 = sideCapacityE6(
    marketLimitE6,
    Number(market.params.sideOiFactorBps),
  );
  if (sideUsedE6 + order.sizeE6 > sideLimitE6) {
    return {
      kind: 'SIDE',
      limitE6: sideLimitE6,
      usedE6: sideUsedE6,
      remainingE6: remaining(sideLimitE6, sideUsedE6),
    };
  }

  return null;
}

async function hydrateOrder(
  client: PublicClient,
  id: bigint,
  blockNumber: bigint,
): Promise<ChainLimitOrder | null> {
  const o = await client.readContract({
    ...chRead,
    blockNumber,
    functionName: 'getLimitOrder',
    args: [id],
  });
  if (o.owner === '0x0000000000000000000000000000000000000000') return null;
  const status = Number(o.status);
  let fill: OrderFillability | null = null;
  if (status === ORDER_RESTING) {
    const verdict = await readOrderFillability(client, id, blockNumber);
    fill =
      verdict.reason === 'CAPACITY_EXHAUSTED'
        ? {
            ...verdict,
            capacityConstraint: await readOrderCapacityConstraint(
              client,
              {
                symbolKey: o.symbolKey,
                isLong: o.isLong,
                sizeE6: o.sizeE6,
              },
              blockNumber,
            ),
          }
        : verdict;
  }
  return {
    id,
    owner: o.owner as Address,
    status,
    isLong: o.isLong,
    createdAt: Number(o.createdAt),
    expiry: Number(o.expiry),
    symbol: symbolForKey(o.symbolKey) ?? o.symbolKey,
    symbolKey: o.symbolKey,
    collateralE6: o.collateralE6,
    sizeE6: o.sizeE6,
    limitPriceE8: o.limitPriceE8,
    reservedE6: o.reservedE6,
    fill,
  };
}

/**
 * Every limit order the clearing house has ever recorded for this wallet,
 * resting and retired, newest first. Contract state only: no index, no cache.
 */
export async function readLimitOrders(client: PublicClient, address: Address): Promise<ChainLimitOrder[]> {
  const blockNumber = await client.getBlockNumber();
  const ids = await client.readContract({
    ...chRead,
    blockNumber,
    functionName: 'limitOrderIdsOf',
    args: [address],
  });
  const orders = await Promise.all(
    ids.map((id) => hydrateOrder(client, id, blockNumber)),
  );
  return orders.filter((o): o is ChainLimitOrder => o !== null).sort((a, b) => (a.id < b.id ? 1 : -1));
}

/** Only the orders still waiting. */
export async function readRestingOrders(client: PublicClient, address: Address): Promise<ChainLimitOrder[]> {
  return (await readLimitOrders(client, address)).filter((o) => o.status === ORDER_RESTING);
}
