/**
 * Regression spec for the Mobile V2 closure QA finding: after a silent resume
 * onto the wrong chain, a standalone switch (account sheet -> Switch to X
 * Layer Testnet) must land the machine in READY. Mirrors the exact event
 * order the session layer emits in that flow.
 */
import { describe, expect, it } from 'vitest';
import { initialWalletState, walletReducer, type WalletState } from './wallet-machine';

const ADDR = '0xA11CE0000000000000000000000000000000A001';

function resumedOnWrongChain(): WalletState {
  let s = walletReducer(initialWalletState, { type: 'RESUME_STARTED', walletId: 'injected' });
  s = walletReducer(s, {
    type: 'RESUME_OK',
    walletId: 'injected',
    address: ADDR,
    chainId: '0x1',
  });
  return s;
}

describe('standalone network switch after wrong-chain resume', () => {
  it('resume on 0x1 rests at WRONG_NETWORK with attemptId 0', () => {
    const s = resumedOnWrongNetworkCheck();
    expect(s.phase).toBe('WRONG_NETWORK');
    expect(s.attemptId).toBe(0);
    expect(s.address).toBe(ADDR);
  });

  it('SWITCH_STARTED(1) -> SWITCH_OK(1, 0x7a0) lands READY and clears the badge condition', () => {
    let s = resumedOnWrongNetworkCheck();
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    expect(s.phase).toBe('SWITCHING');
    expect(s.attemptId).toBe(1);
    s = walletReducer(s, { type: 'SWITCH_OK', attemptId: 1, chainId: '0x7a0' });
    expect(s.phase).toBe('READY');
    expect(s.chainId).toBe('0x7a0');
    expect(s.attemptId).toBe(0);
    expect(s.failure).toBeNull();
  });

  it('drops SWITCH_OK whose attemptId does not match (documents the silent-drop signature)', () => {
    let s = resumedOnWrongNetworkCheck();
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    const after = walletReducer(s, { type: 'SWITCH_OK', attemptId: 2, chainId: '0x7a0' });
    expect(after).toBe(s); // unchanged reference -- event ignored
    expect(after.phase).toBe('SWITCHING');
  });

  it('a second SWITCH_STARTED while SWITCHING is ignored (double-tap safety)', () => {
    let s = resumedOnWrongNetworkCheck();
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    const after = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 2 });
    expect(after).toBe(s);
  });

  it('CHAIN_CHANGED to the right chain while SWITCHING also lands READY (wallet-initiated)', () => {
    let s = resumedOnWrongNetworkCheck();
    s = walletReducer(s, { type: 'SWITCH_STARTED', attemptId: 1 });
    s = walletReducer(s, { type: 'CHAIN_CHANGED', chainId: '0x7a0' });
    expect(s.phase).toBe('READY');
    expect(s.attemptId).toBe(0);
  });
});

function resumedOnWrongNetworkCheck(): WalletState {
  const s = resumedOnWrongChain();
  if (s.phase !== 'WRONG_NETWORK') throw new Error('fixture broke: expected WRONG_NETWORK');
  return s;
}
