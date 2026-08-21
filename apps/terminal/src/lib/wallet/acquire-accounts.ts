/**
 * Account acquisition for a connect attempt.
 *
 * WHY THIS EXISTS. `eth_requestAccounts` only opens a prompt the FIRST time a
 * wallet grants a site access. Once that permission exists the call resolves
 * instantly with the account granted before, no prompt, no chooser. A user who
 * wants a different account -- the entire point of "Switch wallet" -- clicks
 * the row, sees a success flash, and lands back on the account they were
 * trying to leave. Nothing in the app is broken and no state is stuck: the
 * wallet was simply never asked.
 *
 * `wallet_requestPermissions({ eth_accounts: {} })` is the request that
 * reopens the wallet's own account chooser. It is sent ONLY when a permission
 * already exists, probed with `eth_accounts`, which is silent and never
 * prompts. A first-time connect therefore keeps its single familiar prompt.
 *
 * Wallets that do not implement the method fall through to plain
 * `eth_requestAccounts`, which is exactly the previous behaviour, so no wallet
 * can regress: the worst case is the old silent resolve, and the caller is
 * told (`chooserUnsupported`) so the UI can be honest about it.
 *
 * Two error codes must survive this helper untouched because they are real
 * user-visible outcomes rather than a missing method: 4001 (declined in the
 * wallet) and -32002 (a request is already open in the wallet).
 */

import type { Eip1193Provider } from './providers';

export interface AcquireResult {
  accounts: string[];
  /** The wallet's account chooser was requested for this attempt. */
  chooserRequested: boolean;
  /** The wallet does not implement wallet_requestPermissions. */
  chooserUnsupported: boolean;
}

function errorCode(err: unknown): number | null {
  if (typeof err === 'object' && err !== null) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'number') return code;
  }
  return null;
}

/**
 * Silent probe: does this wallet already expose an account to this origin?
 * `eth_accounts` never opens a prompt, so this costs the user nothing.
 */
export async function hasLivePermission(provider: Eip1193Provider): Promise<boolean> {
  try {
    const existing = await provider.request({ method: 'eth_accounts' });
    return Array.isArray(existing) && existing.length > 0;
  } catch {
    return false;
  }
}

export async function acquireAccounts(provider: Eip1193Provider): Promise<AcquireResult> {
  const permitted = await hasLivePermission(provider);
  let chooserRequested = false;
  let chooserUnsupported = false;

  if (permitted) {
    chooserRequested = true;
    try {
      await provider.request({
        method: 'wallet_requestPermissions',
        params: [{ eth_accounts: {} }],
      });
    } catch (err) {
      const code = errorCode(err);
      if (code === 4001 || code === -32002) throw err;
      // Anything else means this wallet has no such method. Carry on: the
      // request below still returns the granted account.
      chooserUnsupported = true;
    }
  }

  const accounts = await provider.request({ method: 'eth_requestAccounts' });
  return {
    accounts: Array.isArray(accounts) ? (accounts as string[]) : [],
    chooserRequested,
    chooserUnsupported,
  };
}
