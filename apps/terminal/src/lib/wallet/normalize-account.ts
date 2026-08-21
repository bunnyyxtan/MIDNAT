/**
 * Canonical account boundary for EIP-1193 providers.
 *
 * Wallets normally return a lower-case or correctly checksummed address. A
 * provider can still return valid address bytes with inconsistent mixed-case
 * presentation. Viem correctly rejects that presentation, but letting it into
 * session state would make every account-scoped read fail together.
 *
 * Validate the bytes here, then use one lower-case representation everywhere.
 * This does not repair malformed bytes and it never invents an account.
 */
export function normalizeWalletAccount(value: unknown): string | null {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    return null;
  }
  return value.toLowerCase();
}

export function normalizeWalletAccounts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(normalizeWalletAccount)
    .filter((account): account is string => account !== null);
}