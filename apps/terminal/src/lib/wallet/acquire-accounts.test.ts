/**
 * The switch-account path. The bug these cover: with a permission already
 * granted, eth_requestAccounts resolves silently with the same account, so a
 * user could never move to a different one from inside the app.
 */

import { describe, expect, it } from 'vitest';
import { acquireAccounts, hasLivePermission } from './acquire-accounts';
import type { Eip1193Provider } from './providers';

interface FakeOptions {
  /** What eth_accounts reports (a granted permission means non-empty). */
  existing?: string[];
  /** Error code wallet_requestPermissions should throw, if any. */
  permissionsError?: number;
  /** eth_accounts itself throws (some wallets do while locked). */
  accountsThrows?: boolean;
  /** What eth_requestAccounts returns once the user has chosen. */
  requested: string[];
}

function fake(opts: FakeOptions) {
  const calls: string[] = [];
  const provider = {
    async request({ method }: { method: string }) {
      calls.push(method);
      if (method === 'eth_accounts') {
        if (opts.accountsThrows) throw new Error('locked');
        return opts.existing ?? [];
      }
      if (method === 'wallet_requestPermissions') {
        if (opts.permissionsError !== undefined) {
          throw Object.assign(new Error('rpc'), { code: opts.permissionsError });
        }
        return [{ parentCapability: 'eth_accounts' }];
      }
      if (method === 'eth_requestAccounts') return opts.requested;
      throw new Error(`unexpected method ${method}`);
    },
  } as unknown as Eip1193Provider;
  return { provider, calls };
}

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';

describe('acquireAccounts', () => {
  it('keeps a first-time connect to a single prompt', async () => {
    const { provider, calls } = fake({ existing: [], requested: [A] });
    const res = await acquireAccounts(provider);

    expect(res.accounts).toEqual([A]);
    expect(res.chooserRequested).toBe(false);
    expect(calls).toEqual(['eth_accounts', 'eth_requestAccounts']);
  });

  it('reopens the wallet chooser when a permission already exists, and takes the new account', async () => {
    const { provider, calls } = fake({ existing: [A], requested: [B] });
    const res = await acquireAccounts(provider);

    expect(calls).toEqual(['eth_accounts', 'wallet_requestPermissions', 'eth_requestAccounts']);
    expect(res.chooserRequested).toBe(true);
    expect(res.chooserUnsupported).toBe(false);
    // The whole point: the account that comes back is the one just chosen.
    expect(res.accounts).toEqual([B]);
  });

  it('still connects when the wallet has no wallet_requestPermissions', async () => {
    const { provider, calls } = fake({ existing: [A], permissionsError: -32601, requested: [A] });
    const res = await acquireAccounts(provider);

    expect(res.accounts).toEqual([A]);
    expect(res.chooserRequested).toBe(true);
    expect(res.chooserUnsupported).toBe(true);
    expect(calls).toContain('eth_requestAccounts');
  });

  it('propagates a declined chooser as a rejection, without connecting anyway', async () => {
    const { provider, calls } = fake({ existing: [A], permissionsError: 4001, requested: [B] });

    await expect(acquireAccounts(provider)).rejects.toMatchObject({ code: 4001 });
    expect(calls).not.toContain('eth_requestAccounts');
  });

  it('propagates a prompt that is already open in the wallet', async () => {
    const { provider } = fake({ existing: [A], permissionsError: -32002, requested: [A] });

    await expect(acquireAccounts(provider)).rejects.toMatchObject({ code: -32002 });
  });

  it('treats an unreadable eth_accounts as no permission', async () => {
    const { provider, calls } = fake({ accountsThrows: true, requested: [A] });
    const res = await acquireAccounts(provider);

    expect(res.chooserRequested).toBe(false);
    expect(calls).toEqual(['eth_accounts', 'eth_requestAccounts']);
    expect(await hasLivePermission(provider)).toBe(false);
  });
});
