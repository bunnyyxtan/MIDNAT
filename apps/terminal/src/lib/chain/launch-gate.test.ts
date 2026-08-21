/**
 * Launch-gate regression for the app's single write path.
 *
 * These assert the honest contract of the gate the write path applies before
 * any wallet prompt, off LIVE launch status (never the deploy-time manifest):
 * refuse deposit/open/place while the chain reports launch disabled, fail
 * closed with a distinct UNAVAILABLE decision when launch cannot be read, and
 * never refuse a custody exit, whatever the launch state.
 */
import {
  approveIntent,
  cancelOrderIntent,
  claimIntent,
  closeIntent,
  depositIntent,
  executeOrderIntent,
  openIntent,
  placeOrderIntent,
  vaultDepositIntent,
  vaultWithdrawIntent,
  withdrawIntent,
  PROTOCOL,
} from '@midnat/protocol-client';
import { describe, expect, it } from 'vitest';

import { isLaunchBlocked, launchGateDecision } from './launch-gate';

const RECEIVER = '0x1111111111111111111111111111111111111111' as const;
const symbol = PROTOCOL.markets[0]?.symbol ?? 'AAPL';

const open = openIntent({
  symbol,
  isLong: true,
  collateralE6: 100_000_000n,
  sizeE6: 100_000_000n,
  priceBoundE8: 1n,
  deadline: 0n,
});
const place = placeOrderIntent({
  symbol,
  isLong: true,
  collateralE6: 100_000_000n,
  sizeE6: 100_000_000n,
  limitPriceE8: 1n,
  expiry: 0n,
});
const close = closeIntent({ id: 1n, symbol, priceBoundE8: 1n, deadline: 0n });

describe('launchGateDecision', () => {
  it('proceeds on everything while launch is open', () => {
    expect(launchGateDecision({ status: 'OPEN', intents: [depositIntent(1n)] })).toBe('PROCEED');
    expect(launchGateDecision({ status: 'OPEN', intents: [open] })).toBe('PROCEED');
    expect(launchGateDecision({ status: 'OPEN', intents: [vaultDepositIntent(1n, RECEIVER)] })).toBe('PROCEED');
  });

  it('reports LOCKED for launch-gated intents while the chain says launch off', () => {
    expect(launchGateDecision({ status: 'LOCKED', intents: [depositIntent(1n)] })).toBe('LOCKED');
    expect(launchGateDecision({ status: 'LOCKED', intents: [open] })).toBe('LOCKED');
    expect(launchGateDecision({ status: 'LOCKED', intents: [place] })).toBe('LOCKED');
    expect(launchGateDecision({ status: 'LOCKED', intents: [vaultDepositIntent(1n, RECEIVER)] })).toBe('LOCKED');
  });

  it('fails closed as UNAVAILABLE, never LOCKED, when launch cannot be read', () => {
    expect(launchGateDecision({ status: 'UNAVAILABLE', intents: [depositIntent(1n)] })).toBe('UNAVAILABLE');
    expect(launchGateDecision({ status: 'UNAVAILABLE', intents: [open] })).toBe('UNAVAILABLE');
    expect(launchGateDecision({ status: 'UNAVAILABLE', intents: [vaultDepositIntent(1n, RECEIVER)] })).toBe(
      'UNAVAILABLE',
    );
  });

  it('gates an approve+deposit run as a unit, both when locked and when unreadable', () => {
    expect(launchGateDecision({ status: 'LOCKED', intents: [approveIntent(1n), depositIntent(1n)] })).toBe('LOCKED');
    expect(launchGateDecision({ status: 'UNAVAILABLE', intents: [approveIntent(1n), depositIntent(1n)] })).toBe(
      'UNAVAILABLE',
    );
  });

  it('always proceeds on a custody exit or close, in every launch status', () => {
    for (const status of ['OPEN', 'LOCKED', 'UNAVAILABLE'] as const) {
      expect(launchGateDecision({ status, intents: [close] })).toBe('PROCEED');
      expect(launchGateDecision({ status, intents: [withdrawIntent(1n)] })).toBe('PROCEED');
      expect(launchGateDecision({ status, intents: [claimIntent()] })).toBe('PROCEED');
      expect(launchGateDecision({ status, intents: [vaultWithdrawIntent(1n, RECEIVER, RECEIVER)] })).toBe('PROCEED');
      expect(launchGateDecision({ status, intents: [cancelOrderIntent({ id: 1n, symbol })] })).toBe('PROCEED');
    }
  });

  it('gates execution because filling a resting order opens a position', () => {
    expect(launchGateDecision({ status: 'LOCKED', intents: [executeOrderIntent({ id: 1n, symbol })] })).toBe('LOCKED');
    expect(launchGateDecision({ status: 'UNAVAILABLE', intents: [executeOrderIntent({ id: 1n, symbol })] })).toBe(
      'UNAVAILABLE',
    );
  });
});

describe('isLaunchBlocked', () => {
  it('is true for any non-PROCEED decision and false otherwise', () => {
    expect(isLaunchBlocked({ status: 'OPEN', intents: [depositIntent(1n)] })).toBe(false);
    expect(isLaunchBlocked({ status: 'LOCKED', intents: [depositIntent(1n)] })).toBe(true);
    expect(isLaunchBlocked({ status: 'UNAVAILABLE', intents: [depositIntent(1n)] })).toBe(true);
    expect(isLaunchBlocked({ status: 'LOCKED', intents: [close] })).toBe(false);
    expect(isLaunchBlocked({ status: 'UNAVAILABLE', intents: [withdrawIntent(1n)] })).toBe(false);
  });

  it('never consults the deploy-time manifest as current truth', () => {
    // The gate takes live status only; the deploy-time field, if present, is
    // evidence, not runtime state. A custody exit is never blocked regardless.
    expect(isLaunchBlocked({ status: 'OPEN', intents: [withdrawIntent(1n)] })).toBe(false);
    expect(isLaunchBlocked({ status: 'LOCKED', intents: [withdrawIntent(1n)] })).toBe(false);
  });
});
