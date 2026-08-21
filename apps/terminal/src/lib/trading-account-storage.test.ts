import { describe, expect, it } from 'vitest';
import type { StorageLike } from './browser-storage';
import {
  readUnresolvedTradingAccountTransfer,
  UNRESOLVED_TRADING_ACCOUNT_KEY,
  writeUnresolvedTradingAccountTransfer,
  type UnresolvedTradingAccountTransfer,
} from './trading-account-storage';

function memoryStorage(): StorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const TRANSFER: UnresolvedTradingAccountTransfer = {
  hash: `0x${'a'.repeat(64)}`,
  kind: 'DEPOSIT',
  tab: 'DEPOSIT',
  amountE6: '1010000',
};

describe('unresolved Trading Account transfer storage', () => {
  it('keeps independent locks for each wallet and clears only the resolved one', () => {
    const storage = memoryStorage();
    writeUnresolvedTradingAccountTransfer(A, TRANSFER, storage);
    writeUnresolvedTradingAccountTransfer(
      B,
      { ...TRANSFER, kind: 'WITHDRAW', tab: 'WITHDRAW' },
      storage,
    );

    expect(readUnresolvedTradingAccountTransfer(A, storage)).toEqual(TRANSFER);
    expect(readUnresolvedTradingAccountTransfer(B, storage)?.kind).toBe(
      'WITHDRAW',
    );

    writeUnresolvedTradingAccountTransfer(A, null, storage);
    expect(readUnresolvedTradingAccountTransfer(A, storage)).toBeNull();
    expect(readUnresolvedTradingAccountTransfer(B, storage)?.kind).toBe(
      'WITHDRAW',
    );
  });

  it('removes the shared key after the final transfer resolves', () => {
    const storage = memoryStorage();
    writeUnresolvedTradingAccountTransfer(A, TRANSFER, storage);
    writeUnresolvedTradingAccountTransfer(A, null, storage);
    expect(storage.values.has(UNRESOLVED_TRADING_ACCOUNT_KEY)).toBe(false);
  });

  it('ignores malformed or unrelated records instead of unlocking another wallet', () => {
    const storage = memoryStorage();
    storage.setItem(
      UNRESOLVED_TRADING_ACCOUNT_KEY,
      JSON.stringify({
        [A]: { ...TRANSFER, hash: 'not-a-hash' },
        unrelated: TRANSFER,
      }),
    );
    expect(readUnresolvedTradingAccountTransfer(A, storage)).toBeNull();
  });
});