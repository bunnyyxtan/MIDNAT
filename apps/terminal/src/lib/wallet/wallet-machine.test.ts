/**
 * Race-safety and lifecycle tests for the wallet connection machine
 * (V2 directive sections 14-18, 43-44: attempt ids, supersede rules,
 * rejection semantics, network transitions, resume reconciliation).
 */

import { describe, expect, it } from 'vitest';
import {
  initialWalletState,
  isAttemptActive,
  isConnected,
  walletReducer,
  type WalletMachineEvent,
  type WalletState,
} from './wallet-machine';

const RIGHT = '0x7a0';
const WRONG = '0x1';
const ADDR = '0x72fe881c9b81dfd8bf9a3a1e85fbcb9291eb2c91';
const ADDR2 = '0x1111111111111111111111111111111111111111';

function run(events: WalletMachineEvent[], from: WalletState = initialWalletState): WalletState {
  return events.reduce(walletReducer, from);
}

function connectedState(chainId: string = RIGHT): WalletState {
  return run([
    { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
    { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR },
    { type: 'CHAIN_READ', attemptId: 1, chainId },
  ]);
}

describe('connect happy path', () => {
  it('walks REQUESTING -> NETWORK_CHECK -> READY and clears the attempt', () => {
    let s = run([{ type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' }]);
    expect(s.phase).toBe('REQUESTING');
    expect(isAttemptActive(s)).toBe(true);
    s = walletReducer(s, { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR });
    expect(s.phase).toBe('NETWORK_CHECK');
    expect(s.address).toBe(ADDR);
    expect(s.walletId).toBe('okx');
    s = walletReducer(s, { type: 'CHAIN_READ', attemptId: 1, chainId: RIGHT });
    expect(s.phase).toBe('READY');
    expect(s.attemptId).toBe(0);
    expect(isConnected(s)).toBe(true);
  });

  it('normalizes uppercase and decimal chain ids', () => {
    const upper = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
      { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR },
      { type: 'CHAIN_READ', attemptId: 1, chainId: '0x7A0' },
    ]);
    expect(upper.phase).toBe('READY');
    const decimal = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
      { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR },
      { type: 'CHAIN_READ', attemptId: 1, chainId: '1952' },
    ]);
    expect(decimal.phase).toBe('READY');
    expect(decimal.chainId).toBe(RIGHT);
  });

  it('treats an unknown chain read as READY until the wallet says otherwise', () => {
    const s = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
      { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR },
      { type: 'CHAIN_READ', attemptId: 1, chainId: null },
    ]);
    expect(s.phase).toBe('READY');
    expect(s.chainId).toBeNull();
  });
});

describe('network switch flow', () => {
  it('routes a wrong chain to SWITCH_PROMPT and completes via SWITCH_OK', () => {
    let s = connectedState(WRONG);
    expect(s.phase).toBe('SWITCH_PROMPT');
    expect(s.address).toBe(ADDR);
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    expect(s.phase).toBe('SWITCHING');
    s = walletReducer(s, { type: 'SWITCH_OK', attemptId: 1, chainId: RIGHT });
    expect(s.phase).toBe('READY');
    expect(s.attemptId).toBe(0);
  });

  it('keeps the connection on SWITCH_REJECTED and lands in WRONG_NETWORK with a failure', () => {
    let s = connectedState(WRONG);
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    s = walletReducer(s, { type: 'SWITCH_REJECTED', attemptId: 1, message: 'declined' });
    expect(s.phase).toBe('WRONG_NETWORK');
    expect(s.address).toBe(ADDR);
    expect(s.failure?.code).toBe('SWITCH_REJECTED');
    expect(isConnected(s)).toBe(true);
  });

  it('SWITCH_DEFERRED rests at WRONG_NETWORK without a failure', () => {
    let s = connectedState(WRONG);
    s = walletReducer(s, { type: 'SWITCH_DEFERRED', attemptId: 1 });
    expect(s.phase).toBe('WRONG_NETWORK');
    expect(s.failure).toBeNull();
  });

  it('a manual switch inside the wallet during SWITCH_PROMPT resolves to READY', () => {
    let s = connectedState(WRONG);
    s = walletReducer(s, { type: 'CHAIN_CHANGED', chainId: RIGHT });
    expect(s.phase).toBe('READY');
    expect(s.attemptId).toBe(0);
  });

  it('allows a standalone switch attempt from WRONG_NETWORK', () => {
    let s = connectedState(WRONG);
    s = walletReducer(s, { type: 'SWITCH_DEFERRED', attemptId: 1 });
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 2 });
    expect(s.phase).toBe('SWITCHING');
    s = walletReducer(s, { type: 'SWITCH_OK', attemptId: 2, chainId: RIGHT });
    expect(s.phase).toBe('READY');
  });
});

describe('rejection and failure', () => {
  it('CONNECT_REJECTED without prior connection rests at REJECTED, address null', () => {
    const s = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'metamask' },
      { type: 'CONNECT_REJECTED', attemptId: 1, message: 'declined' },
    ]);
    expect(s.phase).toBe('REJECTED');
    expect(s.address).toBeNull();
    expect(s.failure?.code).toBe('REJECTED');
    expect(isConnected(s)).toBe(false);
  });

  it('a rejected switch-wallet attempt restores the previous connection', () => {
    let s = connectedState(RIGHT);
    s = walletReducer(s, { type: 'CONNECT_STARTED', attemptId: 2, walletId: 'metamask' });
    expect(s.phase).toBe('REQUESTING');
    expect(s.address).toBe(ADDR); // old connection still displayed
    s = walletReducer(s, { type: 'CONNECT_REJECTED', attemptId: 2, message: 'declined' });
    expect(s.phase).toBe('READY');
    expect(s.address).toBe(ADDR);
    expect(s.walletId).toBe('okx');
    expect(s.failure?.code).toBe('REJECTED');
  });

  it('preserves PENDING_IN_WALLET failure code', () => {
    const s = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
      { type: 'CONNECT_FAILED', attemptId: 1, code: 'PENDING_IN_WALLET', message: 'pending' },
    ]);
    expect(s.phase).toBe('FAILED');
    expect(s.failure?.code).toBe('PENDING_IN_WALLET');
  });

  it('RETRY_RESET clears the failure and rests disconnected states at IDLE', () => {
    const rejected = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
      { type: 'CONNECT_REJECTED', attemptId: 1, message: 'declined' },
    ]);
    const reset = walletReducer(rejected, { type: 'RETRY_RESET' });
    expect(reset.phase).toBe('IDLE');
    expect(reset.failure).toBeNull();

    let s = connectedState(WRONG);
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    s = walletReducer(s, { type: 'SWITCH_REJECTED', attemptId: 1, message: 'declined' });
    const kept = walletReducer(s, { type: 'RETRY_RESET' });
    expect(kept.phase).toBe('WRONG_NETWORK');
    expect(kept.failure).toBeNull();
    expect(kept.address).toBe(ADDR);
  });
});

describe('attempt id race safety', () => {
  it('ignores events from a stale attempt', () => {
    let s = run([{ type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' }]);
    s = walletReducer(s, { type: 'CONNECT_STARTED', attemptId: 2, walletId: 'metamask' });
    expect(s.attemptWalletId).toBe('metamask');
    const afterStale = walletReducer(s, {
      type: 'ACCOUNTS_APPROVED',
      attemptId: 1,
      address: ADDR,
    });
    expect(afterStale).toBe(s); // stale approval cannot commit
  });

  it('ignores a replayed CONNECT_STARTED with a non-increasing attempt id', () => {
    const s = run([
      { type: 'CONNECT_STARTED', attemptId: 2, walletId: 'okx' },
      { type: 'CONNECT_STARTED', attemptId: 2, walletId: 'metamask' },
    ]);
    expect(s.attemptWalletId).toBe('okx');
  });

  it('a cancelled attempt cannot be resurrected by a late approval', () => {
    let s = run([{ type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' }]);
    s = walletReducer(s, { type: 'ATTEMPT_CANCELLED', attemptId: 1 });
    expect(s.phase).toBe('IDLE');
    const late = walletReducer(s, { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR });
    expect(late.address).toBeNull();
    expect(late.phase).toBe('IDLE');
  });

  it('cancelling a switch-wallet attempt restores the previous connection silently', () => {
    let s = connectedState(RIGHT);
    s = walletReducer(s, { type: 'CONNECT_STARTED', attemptId: 2, walletId: 'metamask' });
    s = walletReducer(s, { type: 'ATTEMPT_CANCELLED', attemptId: 2 });
    expect(s.phase).toBe('READY');
    expect(s.address).toBe(ADDR);
    expect(s.failure).toBeNull();
  });

  it('cancelling after approval keeps the committed account and rests by chain', () => {
    let s = run([
      { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' },
      { type: 'ACCOUNTS_APPROVED', attemptId: 1, address: ADDR },
      { type: 'CHAIN_READ', attemptId: 1, chainId: WRONG },
    ]);
    expect(s.phase).toBe('SWITCH_PROMPT');
    s = walletReducer(s, { type: 'ATTEMPT_CANCELLED', attemptId: 1 });
    expect(s.phase).toBe('WRONG_NETWORK');
    expect(s.address).toBe(ADDR);
  });
});

describe('live wallet events', () => {
  it('ACCOUNTS_CHANGED [] fully disconnects', () => {
    const s = walletReducer(connectedState(RIGHT), { type: 'ACCOUNTS_CHANGED', accounts: [] });
    expect(s.phase).toBe('IDLE');
    expect(s.address).toBeNull();
    expect(s.walletId).toBeNull();
  });

  it('ACCOUNTS_CHANGED to a new account rebinds the address', () => {
    const s = walletReducer(connectedState(RIGHT), {
      type: 'ACCOUNTS_CHANGED',
      accounts: [ADDR2],
    });
    expect(s.phase).toBe('READY');
    expect(s.address).toBe(ADDR2);
  });

  it('ACCOUNTS_CHANGED is ignored while not connected', () => {
    const s = run([{ type: 'CONNECT_STARTED', attemptId: 1, walletId: 'okx' }]);
    const after = walletReducer(s, { type: 'ACCOUNTS_CHANGED', accounts: [ADDR2] });
    expect(after).toBe(s);
  });

  it('CHAIN_CHANGED toggles READY and WRONG_NETWORK', () => {
    let s = connectedState(RIGHT);
    s = walletReducer(s, { type: 'CHAIN_CHANGED', chainId: WRONG });
    expect(s.phase).toBe('WRONG_NETWORK');
    s = walletReducer(s, { type: 'CHAIN_CHANGED', chainId: RIGHT });
    expect(s.phase).toBe('READY');
  });

  it('PROVIDER_DISCONNECTED clears a connected session and ignores idle', () => {
    const s = walletReducer(connectedState(RIGHT), { type: 'PROVIDER_DISCONNECTED' });
    expect(s.phase).toBe('IDLE');
    const idle = walletReducer(initialWalletState, { type: 'PROVIDER_DISCONNECTED' });
    expect(idle).toBe(initialWalletState);
  });

  it('DISCONNECT_REQUESTED clears everything', () => {
    const s = walletReducer(connectedState(RIGHT), { type: 'DISCONNECT_REQUESTED' });
    expect(s).toEqual(initialWalletState);
  });
});

describe('silent resume', () => {
  it('resumes into READY on the right chain and WRONG_NETWORK otherwise', () => {
    const ready = run([
      { type: 'RESUME_STARTED', walletId: 'okx' },
      { type: 'RESUME_OK', walletId: 'okx', address: ADDR, chainId: RIGHT },
    ]);
    expect(ready.phase).toBe('READY');
    expect(ready.address).toBe(ADDR);

    const wrong = run([
      { type: 'RESUME_STARTED', walletId: 'okx' },
      { type: 'RESUME_OK', walletId: 'okx', address: ADDR, chainId: WRONG },
    ]);
    expect(wrong.phase).toBe('WRONG_NETWORK');
  });

  it('RESUME_EMPTY rests at IDLE', () => {
    const s = run([{ type: 'RESUME_STARTED', walletId: 'okx' }, { type: 'RESUME_EMPTY' }]);
    expect(s).toEqual(initialWalletState);
  });

  it('a user-initiated connect supersedes an in-flight resume', () => {
    let s = run([{ type: 'RESUME_STARTED', walletId: 'okx' }]);
    s = walletReducer(s, { type: 'CONNECT_STARTED', attemptId: 1, walletId: 'metamask' });
    expect(s.phase).toBe('REQUESTING');
    const lateResume = walletReducer(s, {
      type: 'RESUME_OK',
      walletId: 'okx',
      address: ADDR,
      chainId: RIGHT,
    });
    expect(lateResume).toBe(s); // resume can no longer overwrite the attempt
  });
});
