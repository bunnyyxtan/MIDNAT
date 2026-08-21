import { setRequestHeaderProvider } from '@midnat/api-client-react';

/**
 * Who the API is talking to, for fair-use accounting only.
 *
 * Two headers travel with every request:
 * - x-midnat-session: a random id this browser keeps, so one visitor's
 *   allowance follows them across reloads instead of being pooled with
 *   everyone behind the same address.
 * - x-midnat-wallet: the connected account, when there is one. It raises the
 *   allowance and keeps two traders on one network apart.
 *
 * Neither is authentication and neither gates trading. The session id is
 * random and carries no personal information; the wallet address is already
 * public on chain and is only ever sent while a wallet is genuinely connected.
 */

const SESSION_KEY = 'midnat.session.v1';

/** Fallback when storage is unavailable (private windows, blocked cookies). */
let memorySessionId: string | null = null;
let walletAddress: string | null = null;

function newSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // The server only trusts 16-64 URL-safe characters, so keep the shape.
  return `s${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`.slice(0, 40);
}

export function intelligenceSessionId(): string {
  if (memorySessionId) return memorySessionId;
  try {
    const stored = window.localStorage.getItem(SESSION_KEY);
    if (stored && /^[A-Za-z0-9_-]{16,64}$/.test(stored)) {
      memorySessionId = stored;
      return stored;
    }
    const created = newSessionId();
    window.localStorage.setItem(SESSION_KEY, created);
    memorySessionId = created;
    return created;
  } catch {
    // A session that lives only in memory still separates this tab from the
    // rest of the network, which is what fairness needs.
    memorySessionId ??= newSessionId();
    return memorySessionId;
  }
}

/** Publish the live connected account, or null the moment it disconnects. */
export function setIntelligenceWallet(address: string | null): void {
  walletAddress = address;
}

let installed = false;

export function installIntelligenceIdentity(): void {
  if (installed) return;
  installed = true;
  setRequestHeaderProvider(() => ({
    'x-midnat-session': intelligenceSessionId(),
    'x-midnat-wallet': walletAddress,
  }));
}
