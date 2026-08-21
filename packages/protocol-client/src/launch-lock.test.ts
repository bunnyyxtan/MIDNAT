/**
 * Launch-lock regression.
 *
 * The deployed clearing house and vault revert LaunchLocked() on deposit,
 * openPosition, placeLimitOrder and vault deposit while launchEnabled is false.
 * These tests pin two honest behaviours:
 *   1. the client knows which write kinds the chain launch-gates, so it can
 *      refuse them before a wallet prompt from the registry alone;
 *   2. a raw on-chain LaunchLocked() decodes to the same calm, non-alarming
 *      copy, so a chain-vs-manifest race never changes the sentence shown.
 */
import { encodeErrorResult } from 'viem';
import { describe, expect, it } from 'vitest';

import { clearingHouseAbi, vaultAbi } from './abi.generated';
import { classifyWriteError, decodeContractError, describeContractError, launchLockedError } from './errors';
import { isLaunchGatedKind, LAUNCH_GATED_KINDS, type TxKind } from './tx';

describe('launch-gated write kinds mirror the on-chain guards', () => {
  const gated: TxKind[] = ['APPROVE', 'DEPOSIT', 'OPEN', 'PLACE_ORDER', 'VAULT_DEPOSIT', 'EXECUTE_ORDER'];
  const notGated: TxKind[] = ['CLOSE', 'WITHDRAW', 'CLAIM', 'VAULT_WITHDRAW', 'CANCEL_ORDER'];

  it('gates exactly the deposit/open/place kinds', () => {
    for (const kind of gated) expect(isLaunchGatedKind(kind)).toBe(true);
    expect([...LAUNCH_GATED_KINDS].sort()).toEqual([...gated].sort());
  });

  it('never gates a custody exit or a close', () => {
    for (const kind of notGated) expect(isLaunchGatedKind(kind)).toBe(false);
  });
});

describe('LaunchLocked decodes to calm, non-alarming copy', () => {
  it('has product copy, not an "unrecognised refusal"', () => {
    const err = describeContractError('LaunchLocked');
    expect(err.code).toBe('LaunchLocked');
    expect(err.source).toBe('CONTRACT');
    expect(err.title).not.toMatch(/unrecognis|failed|error/i);
    // Custody exits are named as available so the copy stays non-alarming.
    expect(err.message.toLowerCase()).toContain('closing');
    expect(err.message.toLowerCase()).toContain('withdraw');
  });

  it('launchLockedError() equals the decoded chain error word for word', () => {
    expect(launchLockedError()).toEqual(describeContractError('LaunchLocked'));
  });

  it('preserves an already-classified launch refusal through a write wrapper', () => {
    const protocolError = launchLockedError();
    expect(classifyWriteError({ protocolError })).toBe(protocolError);
  });

  it('decodes a raw clearing-house LaunchLocked() revert', () => {
    const data = encodeErrorResult({ abi: clearingHouseAbi, errorName: 'LaunchLocked' });
    const decoded = decodeContractError(data);
    expect(decoded?.errorName).toBe('LaunchLocked');
    expect(classifyWriteError({ data })).toEqual(launchLockedError());
  });

  it('decodes a raw vault LaunchLocked() revert to the same copy', () => {
    const data = encodeErrorResult({ abi: vaultAbi, errorName: 'LaunchLocked' });
    expect(classifyWriteError({ cause: { data } })).toEqual(launchLockedError());
  });
});
