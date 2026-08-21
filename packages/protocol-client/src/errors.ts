/**
 * Turning chain failures into professional product copy.
 *
 * A trader must never be shown `0x1f2a2005`, "execution reverted", or a raw
 * provider stack. Every refusal the deployed contracts can produce is decoded
 * to its ABI error and given a title and one sentence that says what the
 * protocol refused and what would change it.
 *
 * The error names come from the generated ABIs, so an error added to a
 * contract and regenerated shows up here as an honest "unrecognised refusal"
 * naming the error, rather than as silence.
 */
import { decodeErrorResult, type Hex } from 'viem';

import { clearingHouseAbi, erc20Abi, oracleAnchorAbi, vaultAbi } from './abi.generated';
import { PROTOCOL } from './registry';

export type ProtocolErrorSource = 'CONTRACT' | 'WALLET' | 'NETWORK' | 'CLIENT';

export interface ProtocolError {
  /** Machine code for tests and telemetry. */
  readonly code: string;
  /** Where the refusal came from. Drives whether the app blames the protocol. */
  readonly source: ProtocolErrorSource;
  readonly title: string;
  readonly message: string;
  /** ABI error name when one was decoded. */
  readonly errorName?: string;
  readonly args?: readonly unknown[];
}

const collateral = PROTOCOL.collateral.symbol;

type Copy = { title: string; message: string } | ((args: readonly unknown[]) => { title: string; message: string });

/**
 * One entry per error in the deployed ABIs. Admin-only errors are included
 * because a misconfigured client can still hit them, and "you are not the
 * owner" is a better sentence than a hex selector.
 */
const CONTRACT_COPY: Record<string, Copy> = {
  // --- launch state ---
  // The clearing house and vault revert LaunchLocked() on deposit, open and
  // limit-order placement until the deploy's launch review is activated on
  // chain. On this testnet deployment that gate is intentionally closed. The
  // copy stays calm and factual: nothing is broken, and custody exits (close,
  // withdraw, claim, cancel) are unaffected because they are not launch-gated.
  LaunchLocked: {
    title: 'Trading not open on this release',
    message:
      'This testnet deployment is released in a locked state: deposits, new positions and new limit orders are held until its launch review is activated on chain. Closing positions, withdrawing and claiming stay available.',
  },
  // --- clearing house, trading path ---
  Expired: {
    title: 'Request expired',
    message: 'The order sat unsigned past its deadline. Nothing was submitted. Review the price and try again.',
  },
  NotListed: {
    title: 'Market not listed',
    message: 'The clearing house does not list this market, so it cannot be traded.',
  },
  Halted: {
    title: 'Protocol halted',
    message:
      'Price-dependent trading is halted on chain. Price-free withdrawals and deferred-payout claims remain available.',
  },
  OpenNotAllowed: {
    title: 'Close only',
    message: 'This market is in close only mode on chain. Existing positions can be closed, new ones cannot be opened.',
  },
  BelowMinCollateral: {
    title: 'Below minimum collateral',
    message: 'The collateral is under the minimum the clearing house accepts for a position.',
  },
  BelowMinSize: {
    title: 'Below minimum size',
    message: 'The position size is under the minimum the clearing house accepts.',
  },
  LeverageTooLow: {
    title: 'Leverage below 1x',
    message: 'Position size cannot be smaller than the collateral backing it.',
  },
  LeverageTooHigh: {
    title: 'Above maximum leverage',
    message: 'The requested leverage is above this market\u2019s on chain cap.',
  },
  CapacityExceeded: (args) => {
    const which = Number(args[0] ?? 0);
    const scope =
      which === 0 ? 'Protocol wide' : which === 1 ? 'This market\u2019s' : 'This side of the market\u2019s';
    return {
      title: 'Capacity reached',
      message: `${scope} open interest cap, which is set as a fraction of live vault capital, has no room for this size.`,
    };
  },
  SlippageExceeded: {
    title: 'Price moved',
    message: 'Execution would have been worse than the price bound on the order, so the contract refused it. Nothing was traded.',
  },
  InsufficientAvailable: {
    title: `Not enough ${collateral} in the clearing house`,
    message: `The free ${collateral} balance in the clearing house does not cover the collateral plus fee for this order.`,
  },
  StalePrice: {
    title: 'Anchored price is stale',
    message: 'The last signed price for this market is older than the market accepts. The contract refuses to trade on it.',
  },
  BadConfidence: {
    title: 'Price confidence too wide',
    message: 'The signed price carries more uncertainty than this market accepts, so the contract refused to price the trade.',
  },
  ZeroPrice: {
    title: 'No anchored price',
    message: 'The oracle anchor holds no usable price for this market.',
  },
  ZeroUnits: {
    title: 'Size too small to price',
    message: 'The order rounds to zero units at the current price. Increase the size.',
  },
  DustAmount: {
    title: 'Amount too small',
    message: `The amount is below one unit of ${collateral} the contract can account for.`,
  },
  ZeroAmount: {
    title: 'Amount is zero',
    message: 'The contract refuses a zero amount.',
  },
  PositionNotOpen: {
    title: 'Position is not open',
    message: 'This position has already been closed or liquidated on chain.',
  },
  NotPositionOwner: {
    title: 'Not your position',
    message: 'Only the wallet that opened a position can close it.',
  },
  NotLiquidatable: {
    title: 'Not liquidatable',
    message: 'Equity is still above maintenance margin at the anchored mark, so the contract refuses to liquidate.',
  },
  NothingToClaim: {
    title: 'Nothing to claim',
    message: 'The clearing house owes this wallet no deferred payout.',
  },
  NoVaultCash: {
    title: 'Vault has no cash',
    message: 'The vault currently holds no cash to service deferred claims. The claim stays queued and senior.',
  },
  NotAuthorized: {
    title: 'Not authorised',
    message: 'This action is restricted to a protocol role this wallet does not hold.',
  },
  // --- vault ---
  InsufficientFreeLiquidity: {
    title: 'Liquidity is committed',
    message: 'The vault cannot release this amount right now: the capital is backing open positions.',
  },
  VaultInsolvent: {
    title: 'Vault is insolvent',
    message: 'The vault cannot honour withdrawals while its liabilities exceed its assets.',
  },
  NotClearingHouse: {
    title: 'Not authorised',
    message: 'Only the wired clearing house may call this vault function.',
  },
  NotWired: {
    title: 'Vault not wired',
    message: 'The vault has no clearing house wired to it, so it cannot settle.',
  },
  AlreadyWired: {
    title: 'Vault already wired',
    message: 'The vault already has a clearing house wired to it.',
  },
  ERC4626ExceededMaxWithdraw: {
    title: 'Above your withdrawable balance',
    message: 'The amount is more than this wallet can withdraw from the vault right now.',
  },
  ERC4626ExceededMaxRedeem: {
    title: 'Above your redeemable shares',
    message: 'The share amount is more than this wallet holds or the vault can service right now.',
  },
  ERC4626ExceededMaxDeposit: {
    title: 'Above the deposit limit',
    message: 'The vault will not accept a deposit of this size right now.',
  },
  ERC4626ExceededMaxMint: {
    title: 'Above the mint limit',
    message: 'The vault will not mint this many shares right now.',
  },
  // --- token ---
  ERC20InsufficientBalance: {
    title: `Not enough ${collateral}`,
    message: `This wallet does not hold enough ${collateral} for the transfer.`,
  },
  ERC20InsufficientAllowance: {
    title: 'Approval too small',
    message: `The approved ${collateral} allowance does not cover this amount.`,
  },
  SafeERC20FailedOperation: {
    title: 'Token transfer failed',
    message: `The ${collateral} contract rejected the transfer.`,
  },
  // --- ownership and reentrancy ---
  OwnableUnauthorizedAccount: {
    title: 'Not the owner',
    message: 'This action is restricted to the protocol owner.',
  },
  OwnableInvalidOwner: {
    title: 'Invalid owner',
    message: 'The contract refused an invalid owner address.',
  },
  ReentrancyGuardReentrantCall: {
    title: 'Reentrant call',
    message: 'The contract refused a reentrant call.',
  },
  ZeroAddress: { title: 'Invalid address', message: 'The contract refused the zero address.' },
  BadParam: { title: 'Invalid parameter', message: 'The contract refused a parameter as out of range.' },
  BadSymbol: { title: 'Invalid symbol', message: 'The contract refused the market symbol.' },
  AlreadyListed: { title: 'Already listed', message: 'This market is already listed on the clearing house.' },
  UnsupportedDecimals: {
    title: 'Unsupported token decimals',
    message: 'The collateral token\u2019s decimals are outside what the protocol supports.',
  },
};

const DECODE_ABIS = [clearingHouseAbi, vaultAbi, erc20Abi, oracleAnchorAbi] as const;

/** Decode revert data against every deployed ABI. Null when nothing matches. */
export function decodeContractError(data: Hex): { errorName: string; args: readonly unknown[] } | null {
  for (const abi of DECODE_ABIS) {
    try {
      const decoded = decodeErrorResult({ abi, data });
      return { errorName: decoded.errorName, args: (decoded.args ?? []) as readonly unknown[] };
    } catch {
      /* try the next ABI */
    }
  }
  // Solidity Error(string) / Panic(uint256) are not in these ABIs.
  try {
    const decoded = decodeErrorResult({
      abi: [
        { type: 'error', name: 'Error', inputs: [{ type: 'string', name: 'reason' }] },
        { type: 'error', name: 'Panic', inputs: [{ type: 'uint256', name: 'code' }] },
      ] as const,
      data,
    });
    return { errorName: decoded.errorName, args: (decoded.args ?? []) as readonly unknown[] };
  } catch {
    return null;
  }
}

/** Product copy for a decoded ABI error. Unknown names stay honest. */
export function describeContractError(errorName: string, args: readonly unknown[] = []): ProtocolError {
  const entry = CONTRACT_COPY[errorName];
  if (entry) {
    const copy = typeof entry === 'function' ? entry(args) : entry;
    return { code: errorName, source: 'CONTRACT', errorName, args, ...copy };
  }
  if (errorName === 'Error') {
    const reason = typeof args[0] === 'string' ? args[0] : '';
    return {
      code: 'REVERT_STRING',
      source: 'CONTRACT',
      errorName,
      args,
      title: 'Transaction refused',
      message: reason ? `The contract refused this transaction: ${reason}` : 'The contract refused this transaction.',
    };
  }
  return {
    code: 'UNRECOGNISED_REVERT',
    source: 'CONTRACT',
    errorName,
    args,
    title: 'Transaction refused',
    message: `The contract refused this transaction with ${errorName}. This client does not have copy for that refusal yet.`,
  };
}

const REJECTION_CODES = new Set([4001, 'ACTION_REJECTED']);

function findRevertData(err: unknown, depth = 0): Hex | null {
  if (!err || typeof err !== 'object' || depth > 8) return null;
  const record = err as Record<string, unknown>;
  for (const key of ['data', 'raw']) {
    const value = record[key];
    if (typeof value === 'string' && /^0x[0-9a-fA-F]*$/.test(value) && value.length >= 10) return value as Hex;
    if (value && typeof value === 'object') {
      const nested = findRevertData(value, depth + 1);
      if (nested) return nested;
    }
  }
  for (const key of ['cause', 'error', 'walk', 'details']) {
    const value = record[key];
    if (value && typeof value === 'object') {
      const nested = findRevertData(value, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function findCode(err: unknown, depth = 0): unknown {
  if (!err || typeof err !== 'object' || depth > 8) return undefined;
  const record = err as Record<string, unknown>;
  if (record['code'] !== undefined && (typeof record['code'] === 'number' || typeof record['code'] === 'string')) {
    return record['code'];
  }
  for (const key of ['cause', 'error']) {
    const nested = findCode(record[key], depth + 1);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : '';
}

/**
 * Classify anything thrown by a write or a simulation.
 *
 * The wallet declining is NOT a protocol failure and must never be presented
 * as one: nothing was submitted, nothing was refused by the contract, and the
 * order is unchanged.
 */
export function classifyWriteError(err: unknown): ProtocolError {
  if (err && typeof err === 'object' && 'protocolError' in err) {
    const wrapped = (err as { protocolError?: unknown }).protocolError;
    if (
      wrapped &&
      typeof wrapped === 'object' &&
      typeof (wrapped as ProtocolError).code === 'string' &&
      typeof (wrapped as ProtocolError).source === 'string' &&
      typeof (wrapped as ProtocolError).title === 'string' &&
      typeof (wrapped as ProtocolError).message === 'string'
    ) {
      return wrapped as ProtocolError;
    }
  }

  const code = findCode(err);
  const text = messageOf(err);

  if (REJECTION_CODES.has(code as never) || /user rejected|user denied|rejected the request/i.test(text)) {
    return {
      code: 'WALLET_REJECTED',
      source: 'WALLET',
      title: 'Transaction not submitted',
      message: 'The request was declined in the wallet. Nothing was sent to the network and your order is unchanged.',
    };
  }
  if (code === -32002 || /already pending|request of type/i.test(text)) {
    return {
      code: 'WALLET_BUSY',
      source: 'WALLET',
      title: 'Wallet is waiting',
      message: 'A request is already open in the wallet. Approve or dismiss it there, then try again.',
    };
  }

  const data = findRevertData(err);
  if (data && data !== '0x') {
    const decoded = decodeContractError(data);
    if (decoded) return describeContractError(decoded.errorName, decoded.args);
  }

  if (/insufficient funds|gas required exceeds|exceeds the balance/i.test(text)) {
    return {
      code: 'INSUFFICIENT_GAS',
      source: 'WALLET',
      title: `Not enough ${PROTOCOL.gasSymbol} for gas`,
      message: `Submitting costs network gas, paid in ${PROTOCOL.gasSymbol} rather than in ${collateral}.`,
    };
  }
  if (/nonce|replacement transaction underpriced|already known/i.test(text)) {
    return {
      code: 'TX_CONFLICT',
      source: 'WALLET',
      title: 'Conflicting transaction',
      message: 'The wallet has another transaction in flight for this account. Wait for it to settle, then retry.',
    };
  }
  if (/fetch|network|timeout|timed out|ECONN|socket|failed to fetch|HTTP request failed/i.test(text)) {
    return {
      code: 'NETWORK_UNREACHABLE',
      source: 'NETWORK',
      title: `Cannot reach ${PROTOCOL.networkLabel}`,
      message: 'The network could not be reached, so the protocol state could not be confirmed. No conclusion has been drawn about your order.',
    };
  }

  return {
    code: 'UNKNOWN_WRITE_ERROR',
    source: 'CLIENT',
    title: 'Transaction could not be completed',
    message: text
      ? `The transaction did not go through: ${text.split('\n')[0]}`
      : 'The transaction did not go through and the client could not determine why.',
  };
}

/**
 * The launch-locked refusal, raised before the wallet when the registry says
 * launch is disabled, and also what a decoded on-chain LaunchLocked() maps to.
 * Sharing one constructor keeps the pre-flight block and the chain-drift report
 * word-for-word identical, so a race between manifest and chain never changes
 * the sentence the trader reads.
 */
export function launchLockedError(): ProtocolError {
  return describeContractError('LaunchLocked');
}

/**
 * Fail-closed refusal raised before the wallet when live launch state cannot
 * be read from the chain. The write path gates new exposure on live launch
 * truth, so an unreadable chain must refuse launch-gated intents rather than
 * proceed on a guess. The copy is honest about the cause -- the chain could
 * not be read -- and deliberately does NOT describe the release as locked:
 * unknown is not locked. Custody exits are never routed through this refusal.
 */
export function launchStatusUnavailableError(): ProtocolError {
  return {
    code: 'LAUNCH_STATUS_UNAVAILABLE',
    source: 'NETWORK',
    title: 'Launch status cannot be read',
    message: `Whether new positions and deposits are open cannot be read from ${PROTOCOL.networkLabel} right now, so the protocol will not open new exposure until it can. Closing positions, withdrawing and claiming stay available.`,
  };
}

export const WRONG_NETWORK_ERROR: ProtocolError = {
  code: 'WRONG_NETWORK',
  source: 'CLIENT',
  title: `Switch to ${PROTOCOL.networkLabel}`,
  message: `MIDNAT trades on ${PROTOCOL.networkLabel}. Switch the wallet network before submitting.`,
};

export const NO_ACCOUNT_ERROR: ProtocolError = {
  code: 'NO_ACCOUNT',
  source: 'CLIENT',
  title: 'Wallet not connected',
  message: 'Connect a wallet to submit a protocol transaction.',
};
