/**
 * Pure wallet connection state machine (V2 directive sections 14-18, 43-44).
 *
 * All lifecycle truth lives here so races are decidable and testable:
 * - Every attempt gets a monotonically increasing attemptId. Events from a
 *   stale attempt (cancelled, superseded) carry the old id and are ignored.
 * - Attempts started from a connected state snapshot the previous connection
 *   as `fallback`; rejection/cancel/failure restores it, so abandoning a
 *   "switch wallet" flow never strands the user disconnected.
 * - `failure` is surface-facing error state (drives dialog views); `phase`
 *   plus `address` is connection reality (drives the navbar chip and gates).
 *   A rejected switch therefore leaves phase=WRONG_NETWORK with a failure
 *   attached, not a fake disconnected state.
 *
 * No I/O here. The session layer performs EIP-1193 calls and translates the
 * outcomes into events.
 */

import { isExpectedChain, normalizeChainId } from './chain';
import type { WalletProviderId } from './providers';

export type ConnectIntent =
  | { kind: 'GENERAL' }
  | { kind: 'OPEN_ORDER'; symbol: string }
  | { kind: 'VIEW_ACCOUNT'; area: 'positions' | 'portfolio' };

export type WalletPhase =
  | 'IDLE'
  | 'RESUMING'
  | 'REQUESTING'
  | 'NETWORK_CHECK'
  | 'SWITCH_PROMPT'
  | 'SWITCHING'
  | 'READY'
  | 'WRONG_NETWORK'
  | 'REJECTED'
  | 'FAILED';

export type WalletFailureCode =
  | 'REJECTED'
  | 'FAILED'
  | 'NOT_INSTALLED'
  | 'PENDING_IN_WALLET'
  | 'SWITCH_REJECTED'
  | 'SWITCH_FAILED';

export interface WalletFailure {
  code: WalletFailureCode;
  message: string;
}

interface Connection {
  walletId: WalletProviderId;
  address: string;
  chainId: string | null;
}

export interface WalletState {
  phase: WalletPhase;
  /** 0 when no attempt is in flight. */
  attemptId: number;
  attemptWalletId: WalletProviderId | null;
  /** Committed connection (null address = disconnected). */
  walletId: WalletProviderId | null;
  address: string | null;
  chainId: string | null;
  failure: WalletFailure | null;
  fallback: Connection | null;
}

export const initialWalletState: WalletState = {
  phase: 'IDLE',
  attemptId: 0,
  attemptWalletId: null,
  walletId: null,
  address: null,
  chainId: null,
  failure: null,
  fallback: null,
};

export type WalletMachineEvent =
  | { type: 'RESUME_STARTED'; walletId: WalletProviderId }
  | { type: 'RESUME_OK'; walletId: WalletProviderId; address: string; chainId: string | null }
  | { type: 'RESUME_EMPTY' }
  | { type: 'CONNECT_STARTED'; attemptId: number; walletId: WalletProviderId }
  | { type: 'ACCOUNTS_APPROVED'; attemptId: number; address: string }
  | { type: 'CHAIN_READ'; attemptId: number; chainId: string | null }
  | { type: 'CONNECT_REJECTED'; attemptId: number; message: string }
  | {
      type: 'CONNECT_FAILED';
      attemptId: number;
      code: 'FAILED' | 'NOT_INSTALLED' | 'PENDING_IN_WALLET';
      message: string;
    }
  | { type: 'ATTEMPT_CANCELLED'; attemptId: number }
  | { type: 'SWITCH_STARTED'; attemptId: number }
  | { type: 'SWITCH_OK'; attemptId: number; chainId: string }
  | { type: 'SWITCH_REJECTED'; attemptId: number; message: string }
  | { type: 'SWITCH_FAILED'; attemptId: number; message: string }
  | { type: 'SWITCH_DEFERRED'; attemptId: number }
  | { type: 'ACCOUNTS_CHANGED'; accounts: string[] }
  | { type: 'CHAIN_CHANGED'; chainId: string | null }
  | { type: 'PROVIDER_DISCONNECTED' }
  | { type: 'DISCONNECT_REQUESTED' }
  | { type: 'RETRY_RESET' };

/** Connected = a committed account exists, regardless of network correctness. */
export function isConnected(state: WalletState): boolean {
  return state.address !== null && (state.phase === 'READY' || state.phase === 'WRONG_NETWORK');
}

/** True while a user-visible connect/switch attempt is in flight. */
export function isAttemptActive(state: WalletState): boolean {
  return (
    state.phase === 'REQUESTING' ||
    state.phase === 'NETWORK_CHECK' ||
    state.phase === 'SWITCH_PROMPT' ||
    state.phase === 'SWITCHING'
  );
}

function connectionOf(state: WalletState): Connection | null {
  if (state.address === null || state.walletId === null) return null;
  return { walletId: state.walletId, address: state.address, chainId: state.chainId };
}

function phaseForChain(chainId: string | null): WalletPhase {
  // Unknown chain gets benefit of the doubt (matches prior chainOk semantics);
  // a later CHAIN_CHANGED corrects it the moment the wallet tells the truth.
  return chainId === null || isExpectedChain(chainId) ? 'READY' : 'WRONG_NETWORK';
}

function restoreOrRest(
  state: WalletState,
  restPhase: 'REJECTED' | 'FAILED',
  failure: WalletFailure | null,
): WalletState {
  const fb = state.fallback;
  if (fb) {
    return {
      phase: phaseForChain(fb.chainId),
      attemptId: 0,
      attemptWalletId: null,
      walletId: fb.walletId,
      address: fb.address,
      chainId: fb.chainId,
      failure,
      fallback: null,
    };
  }
  return {
    ...initialWalletState,
    phase: failure === null ? 'IDLE' : restPhase,
    failure,
  };
}

const DISCONNECTED: WalletState = initialWalletState;

export function walletReducer(state: WalletState, event: WalletMachineEvent): WalletState {
  switch (event.type) {
    case 'RESUME_STARTED': {
      if (state.phase !== 'IDLE') return state;
      return { ...state, phase: 'RESUMING', attemptWalletId: event.walletId };
    }

    case 'RESUME_OK': {
      if (state.phase !== 'RESUMING') return state;
      const chainId = normalizeChainId(event.chainId);
      return {
        phase: phaseForChain(chainId),
        attemptId: 0,
        attemptWalletId: null,
        walletId: event.walletId,
        address: event.address,
        chainId,
        failure: null,
        fallback: null,
      };
    }

    case 'RESUME_EMPTY': {
      if (state.phase !== 'RESUMING') return state;
      return DISCONNECTED;
    }

    case 'CONNECT_STARTED': {
      if (event.attemptId <= state.attemptId) return state;
      return {
        ...state,
        phase: 'REQUESTING',
        attemptId: event.attemptId,
        attemptWalletId: event.walletId,
        failure: null,
        fallback: connectionOf(state),
      };
    }

    case 'ACCOUNTS_APPROVED': {
      if (event.attemptId !== state.attemptId || state.phase !== 'REQUESTING') return state;
      return {
        ...state,
        phase: 'NETWORK_CHECK',
        walletId: state.attemptWalletId,
        address: event.address,
        chainId: null,
        failure: null,
        fallback: null,
      };
    }

    case 'CHAIN_READ': {
      if (event.attemptId !== state.attemptId || state.phase !== 'NETWORK_CHECK') return state;
      const chainId = normalizeChainId(event.chainId);
      if (chainId === null || isExpectedChain(chainId)) {
        return {
          ...state,
          phase: 'READY',
          chainId,
          attemptId: 0,
          attemptWalletId: null,
        };
      }
      return { ...state, phase: 'SWITCH_PROMPT', chainId };
    }

    case 'CONNECT_REJECTED': {
      if (event.attemptId !== state.attemptId || state.phase !== 'REQUESTING') return state;
      return restoreOrRest(state, 'REJECTED', {
        code: 'REJECTED',
        message: event.message,
      });
    }

    case 'CONNECT_FAILED': {
      if (event.attemptId !== state.attemptId || state.phase !== 'REQUESTING') return state;
      return restoreOrRest(state, 'FAILED', {
        code: event.code,
        message: event.message,
      });
    }

    case 'ATTEMPT_CANCELLED': {
      if (event.attemptId !== state.attemptId || !isAttemptActive(state)) return state;
      // Cancel during SWITCH_PROMPT/SWITCHING after approval: the account is
      // already committed, so keep it and rest at WRONG_NETWORK.
      if (state.address !== null && state.phase !== 'REQUESTING') {
        return {
          ...state,
          phase: phaseForChain(state.chainId),
          attemptId: 0,
          attemptWalletId: null,
          failure: null,
          fallback: null,
        };
      }
      return restoreOrRest(state, 'REJECTED', null);
    }

    case 'SWITCH_STARTED': {
      const continuing =
        event.attemptId === state.attemptId && state.phase === 'SWITCH_PROMPT';
      const standalone =
        event.attemptId > state.attemptId &&
        state.address !== null &&
        (state.phase === 'WRONG_NETWORK' || state.phase === 'READY');
      if (!continuing && !standalone) return state;
      return {
        ...state,
        phase: 'SWITCHING',
        attemptId: event.attemptId,
        attemptWalletId: state.walletId,
        failure: null,
      };
    }

    case 'SWITCH_OK': {
      if (event.attemptId !== state.attemptId || state.phase !== 'SWITCHING') return state;
      const chainId = normalizeChainId(event.chainId);
      return {
        ...state,
        phase: phaseForChain(chainId),
        chainId,
        attemptId: 0,
        attemptWalletId: null,
        failure: null,
      };
    }

    case 'SWITCH_REJECTED':
    case 'SWITCH_FAILED': {
      if (event.attemptId !== state.attemptId || state.phase !== 'SWITCHING') return state;
      return {
        ...state,
        phase: 'WRONG_NETWORK',
        attemptId: 0,
        attemptWalletId: null,
        failure: {
          code: event.type === 'SWITCH_REJECTED' ? 'SWITCH_REJECTED' : 'SWITCH_FAILED',
          message: event.message,
        },
      };
    }

    case 'SWITCH_DEFERRED': {
      if (event.attemptId !== state.attemptId || state.phase !== 'SWITCH_PROMPT') return state;
      return {
        ...state,
        phase: 'WRONG_NETWORK',
        attemptId: 0,
        attemptWalletId: null,
        failure: null,
      };
    }

    case 'ACCOUNTS_CHANGED': {
      if (!isConnected(state)) return state;
      const next = event.accounts[0] ?? null;
      if (next === null) return DISCONNECTED;
      if (next.toLowerCase() === state.address?.toLowerCase()) return state;
      // Security-critical rebind (section 31): all account-scoped state keys
      // off this address, so swapping it here swaps every downstream surface.
      return { ...state, address: next, failure: null };
    }

    case 'CHAIN_CHANGED': {
      const chainId = normalizeChainId(event.chainId);
      // Manual switch inside the wallet while we were prompting/switching.
      if (
        (state.phase === 'SWITCH_PROMPT' || state.phase === 'SWITCHING') &&
        state.address !== null &&
        chainId !== null &&
        isExpectedChain(chainId)
      ) {
        return {
          ...state,
          phase: 'READY',
          chainId,
          attemptId: 0,
          attemptWalletId: null,
          failure: null,
        };
      }
      if (!isConnected(state)) return state;
      return {
        ...state,
        phase: phaseForChain(chainId),
        chainId,
        failure: null,
      };
    }

    case 'PROVIDER_DISCONNECTED': {
      if (state.address === null) return state;
      return DISCONNECTED;
    }

    case 'DISCONNECT_REQUESTED':
      return DISCONNECTED;

    case 'RETRY_RESET': {
      const cleared = { ...state, failure: null };
      if (state.phase === 'REJECTED' || state.phase === 'FAILED') {
        return { ...cleared, phase: 'IDLE', attemptId: 0, attemptWalletId: null };
      }
      return cleared;
    }

    default:
      return state;
  }
}
