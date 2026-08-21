/**
 * Structured wallet event log (V2 directive section 60).
 *
 * Ring buffer of connection lifecycle events for debugging: which wallet was
 * selected, when the request started, approval/rejection, network switches,
 * account/chain changes, disconnects. Never logs private keys, signatures, or
 * anything secret; addresses are already public identifiers on the explorer.
 *
 * In dev the events also mirror to console.debug. In production the buffer is
 * queryable from the console via window.__midnatWallet.
 */

export type WalletLogName =
  | 'discovery_announced'
  | 'connect_requested'
  | 'account_chooser'
  | 'connect_approved'
  | 'connect_rejected'
  | 'connect_failed'
  | 'connect_cancelled'
  | 'chain_read'
  | 'switch_requested'
  | 'switch_ok'
  | 'switch_rejected'
  | 'switch_failed'
  | 'accounts_changed'
  | 'chain_changed'
  | 'provider_disconnect'
  | 'disconnect'
  | 'resume_started'
  | 'resume_ok'
  | 'resume_empty'
  | 'reconcile'
  | 'handoff_out'
  | 'handoff_return';

export interface WalletLogEntry {
  t: number;
  name: WalletLogName;
  data?: Record<string, string | number | boolean | null>;
}

const MAX_ENTRIES = 80;
const buffer: WalletLogEntry[] = [];

export function logWalletEvent(name: WalletLogName, data?: WalletLogEntry['data']): void {
  const entry: WalletLogEntry = { t: Date.now(), name, ...(data ? { data } : {}) };
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) buffer.splice(0, buffer.length - MAX_ENTRIES);
  if (import.meta.env.DEV) {
    console.debug(`[wallet] ${name}`, data ?? '');
  }
}

export function walletEventLog(): readonly WalletLogEntry[] {
  return buffer;
}

declare global {
  interface Window {
    __midnatWallet?: { log: () => readonly WalletLogEntry[] };
  }
}

if (typeof window !== 'undefined') {
  window.__midnatWallet = { log: walletEventLog };
}
