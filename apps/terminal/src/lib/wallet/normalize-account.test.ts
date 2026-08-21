import { describe, expect, it } from 'vitest';

import {
  normalizeWalletAccount,
  normalizeWalletAccounts,
} from './normalize-account';

describe('normalizeWalletAccount', () => {
  it('canonicalizes valid address bytes even when provider casing is inconsistent', () => {
    expect(
      normalizeWalletAccount(
        '0x4B7399DCB00Df2D382c7145db983b5A12aCC2d9D',
      ),
    ).toBe('0x4b7399dcb00df2d382c7145db983b5a12acc2d9d');
  });

  it('does not repair malformed account bytes', () => {
    expect(normalizeWalletAccount('0x1234')).toBeNull();
    expect(normalizeWalletAccount('not-an-address')).toBeNull();
    expect(normalizeWalletAccount(null)).toBeNull();
  });

  it('drops malformed entries from an accountsChanged payload', () => {
    expect(
      normalizeWalletAccounts([
        '0x4B7399DCB00Df2D382c7145db983b5A12aCC2d9D',
        '0x1234',
      ]),
    ).toEqual(['0x4b7399dcb00df2d382c7145db983b5a12acc2d9d']);
  });
});