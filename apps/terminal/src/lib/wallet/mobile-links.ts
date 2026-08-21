/**
 * Mobile wallet handoff (V2 directive sections 73-100).
 *
 * Same-device mobile flow: the user taps "Open in OKX Wallet" / "Open in
 * MetaMask" in a plain mobile browser, the OS hands the current MIDNAT URL to
 * the wallet app via the wallet's OFFICIAL universal link, and the wallet
 * opens MIDNAT inside its in-app browser where an injected provider exists.
 * The handed-off URL carries ?connect=<wallet> so the connect surface reopens
 * with that wallet preselected. We never auto-fire eth_requestAccounts on
 * arrival; connecting stays behind an explicit tap (section 47).
 *
 * Universal links are the official app-not-installed fallback too: OKX,
 * MetaMask, and Coinbase Wallet all route to their install/download pages
 * when the app is absent (section 78), so no unofficial store links live in
 * this codebase.
 *
 * Return-link security (section 93): handoff URLs are always built from
 * window.location.origin of the running app. No wallet-supplied or
 * query-supplied return origin is ever honored.
 *
 * WalletConnect is deliberately deferred this release; see DESIGN.md
 * ("Wallet connection") for the reasoning and what replaces it.
 */

import { logWalletEvent } from './events';
import type { ConnectIntent } from './wallet-machine';
import { isWalletProviderId, type WalletProviderId } from './providers';

/** Wallets with an official mobile universal-link handoff. */
export type HandoffWalletId = 'okx' | 'metamask' | 'coinbase';

export interface WalletEnvironment {
  /** Phone/tablet user agent. */
  isMobileUa: boolean;
  /** Which wallet's in-app browser we are running inside, if any. */
  walletApp: 'okx' | 'metamask' | null;
  /** Any EIP-1193 provider reachable in this context. */
  hasInjected: boolean;
}

export function detectEnvironment(): WalletEnvironment {
  if (typeof window === 'undefined') {
    return { isMobileUa: false, walletApp: null, hasInjected: false };
  }
  const ua = window.navigator.userAgent;
  const isMobileUa = /iphone|ipad|ipod|android/i.test(ua);
  const walletApp = /okapp|okex/i.test(ua)
    ? ('okx' as const)
    : /metamaskmobile/i.test(ua)
      ? ('metamask' as const)
      : null;
  const hasInjected =
    typeof window.ethereum !== 'undefined' || typeof window.okxwallet !== 'undefined';
  return { isMobileUa, walletApp, hasInjected };
}

const CONNECT_PARAM = 'connect';
const HANDOFF_KEY = 'midnat.wallet.handoff.v1';
/** Handoff attempts older than this are treated as expired (section 86). */
export const HANDOFF_TTL_MS = 10 * 60 * 1000;

/** The MIDNAT URL a wallet app should open: current page + ?connect=<wallet>. */
function handoffTargetUrl(walletId: WalletProviderId): string {
  const url = new URL(window.location.href);
  url.searchParams.set(CONNECT_PARAM, walletId);
  return url.toString();
}

/**
 * Official universal links that open MIDNAT inside the wallet's in-app
 * browser, or land on the wallet's official install page when absent.
 */
export function walletHandoffLink(walletId: HandoffWalletId): string {
  const target = handoffTargetUrl(walletId);
  if (walletId === 'okx') {
    const deepLink = `okx://wallet/dapp/url?dappUrl=${encodeURIComponent(target)}`;
    return `https://www.okx.com/download?deeplink=${encodeURIComponent(deepLink)}`;
  }
  if (walletId === 'coinbase') {
    // Official Coinbase Wallet dapp universal link (docs.cloud.coinbase.com);
    // routes to the install page when the app is absent.
    return `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(target)}`;
  }
  const u = new URL(target);
  return `https://metamask.app.link/dapp/${u.host}${u.pathname}${u.search}`;
}

export interface HandoffState {
  walletId: WalletProviderId;
  ts: number;
  path: string;
  intentKind: ConnectIntent['kind'];
  symbol: string | null;
}

/** Persist ephemeral handoff context before leaving for the wallet app. No secrets. */
export function markHandoff(walletId: HandoffWalletId, intent: ConnectIntent | null): void {
  try {
    const state: HandoffState = {
      walletId,
      ts: Date.now(),
      path: window.location.pathname,
      intentKind: intent?.kind ?? 'GENERAL',
      symbol: intent?.kind === 'OPEN_ORDER' ? intent.symbol : null,
    };
    window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable (private mode etc.) -- handoff still works, just
    // without expiry bookkeeping.
  }
  logWalletEvent('handoff_out', { wallet: walletId });
}

export function readHandoff(): HandoffState | null {
  try {
    const raw = window.sessionStorage.getItem(HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HandoffState>;
    if (isWalletProviderId(parsed.walletId) && typeof parsed.ts === 'number') {
      return {
        walletId: parsed.walletId,
        ts: parsed.ts,
        path: typeof parsed.path === 'string' ? parsed.path : '/',
        intentKind: (parsed.intentKind ?? 'GENERAL') as ConnectIntent['kind'],
        symbol: typeof parsed.symbol === 'string' ? parsed.symbol : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearHandoff(): void {
  try {
    window.sessionStorage.removeItem(HANDOFF_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Read and strip the ?connect=<wallet> parameter. Stripping uses
 * history.replaceState so a refresh inside the wallet browser does not
 * re-trigger the connect surface.
 */
export function consumeConnectParam(): WalletProviderId | null {
  try {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get(CONNECT_PARAM);
    if (!isWalletProviderId(raw)) return null;
    url.searchParams.delete(CONNECT_PARAM);
    window.history.replaceState(window.history.state, '', url.toString());
    return raw;
  } catch {
    return null;
  }
}
