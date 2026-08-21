/**
 * Wallet provider discovery (V2 directive sections 6-13, 45-46).
 *
 * Discovery is EIP-6963-first: wallets announce themselves with verified
 * identity (rdns + name + icon), which kills the "every wallet pretends to be
 * MetaMask" ambiguity of window.ethereum sniffing. Legacy window.okxwallet /
 * window.ethereum flags remain as a fallback for older extension builds.
 *
 * Legacy flag exclusions matter: Rabby ships isMetaMask=true for dapp compat
 * (plus isRabby), and some Coinbase builds do the same (plus
 * isCoinbaseWallet). MetaMask legacy detection must therefore reject any
 * provider carrying a more specific brand flag, or a lone Rabby/Coinbase
 * install double-lists as MetaMask.
 *
 * Detection is truthful: a wallet is "installed" only when a live provider
 * object is actually reachable in this browser. No hardcoded fake statuses.
 */

import { logWalletEvent } from './events';

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, handler: (...args: never[]) => void): void;
  removeListener?(event: string, handler: (...args: never[]) => void): void;
  isMetaMask?: boolean;
  isOkxWallet?: boolean;
  isOKExWallet?: boolean;
  isRabby?: boolean;
  isCoinbaseWallet?: boolean;
  providers?: Eip1193Provider[];
}

export interface Eip6963ProviderInfo {
  uuid: string;
  name: string;
  /** Data URI icon supplied by the wallet itself (official branding). */
  icon: string;
  /** Reverse-DNS identifier, e.g. com.okex.wallet, io.metamask. */
  rdns: string;
}

export interface Eip6963ProviderDetail {
  info: Eip6963ProviderInfo;
  provider: Eip1193Provider;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
    okxwallet?: Eip1193Provider;
    coinbaseWalletExtension?: Eip1193Provider;
  }
  interface WindowEventMap {
    'eip6963:announceProvider': CustomEvent<Eip6963ProviderDetail>;
  }
}

/** Stable wallet ids used across storage, machine, and UI. */
export type WalletProviderId = 'okx' | 'metamask' | 'rabby' | 'coinbase' | 'injected';

export const WALLET_PROVIDER_IDS: readonly WalletProviderId[] = [
  'okx',
  'metamask',
  'rabby',
  'coinbase',
  'injected',
];

export function isWalletProviderId(value: unknown): value is WalletProviderId {
  return (WALLET_PROVIDER_IDS as readonly unknown[]).includes(value);
}

/** Which section of the connect surface a wallet lives in. */
export type WalletTier = 'recommended' | 'more';

export interface DetectedWallet {
  id: WalletProviderId;
  /** Display name. For third-party injected wallets: the name they announce. */
  name: string;
  installed: boolean;
  /** EIP-6963 data-URI icon when the wallet announced one; null otherwise. */
  icon: string | null;
  rdns: string | null;
  tier: WalletTier;
}

const OKX_RDNS = 'com.okex.wallet';
const METAMASK_RDNS_PREFIX = 'io.metamask';
const RABBY_RDNS = 'io.rabby';
const COINBASE_RDNS = 'com.coinbase.wallet';

function isBrandedRdns(rdns: string): boolean {
  return (
    rdns === OKX_RDNS ||
    rdns === RABBY_RDNS ||
    rdns === COINBASE_RDNS ||
    rdns.startsWith(METAMASK_RDNS_PREFIX)
  );
}

/* ------------------------------------------------------------------ */
/* EIP-6963 announcement store                                         */
/* ------------------------------------------------------------------ */

const announced = new Map<string, Eip6963ProviderDetail>();
const subscribers = new Set<() => void>();
let snapshotVersion = 0;
let discoveryStarted = false;

function notify(): void {
  snapshotVersion += 1;
  for (const fn of subscribers) fn();
}

/** Idempotent. Registers the announce listener and asks wallets to announce. */
export function initWalletDiscovery(): void {
  if (discoveryStarted || typeof window === 'undefined') return;
  discoveryStarted = true;
  window.addEventListener('eip6963:announceProvider', (event) => {
    const detail = event.detail;
    if (!detail?.info?.rdns || typeof detail.provider?.request !== 'function') return;
    const known = announced.get(detail.info.rdns);
    announced.set(detail.info.rdns, detail);
    if (!known) {
      logWalletEvent('discovery_announced', {
        rdns: detail.info.rdns,
        name: detail.info.name,
      });
    }
    notify();
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

/** Subscribe to discovery changes (for useSyncExternalStore). */
export function subscribeWalletDiscovery(fn: () => void): () => void {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

/** Monotonic version for useSyncExternalStore snapshots. */
export function walletDiscoverySnapshot(): number {
  return snapshotVersion;
}

/* ------------------------------------------------------------------ */
/* Legacy (pre-6963) detection, preserved from the prior session layer */
/* ------------------------------------------------------------------ */

function legacyCandidates(): Eip1193Provider[] {
  if (typeof window === 'undefined') return [];
  const eth = window.ethereum;
  const list = eth?.providers && Array.isArray(eth.providers) ? eth.providers : eth ? [eth] : [];
  return list.filter((p): p is Eip1193Provider => typeof p?.request === 'function');
}

function legacyOkx(): Eip1193Provider | null {
  if (typeof window !== 'undefined' && typeof window.okxwallet?.request === 'function') {
    return window.okxwallet;
  }
  return legacyCandidates().find((p) => p.isOkxWallet || p.isOKExWallet) ?? null;
}

function legacyMetaMask(): Eip1193Provider | null {
  return (
    legacyCandidates().find(
      (p) =>
        p.isMetaMask && !p.isOkxWallet && !p.isOKExWallet && !p.isRabby && !p.isCoinbaseWallet,
    ) ?? null
  );
}

function legacyRabby(): Eip1193Provider | null {
  return legacyCandidates().find((p) => p.isRabby) ?? null;
}

function legacyCoinbase(): Eip1193Provider | null {
  if (
    typeof window !== 'undefined' &&
    typeof window.coinbaseWalletExtension?.request === 'function'
  ) {
    return window.coinbaseWalletExtension;
  }
  return legacyCandidates().find((p) => p.isCoinbaseWallet) ?? null;
}

function isBrandedLegacy(p: Eip1193Provider): boolean {
  return Boolean(p.isMetaMask || p.isOkxWallet || p.isOKExWallet || p.isRabby || p.isCoinbaseWallet);
}

function legacyGenericInjected(): Eip1193Provider | null {
  const eth = typeof window !== 'undefined' ? window.ethereum : undefined;
  if (!eth || typeof eth.request !== 'function') return null;
  // A flagless aggregate root whose children are all branded wallets is not
  // a distinct wallet -- suppress it so no phantom "Browser wallet" row
  // appears in legacy multi-provider browsers.
  if (eth.providers?.length && eth.providers.every((p) => isBrandedLegacy(p))) return null;
  return eth;
}

/* ------------------------------------------------------------------ */
/* Resolution                                                          */
/* ------------------------------------------------------------------ */

function announcedFor(id: WalletProviderId): Eip6963ProviderDetail | null {
  if (id === 'okx') return announced.get(OKX_RDNS) ?? null;
  if (id === 'rabby') return announced.get(RABBY_RDNS) ?? null;
  if (id === 'coinbase') return announced.get(COINBASE_RDNS) ?? null;
  if (id === 'metamask') {
    for (const [rdns, detail] of announced) {
      if (rdns.startsWith(METAMASK_RDNS_PREFIX)) return detail;
    }
    return null;
  }
  // Generic injected: first announced wallet that is not one of the branded slots.
  for (const [rdns, detail] of announced) {
    if (!isBrandedRdns(rdns)) return detail;
  }
  return null;
}

/**
 * Resolve the live provider for a wallet id at call time.
 * EIP-6963 announcement wins; legacy detection is the fallback.
 */
export function providerFor(id: WalletProviderId): Eip1193Provider | null {
  const viaAnnounce = announcedFor(id);
  if (viaAnnounce) return viaAnnounce.provider;
  if (id === 'okx') return legacyOkx();
  if (id === 'metamask') return legacyMetaMask();
  if (id === 'rabby') return legacyRabby();
  if (id === 'coinbase') return legacyCoinbase();
  const generic = legacyGenericInjected();
  // Do not let the generic slot silently duplicate a branded wallet.
  if (generic && isBrandedLegacy(generic)) {
    return null;
  }
  return generic;
}

/**
 * Snapshot of wallets for the selection list. Branded wallets are always
 * listed (installed or not); the generic slot appears only when a real
 * third-party provider exists in this browser.
 *
 * Tiers (connect surface sections): Recommended = OKX, MetaMask, Rabby.
 * More options = Coinbase Wallet + any generic injected provider.
 */
export function detectWallets(): DetectedWallet[] {
  const okxAnnounced = announcedFor('okx');
  const mmAnnounced = announcedFor('metamask');
  const rabbyAnnounced = announcedFor('rabby');
  const cbAnnounced = announcedFor('coinbase');
  const otherAnnounced = announcedFor('injected');

  const wallets: DetectedWallet[] = [
    {
      id: 'okx',
      name: 'OKX Wallet',
      installed: Boolean(okxAnnounced ?? legacyOkx()),
      icon: okxAnnounced?.info.icon ?? null,
      rdns: okxAnnounced?.info.rdns ?? null,
      tier: 'recommended',
    },
    {
      id: 'metamask',
      name: 'MetaMask',
      installed: Boolean(mmAnnounced ?? legacyMetaMask()),
      icon: mmAnnounced?.info.icon ?? null,
      rdns: mmAnnounced?.info.rdns ?? null,
      tier: 'recommended',
    },
    {
      id: 'rabby',
      name: 'Rabby Wallet',
      installed: Boolean(rabbyAnnounced ?? legacyRabby()),
      icon: rabbyAnnounced?.info.icon ?? null,
      rdns: rabbyAnnounced?.info.rdns ?? null,
      tier: 'recommended',
    },
    {
      id: 'coinbase',
      name: 'Coinbase Wallet',
      installed: Boolean(cbAnnounced ?? legacyCoinbase()),
      icon: cbAnnounced?.info.icon ?? null,
      rdns: cbAnnounced?.info.rdns ?? null,
      tier: 'more',
    },
  ];

  if (otherAnnounced) {
    wallets.push({
      id: 'injected',
      name: otherAnnounced.info.name,
      installed: true,
      icon: otherAnnounced.info.icon,
      rdns: otherAnnounced.info.rdns,
      tier: 'more',
    });
  } else {
    const generic = legacyGenericInjected();
    if (generic && !isBrandedLegacy(generic)) {
      wallets.push({
        id: 'injected',
        name: 'Browser wallet',
        installed: true,
        icon: null,
        rdns: null,
        tier: 'more',
      });
    }
  }

  return wallets;
}

/** Back-compat helper kept from the previous session layer. */
export function walletAvailability(): Record<WalletProviderId, boolean> {
  const list = detectWallets();
  return {
    okx: list.some((w) => w.id === 'okx' && w.installed),
    metamask: list.some((w) => w.id === 'metamask' && w.installed),
    rabby: list.some((w) => w.id === 'rabby' && w.installed),
    coinbase: list.some((w) => w.id === 'coinbase' && w.installed),
    injected: list.some((w) => w.id === 'injected' && w.installed),
  };
}

export function walletDisplayName(id: WalletProviderId): string {
  if (id === 'okx') return 'OKX Wallet';
  if (id === 'metamask') return 'MetaMask';
  if (id === 'rabby') return 'Rabby Wallet';
  if (id === 'coinbase') return 'Coinbase Wallet';
  const announcedOther = announcedFor('injected');
  return announcedOther?.info.name ?? 'Browser wallet';
}

/** Official install pages (V2 directive section 13, 78). */
export const WALLET_INSTALL_URLS: Record<Exclude<WalletProviderId, 'injected'>, string> = {
  okx: 'https://www.okx.com/web3',
  metamask: 'https://metamask.io/download/',
  rabby: 'https://rabby.io/',
  coinbase: 'https://www.coinbase.com/wallet/downloads',
};
