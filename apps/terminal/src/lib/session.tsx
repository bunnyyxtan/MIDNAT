/**
 * MIDNAT wallet session (V2). Real EIP-1193 connections only -- there is no
 * demo wallet, no synthetic address, and no code path that fabricates a
 * connected state. The address in context always came from a live
 * eth_requestAccounts / eth_accounts response in this browser session.
 *
 * Architecture (V2 directive sections 14-18, 25-32, 43-44, 79-82):
 * - lib/wallet/wallet-machine.ts owns lifecycle truth (pure, tested).
 * - This provider performs the EIP-1193 I/O and translates outcomes into
 *   machine events, guarded by attempt ids so stale responses can't commit.
 * - Persistence (midnat.wallet.v3) stores the WALLET ID ONLY, never an
 *   address. Every session re-derives the account from the live wallet, so a
 *   stored value can never impersonate a connection. Older keys that did
 *   store addresses (midnat.wallet, midnat.wallet.v2) are purged on boot.
 * - Disconnect best-effort revokes the eth_accounts permission so the next
 *   connect genuinely re-prompts inside the wallet.
 * - Connecting to a wallet that has ALREADY granted access reopens that
 *   wallet's account chooser instead of silently resolving the old account,
 *   which is what makes "Switch wallet" able to change anything at all
 *   (lib/wallet/acquire-accounts.ts).
 * - visibilitychange/focus/pageshow reconcile local state against the real
 *   connector state after backgrounding (mobile handoff safety).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { setIntelligenceWallet } from './intelligence-identity';
import { NETWORK, isExpectedChain, normalizeChainId } from './wallet/chain';
import { acquireAccounts } from './wallet/acquire-accounts';
import { logWalletEvent } from './wallet/events';
import {
  normalizeWalletAccount,
  normalizeWalletAccounts,
} from './wallet/normalize-account';
import {
  detectWallets,
  initWalletDiscovery,
  providerFor,
  subscribeWalletDiscovery,
  walletDiscoverySnapshot,
  walletDisplayName,
  type DetectedWallet,
  type Eip1193Provider,
  type WalletProviderId,
} from './wallet/providers';
import {
  initialWalletState,
  isAttemptActive,
  isConnected,
  walletReducer,
  type ConnectIntent,
  type WalletFailure,
  type WalletPhase,
} from './wallet/wallet-machine';
import { HANDOFF_TTL_MS, clearHandoff, consumeConnectParam, readHandoff } from './wallet/mobile-links';

export type { WalletProviderId, DetectedWallet } from './wallet/providers';
export { walletAvailability } from './wallet/providers';
export { X_LAYER_CHAIN_ID_HEX } from './wallet/chain';
export type { ConnectIntent, WalletFailure, WalletPhase } from './wallet/wallet-machine';

/* ------------------------------------------------------------------ */
/* Errors (public contract preserved from the previous session layer)  */
/* ------------------------------------------------------------------ */

export type WalletErrorCode = 'NOT_INSTALLED' | 'REJECTED' | 'FAILED';

export class WalletError extends Error {
  readonly code: WalletErrorCode;
  constructor(code: WalletErrorCode, message: string) {
    super(message);
    this.name = 'WalletError';
    this.code = code;
  }
}

interface RpcErrorShape {
  code: number | null;
  message: string;
}

function asRpcError(err: unknown): RpcErrorShape {
  if (typeof err === 'object' && err !== null) {
    const e = err as { code?: unknown; message?: unknown };
    return {
      code: typeof e.code === 'number' ? e.code : null,
      message: typeof e.message === 'string' ? e.message : '',
    };
  }
  return { code: null, message: '' };
}

/* ------------------------------------------------------------------ */
/* Persistence: wallet id only, never an address                       */
/* ------------------------------------------------------------------ */

const STORAGE_KEY = 'midnat.wallet.v3';
const LEGACY_KEYS = ['midnat.wallet', 'midnat.wallet.v2'];

function purgeLegacyStorage(): void {
  try {
    for (const key of LEGACY_KEYS) window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readStoredWalletId(): WalletProviderId | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { w?: unknown };
    if (
      parsed.w === 'okx' ||
      parsed.w === 'metamask' ||
      parsed.w === 'rabby' ||
      parsed.w === 'coinbase' ||
      parsed.w === 'injected'
    ) {
      return parsed.w;
    }
    window.localStorage.removeItem(STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

function persistWalletId(id: WalletProviderId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ w: id }));
  } catch {
    /* ignore */
  }
}

function clearStoredWallet(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Context                                                             */
/* ------------------------------------------------------------------ */

interface SessionContextValue {
  /* Legacy contract -- every existing consumer compiles against these. */
  address: string | null;
  providerId: WalletProviderId | null;
  chainId: string | null;
  chainOk: boolean;
  connect: (id: WalletProviderId) => Promise<string>;
  disconnect: () => void;
  /**
   * The live EIP-1193 provider behind the current session, or null when no
   * wallet is connected. This is what signs: chain writes go through it, so
   * it must be the same object that emitted the accounts/chain events above,
   * never a freshly detected one that may point at a different account.
   */
  getProvider: () => Eip1193Provider | null;

  /* V2 surface state */
  phase: WalletPhase;
  failure: WalletFailure | null;
  attemptWalletId: WalletProviderId | null;
  wallets: DetectedWallet[];
  resuming: boolean;
  wrongNetwork: boolean;
  switchNetwork: () => Promise<void>;
  deferSwitch: () => void;
  cancelAttempt: () => void;
  clearFailure: () => void;

  /* Connect surface control (single global surface, contextual intents) */
  connectOpen: boolean;
  connectIntent: ConnectIntent | null;
  preselectedWallet: WalletProviderId | null;
  handoffExpired: boolean;
  requestConnect: (intent?: ConnectIntent, preselect?: WalletProviderId) => void;
  closeConnect: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(walletReducer, initialWalletState);
  const stateRef = useRef(state);
  stateRef.current = state;

  const attemptSeqRef = useRef(0);
  const activeProviderRef = useRef<Eip1193Provider | null>(null);
  const detachRef = useRef<(() => void) | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const [connectIntent, setConnectIntent] = useState<ConnectIntent | null>(null);
  const [preselectedWallet, setPreselectedWallet] = useState<WalletProviderId | null>(null);
  const [handoffExpired, setHandoffExpired] = useState(false);

  const discoveryVersion = useSyncExternalStore(
    subscribeWalletDiscovery,
    walletDiscoverySnapshot,
    () => 0,
  );
  const wallets = useMemo(() => {
    void discoveryVersion;
    return detectWallets();
  }, [discoveryVersion]);

  /**
   * Stable accessor for the signing provider. Reads the ref rather than
   * state so a chain write always reaches the provider that is currently
   * attached, even mid render.
   */
  const getProvider = useCallback(() => activeProviderRef.current, []);

  const detachListeners = useCallback(() => {
    detachRef.current?.();
    detachRef.current = null;
    activeProviderRef.current = null;
  }, []);

  const attachListeners = useCallback(
    (provider: Eip1193Provider) => {
      detachListeners();
      activeProviderRef.current = provider;
      if (typeof provider.on !== 'function') return;

      const onAccountsChanged = (accounts: string[]) => {
        const normalized = normalizeWalletAccounts(accounts);
        logWalletEvent('accounts_changed', { count: normalized.length });
        dispatch({ type: 'ACCOUNTS_CHANGED', accounts: normalized });
        if (normalized.length === 0) {
          clearStoredWallet();
          detachListeners();
        }
      };
      const onChainChanged = (chainId: string) => {
        logWalletEvent('chain_changed', { chainId: normalizeChainId(chainId) });
        dispatch({ type: 'CHAIN_CHANGED', chainId });
      };
      const onDisconnect = () => {
        logWalletEvent('provider_disconnect');
        dispatch({ type: 'PROVIDER_DISCONNECTED' });
        clearStoredWallet();
        detachListeners();
      };

      provider.on('accountsChanged', onAccountsChanged as never);
      provider.on('chainChanged', onChainChanged as never);
      provider.on('disconnect', onDisconnect as never);
      detachRef.current = () => {
        provider.removeListener?.('accountsChanged', onAccountsChanged as never);
        provider.removeListener?.('chainChanged', onChainChanged as never);
        provider.removeListener?.('disconnect', onDisconnect as never);
      };
    },
    [detachListeners],
  );

  /* -------------------------------------------------------------- */
  /* Connect                                                          */
  /* -------------------------------------------------------------- */

  const connect = useCallback(
    async (id: WalletProviderId): Promise<string> => {
      const current = stateRef.current;
      // Double-activation guard (section 44): one in-flight request at a time.
      if (
        current.phase === 'REQUESTING' ||
        current.phase === 'NETWORK_CHECK' ||
        current.phase === 'SWITCHING'
      ) {
        throw new WalletError('FAILED', 'A connection attempt is already in progress.');
      }

      const attemptId = ++attemptSeqRef.current;
      dispatch({ type: 'CONNECT_STARTED', attemptId, walletId: id });
      logWalletEvent('connect_requested', { wallet: id });

      const provider = providerFor(id);
      if (!provider) {
        const message = `${walletDisplayName(id)} is not available in this browser.`;
        dispatch({ type: 'CONNECT_FAILED', attemptId, code: 'NOT_INSTALLED', message });
        logWalletEvent('connect_failed', { wallet: id, code: 'NOT_INSTALLED' });
        throw new WalletError('NOT_INSTALLED', message);
      }

      let accounts: string[];
      try {
        // Deliberately not a bare eth_requestAccounts: once this wallet has
        // granted the site an account, that call resolves instantly with the
        // same one and no prompt, so a switch could never reach a different
        // account. acquireAccounts reopens the wallet's chooser in exactly
        // that case and is a no-op on a first connect.
        const acquired = await acquireAccounts(provider);
        accounts = acquired.accounts;
        if (acquired.chooserRequested) {
          logWalletEvent('account_chooser', {
            wallet: id,
            supported: !acquired.chooserUnsupported,
          });
        }
      } catch (err) {
        if (attemptSeqRef.current !== attemptId) {
          throw new WalletError('FAILED', 'Connection attempt superseded.');
        }
        const rpc = asRpcError(err);
        if (rpc.code === 4001) {
          const message = 'The request was declined in the wallet.';
          dispatch({ type: 'CONNECT_REJECTED', attemptId, message });
          logWalletEvent('connect_rejected', { wallet: id });
          throw new WalletError('REJECTED', message);
        }
        if (rpc.code === -32002) {
          const message = `${walletDisplayName(id)} already has a connection request open. Finish or dismiss it inside the wallet, then try again.`;
          dispatch({ type: 'CONNECT_FAILED', attemptId, code: 'PENDING_IN_WALLET', message });
          logWalletEvent('connect_failed', { wallet: id, code: 'PENDING_IN_WALLET' });
          throw new WalletError('FAILED', message);
        }
        const message = 'The wallet could not complete the connection.';
        dispatch({ type: 'CONNECT_FAILED', attemptId, code: 'FAILED', message });
        logWalletEvent('connect_failed', { wallet: id, code: 'FAILED' });
        throw new WalletError('FAILED', message);
      }

      if (attemptSeqRef.current !== attemptId) {
        // Cancelled or superseded while the wallet prompt was open. The
        // machine already ignores this attempt; do not commit anything.
        throw new WalletError('FAILED', 'Connection attempt superseded.');
      }

      const account = normalizeWalletAccount(accounts?.[0]);
      if (!account) {
        const message = 'The wallet did not return a valid account address.';
        dispatch({ type: 'CONNECT_FAILED', attemptId, code: 'FAILED', message });
        throw new WalletError('FAILED', message);
      }

      dispatch({ type: 'ACCOUNTS_APPROVED', attemptId, address: account });
      logWalletEvent('connect_approved', { wallet: id });
      persistWalletId(id);
      attachListeners(provider);

      const chainRaw = await provider.request({ method: 'eth_chainId' }).catch(() => null);
      if (attemptSeqRef.current === attemptId) {
        const chainId = normalizeChainId(chainRaw);
        dispatch({ type: 'CHAIN_READ', attemptId, chainId });
        logWalletEvent('chain_read', { chainId });
      }
      return account;
    },
    [attachListeners],
  );

  /* -------------------------------------------------------------- */
  /* Network switch                                                   */
  /* -------------------------------------------------------------- */

  const switchNetwork = useCallback(async (): Promise<void> => {
    const st = stateRef.current;
    if (st.address === null || st.walletId === null) return;
    if (st.phase === 'SWITCHING') return;
    const provider = activeProviderRef.current ?? providerFor(st.walletId);
    if (!provider) return;

    const attemptId =
      st.phase === 'SWITCH_PROMPT' && st.attemptId !== 0
        ? st.attemptId
        : ++attemptSeqRef.current;
    dispatch({ type: 'SWITCH_STARTED', attemptId });
    logWalletEvent('switch_requested');

    try {
      try {
        await provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: NETWORK.chainIdHex }],
        });
      } catch (err) {
        const rpc = asRpcError(err);
        // 4902: chain unknown to the wallet; some wallets surface -32603.
        if (rpc.code === 4902 || rpc.code === -32603) {
          await provider.request({
            method: 'wallet_addEthereumChain',
            params: [NETWORK.addChainParams],
          });
        } else {
          throw err;
        }
      }
      // Re-read instead of trusting the switch call (section 95): some
      // wallets resolve the request before the network actually moves.
      const chainRaw = await provider.request({ method: 'eth_chainId' }).catch(() => null);
      if (stateRef.current.attemptId !== attemptId) return;
      const chainId = normalizeChainId(chainRaw);
      if (chainId !== null && isExpectedChain(chainId)) {
        dispatch({ type: 'SWITCH_OK', attemptId, chainId });
        logWalletEvent('switch_ok', { chainId });
      } else {
        dispatch({
          type: 'SWITCH_FAILED',
          attemptId,
          message: `The wallet stayed on a different network. Pick ${NETWORK.label} inside the wallet, then retry.`,
        });
        logWalletEvent('switch_failed', { chainId });
      }
    } catch (err) {
      if (stateRef.current.attemptId !== attemptId) return;
      const rpc = asRpcError(err);
      if (rpc.code === 4001) {
        dispatch({
          type: 'SWITCH_REJECTED',
          attemptId,
          message: `The network switch was declined. MIDNAT trades on ${NETWORK.label}.`,
        });
        logWalletEvent('switch_rejected');
      } else {
        dispatch({
          type: 'SWITCH_FAILED',
          attemptId,
          message: `The wallet could not switch to ${NETWORK.label}.`,
        });
        logWalletEvent('switch_failed');
      }
    }
  }, []);

  const deferSwitch = useCallback(() => {
    const st = stateRef.current;
    if (st.phase === 'SWITCH_PROMPT' && st.attemptId !== 0) {
      dispatch({ type: 'SWITCH_DEFERRED', attemptId: st.attemptId });
    }
  }, []);

  const cancelAttempt = useCallback(() => {
    const st = stateRef.current;
    if (!isAttemptActive(st) || st.attemptId === 0) return;
    // Invalidate the in-flight promise chain first, then rest the machine.
    attemptSeqRef.current += 1;
    dispatch({ type: 'ATTEMPT_CANCELLED', attemptId: st.attemptId });
    logWalletEvent('connect_cancelled', { wallet: st.attemptWalletId });
  }, []);

  const clearFailure = useCallback(() => {
    dispatch({ type: 'RETRY_RESET' });
  }, []);

  const disconnect = useCallback(() => {
    const provider = activeProviderRef.current;
    detachListeners();
    clearStoredWallet();
    dispatch({ type: 'DISCONNECT_REQUESTED' });
    logWalletEvent('disconnect');
    // Best-effort permission revoke: the next connect then re-prompts inside
    // the wallet instead of resolving silently. Wallets without
    // wallet_revokePermissions simply ignore this.
    void provider
      ?.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })
      .catch(() => undefined);
  }, [detachListeners]);

  /* -------------------------------------------------------------- */
  /* Connect surface control                                          */
  /* -------------------------------------------------------------- */

  const requestConnect = useCallback(
    (intent?: ConnectIntent, preselect?: WalletProviderId) => {
      dispatch({ type: 'RETRY_RESET' });
      setConnectIntent(intent ?? { kind: 'GENERAL' });
      setPreselectedWallet(preselect ?? null);
      setConnectOpen(true);
    },
    [],
  );

  const closeConnect = useCallback(() => {
    const st = stateRef.current;
    if (isAttemptActive(st)) {
      if (st.phase === 'SWITCH_PROMPT') {
        dispatch({ type: 'SWITCH_DEFERRED', attemptId: st.attemptId });
      } else {
        attemptSeqRef.current += 1;
        dispatch({ type: 'ATTEMPT_CANCELLED', attemptId: st.attemptId });
        logWalletEvent('connect_cancelled', { wallet: st.attemptWalletId });
      }
    }
    dispatch({ type: 'RETRY_RESET' });
    setConnectOpen(false);
    setConnectIntent(null);
    setPreselectedWallet(null);
    setHandoffExpired(false);
  }, []);

  /* -------------------------------------------------------------- */
  /* Boot: discovery, storage purge, silent resume, handoff return    */
  /* -------------------------------------------------------------- */

  useEffect(() => {
    initWalletDiscovery();
    purgeLegacyStorage();

    // Returning from a mobile wallet handoff: reopen the surface with the
    // wallet preselected. Never auto-fire a connection request (section 47).
    const fromParam = consumeConnectParam();
    if (fromParam) {
      const handoff = readHandoff();
      clearHandoff();
      const expired = handoff !== null && Date.now() - handoff.ts > HANDOFF_TTL_MS;
      setHandoffExpired(expired);
      setPreselectedWallet(fromParam);
      setConnectIntent(
        handoff?.intentKind === 'OPEN_ORDER' && handoff.symbol
          ? { kind: 'OPEN_ORDER', symbol: handoff.symbol }
          : { kind: 'GENERAL' },
      );
      setConnectOpen(true);
      logWalletEvent('handoff_return', { wallet: fromParam, expired });
    }

    const stored = readStoredWalletId();
    if (!stored) return;
    const provider = providerFor(stored);
    if (!provider) {
      // Wallet no longer reachable in this browser; do not fake a session.
      clearStoredWallet();
      return;
    }

    let live = true;
    dispatch({ type: 'RESUME_STARTED', walletId: stored });
    logWalletEvent('resume_started', { wallet: stored });
    void (async () => {
      try {
        // eth_accounts is silent: it never opens a wallet prompt. A session
        // resumes ONLY when the wallet itself still exposes the account.
        const accounts = normalizeWalletAccounts(
          await provider.request({ method: 'eth_accounts' }),
        );
        const account = accounts[0] ?? null;
        if (!live) return;
        if (!account) {
          dispatch({ type: 'RESUME_EMPTY' });
          clearStoredWallet();
          logWalletEvent('resume_empty');
          return;
        }
        const chainRaw = await provider.request({ method: 'eth_chainId' }).catch(() => null);
        if (!live) return;
        attachListeners(provider);
        dispatch({
          type: 'RESUME_OK',
          walletId: stored,
          address: account,
          chainId: normalizeChainId(chainRaw),
        });
        logWalletEvent('resume_ok', { wallet: stored });
      } catch {
        if (live) {
          dispatch({ type: 'RESUME_EMPTY' });
          clearStoredWallet();
        }
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* -------------------------------------------------------------- */
  /* Reconcile after backgrounding (sections 79-82)                   */
  /* -------------------------------------------------------------- */

  useEffect(() => {
    let lastRun = 0;
    const reconcile = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastRun < 1000) return;
      lastRun = now;
      const st = stateRef.current;
      const provider = activeProviderRef.current;
      if (!provider || !isConnected(st)) return;
      void (async () => {
        try {
          const accounts = normalizeWalletAccounts(
            await provider.request({ method: 'eth_accounts' }),
          );
          const chainRaw = await provider.request({ method: 'eth_chainId' }).catch(() => null);
          const cur = stateRef.current;
          if (!isConnected(cur)) return;
          const account = accounts[0] ?? null;
          if ((account ?? '').toLowerCase() !== (cur.address ?? '').toLowerCase()) {
            logWalletEvent('reconcile', { drift: 'accounts' });
            dispatch({ type: 'ACCOUNTS_CHANGED', accounts });
            if (!account) {
              clearStoredWallet();
              detachListeners();
            }
            return;
          }
          const chainId = normalizeChainId(chainRaw);
          if (chainId !== null && chainId !== cur.chainId) {
            logWalletEvent('reconcile', { drift: 'chain' });
            dispatch({ type: 'CHAIN_CHANGED', chainId });
          }
        } catch {
          // Wallet unreachable right now; event listeners cover real changes.
        }
      })();
    };
    document.addEventListener('visibilitychange', reconcile);
    window.addEventListener('focus', reconcile);
    window.addEventListener('pageshow', reconcile);
    return () => {
      document.removeEventListener('visibilitychange', reconcile);
      window.removeEventListener('focus', reconcile);
      window.removeEventListener('pageshow', reconcile);
    };
  }, [detachListeners]);

  /* -------------------------------------------------------------- */
  /* Context value                                                    */
  /* -------------------------------------------------------------- */

  const chainOk = state.chainId === null || isExpectedChain(state.chainId);
  const connected = isConnected(state);

  // Fair-use accounting follows the live account: connecting raises the
  // allowance, disconnecting drops back to the visitor allowance immediately.
  useEffect(() => {
    setIntelligenceWallet(connected ? state.address : null);
  }, [connected, state.address]);

  const value = useMemo<SessionContextValue>(
    () => ({
      address: state.address,
      providerId: state.walletId,
      chainId: state.chainId,
      chainOk,
      connect,
      disconnect,
      getProvider,
      phase: state.phase,
      failure: state.failure,
      attemptWalletId: state.attemptWalletId,
      wallets,
      resuming: state.phase === 'RESUMING',
      wrongNetwork: state.phase === 'WRONG_NETWORK',
      switchNetwork,
      deferSwitch,
      cancelAttempt,
      clearFailure,
      connectOpen,
      connectIntent,
      preselectedWallet,
      handoffExpired,
      requestConnect,
      closeConnect,
    }),
    [
      connected,
      state.phase,
      state.address,
      state.walletId,
      state.chainId,
      state.failure,
      state.attemptWalletId,
      chainOk,
      connect,
      disconnect,
      wallets,
      switchNetwork,
      deferSwitch,
      cancelAttempt,
      clearFailure,
      connectOpen,
      connectIntent,
      preselectedWallet,
      handoffExpired,
      requestConnect,
      closeConnect,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}
