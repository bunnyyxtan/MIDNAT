import {
  browserLocalStorage,
  safeGet,
  safeRemove,
  safeSet,
  type StorageLike,
} from './browser-storage';

export type TradingAccountTransferKind = 'APPROVE' | 'DEPOSIT' | 'WITHDRAW';

export interface UnresolvedTradingAccountTransfer {
  readonly hash: `0x${string}`;
  readonly kind: TradingAccountTransferKind;
  readonly tab: 'DEPOSIT' | 'WITHDRAW';
  readonly amountE6: string;
}

export const UNRESOLVED_TRADING_ACCOUNT_KEY =
  'midnat.trading-account.unresolved.v1';

type TransferMap = Record<string, UnresolvedTradingAccountTransfer>;

function parseMap(raw: string | null): TransferMap {
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const valid: TransferMap = {};
    for (const [address, candidate] of Object.entries(parsed)) {
      if (
        !/^0x[0-9a-f]{40}$/i.test(address) ||
        !candidate ||
        typeof candidate !== 'object'
      ) {
        continue;
      }
      const value = candidate as Partial<UnresolvedTradingAccountTransfer>;
      if (
        typeof value.hash !== 'string' ||
        !/^0x[0-9a-f]{64}$/i.test(value.hash) ||
        !['APPROVE', 'DEPOSIT', 'WITHDRAW'].includes(value.kind ?? '') ||
        !['DEPOSIT', 'WITHDRAW'].includes(value.tab ?? '') ||
        typeof value.amountE6 !== 'string' ||
        !/^\d+$/.test(value.amountE6)
      ) {
        continue;
      }
      valid[address.toLowerCase()] =
        value as UnresolvedTradingAccountTransfer;
    }
    return valid;
  } catch {
    return {};
  }
}

export function readUnresolvedTradingAccountTransfer(
  address: string | null,
  storage: StorageLike | null = browserLocalStorage(),
): UnresolvedTradingAccountTransfer | null {
  if (!address) return null;
  const records = parseMap(safeGet(storage, UNRESOLVED_TRADING_ACCOUNT_KEY));
  return records[address.toLowerCase()] ?? null;
}

export function writeUnresolvedTradingAccountTransfer(
  address: string,
  transfer: UnresolvedTradingAccountTransfer | null,
  storage: StorageLike | null = browserLocalStorage(),
): void {
  const records = parseMap(safeGet(storage, UNRESOLVED_TRADING_ACCOUNT_KEY));
  const key = address.toLowerCase();
  if (transfer) records[key] = transfer;
  else delete records[key];

  if (Object.keys(records).length === 0) {
    safeRemove(storage, UNRESOLVED_TRADING_ACCOUNT_KEY);
    return;
  }
  safeSet(storage, UNRESOLVED_TRADING_ACCOUNT_KEY, JSON.stringify(records));
}