/**
 * The single write boundary.
 *
 * Every state changing call MIDNAT makes goes through this file: approve,
 * deposit, open, close, withdraw, vault deposit, vault withdraw, claim. There
 * is no second place in the codebase that builds a transaction, so the
 * network guard, the pre-flight simulation, the error decoding and the
 * lifecycle vocabulary are enforced once and cannot be forgotten.
 *
 * LIFECYCLE LAW. A transaction is exactly one of:
 *   BLOCKED    refused before signing, with the contract's own reason
 *   REJECTED   declined in the wallet: nothing was submitted
 *   PENDING    broadcast, not yet mined
 *   CONFIRMED  mined and successful
 *   REVERTED   mined and refused by the contract
 *   UNKNOWN    we stopped waiting, or the node lost sight of it
 *
 * UNKNOWN IS NOT FAILURE. A timeout means the client does not know the
 * outcome, and the only honest recovery is to reconcile against chain state.
 * Nothing in this file may turn a timeout into "failed".
 */
import type { Account, Hex, PublicClient, WalletClient } from 'viem';

import { clearingHouseAbi, erc20Abi, vaultAbi } from './abi.generated';
import {
  NO_ACCOUNT_ERROR,
  WRONG_NETWORK_ERROR,
  classifyWriteError,
  decodeContractError,
  describeContractError,
  type ProtocolError,
} from './errors';
import { ASSET_SCALE_E6, PROTOCOL, protocolChain, symbolKeyFor, type Address } from './registry';

export type TxKind =
  | 'APPROVE'
  | 'DEPOSIT'
  | 'OPEN'
  | 'CLOSE'
  | 'WITHDRAW'
  | 'CLAIM'
  | 'VAULT_DEPOSIT'
  | 'VAULT_WITHDRAW'
  | 'PLACE_ORDER'
  | 'CANCEL_ORDER'
  | 'EXECUTE_ORDER';

export type TxPhase = 'BLOCKED' | 'REJECTED' | 'PENDING' | 'CONFIRMED' | 'REVERTED' | 'UNKNOWN';

/**
 * The write kinds the deployed contracts refuse with LaunchLocked() while
 * launchEnabled is false. This mirrors the on-chain guards exactly:
 *   - clearing house deposit(), openPosition(), placeLimitOrder()
 *   - vault _deposit() (deposit/mint)
 * APPROVE is included because an approval only ever precedes a launch-gated
 * deposit here; approving what cannot be deposited would waste a signature.
 *
 * Deliberately NOT gated, because the contracts do not gate them and a
 * released-locked or emergency deployment must still let custody out:
 *   CLOSE, WITHDRAW, CLAIM, VAULT_WITHDRAW, CANCEL_ORDER.
 * These are the price-free custody exits and the close-only path. Executing a
 * resting order is gated because executeLimitOrder() enters _open().
 */
export const LAUNCH_GATED_KINDS: ReadonlySet<TxKind> = new Set<TxKind>([
  'APPROVE',
  'DEPOSIT',
  'OPEN',
  'PLACE_ORDER',
  'VAULT_DEPOSIT',
  'EXECUTE_ORDER',
]);

/** True when this kind is refused on chain while launch is disabled. */
export function isLaunchGatedKind(kind: TxKind): boolean {
  return LAUNCH_GATED_KINDS.has(kind);
}

/** Unlimited approval is deliberately not offered. See approveIntent. */
export interface WriteIntent {
  readonly kind: TxKind;
  readonly to: Address;
  readonly abi: unknown;
  readonly functionName: string;
  readonly args: readonly unknown[];
  /** One line for receipts, history and logs. */
  readonly label: string;
}

export interface WriteContext {
  readonly publicClient: PublicClient;
  readonly walletClient: WalletClient;
  readonly account: Address;
}

export type TxOutcome =
  | { readonly phase: 'CONFIRMED'; readonly hash: Hex; readonly blockNumber: bigint; readonly gasUsed: bigint }
  | { readonly phase: 'REVERTED'; readonly hash: Hex; readonly blockNumber: bigint; readonly error: ProtocolError }
  | { readonly phase: 'UNKNOWN'; readonly hash: Hex; readonly waitedMs: number; readonly error: ProtocolError };

/* ---------------------------------------------------------------------- */
/* Intents                                                                  */
/* ---------------------------------------------------------------------- */

/**
 * APPROVAL POLICY: exact amount, never unlimited.
 *
 * An unlimited allowance is a standing permission for the clearing house to
 * move every token this wallet will ever hold, including after an upgrade or
 * a key compromise elsewhere. MIDNAT approves precisely what the pending
 * deposit needs, so the standing risk after a trade is zero. The cost is one
 * approval per deposit that exceeds the current allowance, which is a fair
 * price and is stated in the UI.
 */
export function approveIntent(amountTokens: bigint): WriteIntent {
  return {
    kind: 'APPROVE',
    to: PROTOCOL.collateral.address,
    abi: erc20Abi,
    functionName: 'approve',
    args: [PROTOCOL.clearingHouse, amountTokens],
    label: `Approve ${PROTOCOL.collateral.symbol} for the clearing house`,
  };
}

export function depositIntent(amountTokens: bigint): WriteIntent {
  return {
    kind: 'DEPOSIT',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'deposit',
    args: [amountTokens],
    label: `Deposit ${PROTOCOL.collateral.symbol} into the clearing house`,
  };
}

export function withdrawIntent(amountE6: bigint): WriteIntent {
  return {
    kind: 'WITHDRAW',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'withdraw',
    args: [amountE6],
    label: `Withdraw ${PROTOCOL.collateral.symbol} from the clearing house`,
  };
}

export function openIntent(args: {
  symbol: string;
  isLong: boolean;
  collateralE6: bigint;
  sizeE6: bigint;
  priceBoundE8: bigint;
  deadline: bigint;
}): WriteIntent {
  const symbolKey = symbolKeyFor(args.symbol);
  if (!symbolKey) throw new Error(`${args.symbol} is not listed in the deployment registry`);
  return {
    kind: 'OPEN',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'openPosition',
    args: [symbolKey, args.isLong, args.collateralE6, args.sizeE6, args.priceBoundE8, args.deadline],
    label: `Open ${args.isLong ? 'long' : 'short'} ${args.symbol}`,
  };
}

export function closeIntent(args: { id: bigint; symbol: string; priceBoundE8: bigint; deadline: bigint }): WriteIntent {
  return {
    kind: 'CLOSE',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'closePosition',
    args: [args.id, args.priceBoundE8, args.deadline],
    label: `Close ${args.symbol} position #${args.id}`,
  };
}

/**
 * Place a resting limit order.
 *
 * There is no deadline argument, unlike the market path: an order's whole
 * purpose is to outlive the moment it was written, and its `expiry` is the
 * order's own lifetime rather than a bound on transaction inclusion.
 *
 * `expiry` is a unix second, 0 for good-till-cancelled. It is passed through
 * exactly as given; nothing here rounds it, because a rounded expiry is a
 * different order than the one the trader agreed to.
 */
export function placeOrderIntent(args: {
  symbol: string;
  isLong: boolean;
  collateralE6: bigint;
  sizeE6: bigint;
  limitPriceE8: bigint;
  expiry: bigint;
}): WriteIntent {
  const symbolKey = symbolKeyFor(args.symbol);
  if (!symbolKey) throw new Error(`${args.symbol} is not listed in the deployment registry`);
  return {
    kind: 'PLACE_ORDER',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'placeLimitOrder',
    args: [symbolKey, args.isLong, args.collateralE6, args.sizeE6, args.limitPriceE8, args.expiry],
    label: `Place ${args.isLong ? 'long' : 'short'} ${args.symbol} limit order`,
  };
}

export function cancelOrderIntent(args: { id: bigint; symbol: string }): WriteIntent {
  return {
    kind: 'CANCEL_ORDER',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'cancelLimitOrder',
    args: [args.id],
    label: `Cancel ${args.symbol} order #${args.id}`,
  };
}

/**
 * Execute someone's resting order.
 *
 * Deliberately callable by anyone, including this app on behalf of a wallet
 * that is not the owner: a resting order that only its owner could fill would
 * need its owner online at the moment the price arrived, which is the one
 * thing a resting order exists to avoid. The contract decides the execution
 * price and pays the position to the order's owner, not to the executor, so
 * permissionless execution moves no value to the caller.
 */
export function executeOrderIntent(args: { id: bigint; symbol: string }): WriteIntent {
  return {
    kind: 'EXECUTE_ORDER',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'executeLimitOrder',
    args: [args.id],
    label: `Execute ${args.symbol} order #${args.id}`,
  };
}

export function claimIntent(): WriteIntent {
  return {
    kind: 'CLAIM',
    to: PROTOCOL.clearingHouse,
    abi: clearingHouseAbi,
    functionName: 'claimDeferredPayout',
    args: [],
    label: 'Claim deferred payout',
  };
}

export function vaultApproveIntent(amountTokens: bigint): WriteIntent {
  return {
    kind: 'APPROVE',
    to: PROTOCOL.collateral.address,
    abi: erc20Abi,
    functionName: 'approve',
    args: [PROTOCOL.vault, amountTokens],
    label: `Approve ${PROTOCOL.collateral.symbol} for the vault`,
  };
}

export function vaultDepositIntent(amountTokens: bigint, receiver: Address): WriteIntent {
  return {
    kind: 'VAULT_DEPOSIT',
    to: PROTOCOL.vault,
    abi: vaultAbi,
    functionName: 'deposit',
    args: [amountTokens, receiver],
    label: `Deposit ${PROTOCOL.collateral.symbol} into the vault`,
  };
}

export function vaultWithdrawIntent(amountTokens: bigint, receiver: Address, owner: Address): WriteIntent {
  return {
    kind: 'VAULT_WITHDRAW',
    to: PROTOCOL.vault,
    abi: vaultAbi,
    functionName: 'withdraw',
    args: [amountTokens, receiver, owner],
    label: `Withdraw ${PROTOCOL.collateral.symbol} from the vault`,
  };
}

/** Token units for an E6 amount, at the collateral's real decimals. */
export function tokensFromE6(amountE6: bigint): bigint {
  return amountE6 * ASSET_SCALE_E6;
}

/** E6 for a token amount, floored the way the contract floors it. */
export function e6FromTokens(amountTokens: bigint): bigint {
  return amountTokens / ASSET_SCALE_E6;
}

/* ---------------------------------------------------------------------- */
/* Submission                                                               */
/* ---------------------------------------------------------------------- */

export type PreparedWrite =
  | { readonly ok: true; readonly intent: WriteIntent; readonly gas: bigint | null }
  | { readonly ok: false; readonly intent: WriteIntent; readonly error: ProtocolError };

/**
 * Simulate against live state before asking for a signature.
 *
 * A transaction the protocol will refuse must never reach the wallet: the
 * trader would pay gas to be told no. A simulation that fails for a decodable
 * contract reason blocks with that reason. A simulation that fails because
 * the network is unreachable also blocks, because the client cannot claim the
 * order is valid when it cannot see the chain.
 */
export async function prepareWrite(ctx: WriteContext, intent: WriteIntent): Promise<PreparedWrite> {
  try {
    const { request } = await ctx.publicClient.simulateContract({
      address: intent.to,
      abi: intent.abi as never,
      functionName: intent.functionName as never,
      args: intent.args as never,
      account: ctx.account,
    });
    const gas = typeof request.gas === 'bigint' ? request.gas : null;
    return { ok: true, intent, gas };
  } catch (err) {
    return { ok: false, intent, error: classifyWriteError(err) };
  }
}

export class WriteRefused extends Error {
  constructor(readonly protocolError: ProtocolError) {
    super(protocolError.message);
    this.name = 'WriteRefused';
  }
}

/**
 * Send a prepared intent. Guards the network and the account here, once, so
 * no caller can submit to the wrong chain or from an unexpected address.
 */
export async function submitWrite(ctx: WriteContext, intent: WriteIntent): Promise<Hex> {
  if (!ctx.account) throw new WriteRefused(NO_ACCOUNT_ERROR);
  const chainId = await ctx.walletClient.getChainId();
  if (chainId !== PROTOCOL.chainId) throw new WriteRefused(WRONG_NETWORK_ERROR);

  const account = (ctx.walletClient.account ?? ctx.account) as Account | Address;
  try {
    return await ctx.walletClient.writeContract({
      address: intent.to,
      abi: intent.abi as never,
      functionName: intent.functionName as never,
      args: intent.args as never,
      account,
      chain: ctx.walletClient.chain ?? protocolChain,
    });
  } catch (err) {
    throw new WriteRefused(classifyWriteError(err));
  }
}

/** Simulate, then submit. The two steps callers always want together. */
export async function prepareAndSubmit(ctx: WriteContext, intent: WriteIntent): Promise<Hex> {
  const prepared = await prepareWrite(ctx, intent);
  if (!prepared.ok) throw new WriteRefused(prepared.error);
  return submitWrite(ctx, intent);
}

/**
 * Ask the chain why a mined transaction reverted by replaying the exact call
 * at the block it was mined in. Receipts carry no reason; this recovers one
 * so the user is told what the protocol refused rather than "failed".
 */
async function explainRevert(client: PublicClient, hash: Hex, blockNumber: bigint): Promise<ProtocolError> {
  const generic: ProtocolError = {
    code: 'REVERTED',
    source: 'CONTRACT',
    title: 'Transaction refused',
    message: 'The contract refused this transaction on chain. Nothing in your account changed.',
  };
  try {
    const tx = await client.getTransaction({ hash });
    await client.call({
      account: tx.from,
      to: tx.to ?? undefined,
      data: tx.input,
      value: tx.value,
      blockNumber,
    });
    return generic;
  } catch (err) {
    const classified = classifyWriteError(err);
    return classified.source === 'CONTRACT' ? classified : generic;
  }
}

/**
 * Wait until reads can see the block a write landed in.
 *
 * The public RPC is load balanced, so a receipt from one node can arrive
 * before another node has the state. Without this, an approval that just
 * confirmed is followed by "approval too small" on the very next step, which
 * is a lie told confidently. Observed on X Layer testnet, not theoretical.
 */
export async function waitForReadableBlock(
  client: PublicClient,
  blockNumber: bigint,
  timeoutMs = 20_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await client.getBlockNumber({ cacheTime: 0 })) >= blockNumber) return true;
    } catch {
      /* transport hiccup: keep waiting until the deadline */
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * Poll a read until it reflects an expected state, for the cases where being
 * wrong is worse than being slow (allowance before a deposit, balance before
 * an open). Returns whether it converged; the caller decides what to do, and
 * nothing here pretends convergence that did not happen.
 */
export async function waitForChainState<T>(
  read: () => Promise<T>,
  satisfied: (value: T) => boolean,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<{ converged: boolean; value: T }> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const intervalMs = options.intervalMs ?? 750;
  const deadline = Date.now() + timeoutMs;
  let value = await read();
  while (!satisfied(value)) {
    if (Date.now() >= deadline) return { converged: false, value };
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    value = await read();
  }
  return { converged: true, value };
}

export interface AwaitOptions {
  /** How long to wait before reporting UNKNOWN. Default 90s. */
  readonly timeoutMs?: number;
  readonly onPending?: (hash: Hex) => void;
  /**
   * After a receipt, wait for the read path to reach that block. On by
   * default: every staged flow in the product reads right after a write.
   */
  readonly settleReads?: boolean;
}

/**
 * Wait for an outcome, and be honest when there is not one yet.
 *
 * Replacement (speed up / cancel in the wallet) is followed rather than
 * treated as a loss, because the trader's intent survived the replacement.
 */
export async function awaitOutcome(
  client: PublicClient,
  hash: Hex,
  options: AwaitOptions = {},
): Promise<TxOutcome> {
  const timeoutMs = options.timeoutMs ?? 90_000;
  const startedAt = Date.now();
  options.onPending?.(hash);
  let finalHash = hash;
  try {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: timeoutMs,
      onReplaced: (replacement) => {
        finalHash = replacement.transaction.hash;
      },
    });
    if (receipt.status === 'success') {
      if (options.settleReads !== false) await waitForReadableBlock(client, receipt.blockNumber);
      return {
        phase: 'CONFIRMED',
        hash: receipt.transactionHash,
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed,
      };
    }
    return {
      phase: 'REVERTED',
      hash: receipt.transactionHash,
      blockNumber: receipt.blockNumber,
      error: await explainRevert(client, receipt.transactionHash, receipt.blockNumber),
    };
  } catch (err) {
    const waitedMs = Date.now() - startedAt;
    const name = err instanceof Error ? err.name : '';
    const text = err instanceof Error ? err.message : String(err);
    const dropped = /TransactionNotFound/i.test(name) || /could not be found/i.test(text);
    return {
      phase: 'UNKNOWN',
      hash: finalHash,
      waitedMs,
      error: {
        code: dropped ? 'TX_NOT_FOUND' : 'TX_TIMEOUT',
        source: 'NETWORK',
        title: 'Outcome not confirmed yet',
        message: dropped
          ? 'The network can no longer see this transaction. It may still be mined. Your position list is rebuilt from chain state, so it will show the truth once the network settles.'
          : `The transaction was submitted but has not been confirmed after ${Math.round(waitedMs / 1000)} seconds. It may still succeed. Nothing here is a failure yet.`,
      },
    };
  }
}

/** Decode a revert payload straight from a raw hex string, for ops tooling. */
export function explainRevertData(data: Hex): ProtocolError {
  const decoded = decodeContractError(data);
  return decoded
    ? describeContractError(decoded.errorName, decoded.args)
    : {
        code: 'UNRECOGNISED_REVERT',
        source: 'CONTRACT',
        title: 'Transaction refused',
        message: 'The contract refused this transaction and the reason could not be decoded.',
      };
}
