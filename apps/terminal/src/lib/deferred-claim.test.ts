/**
 * The deferred-claim display law.
 *
 * A settled payout the vault could not fund is a real debt owed to a trader on
 * chain. These cases hold its states apart: nothing at all when the wallet is
 * owed nothing, collectable only when the contract would actually pay, and a
 * named reason when it would not. The distinction is the difference between
 * "you can collect this" and "this is owed but not collectable right now", and
 * printing the wrong one is a lie in a wallet's own money view.
 *
 * The law mirrors claimDeferredPayout()'s preconditions in the contract's own
 * order: NothingToClaim, then Halted(), then NoVaultCash.
 */
import { describe, expect, it } from 'vitest';
import { MODE_CLOSE_ONLY, MODE_HALTED, MODE_NORMAL } from '@midnat/protocol-client';
import { claimDisplay } from './deferred-claim';

/** Chain state with a readable vault and a normal protocol. */
const open = (vaultCashE6: bigint | null) => ({ vaultCashE6, globalMode: MODE_NORMAL });

describe('claimDisplay: nothing owed renders nothing', () => {
  it('hides a zero claim regardless of vault cash or mode', () => {
    expect(claimDisplay(0n, open(5_000_000n))).toEqual({ status: 'hidden', amountE6: 0n });
    expect(claimDisplay(0n, open(0n))).toEqual({ status: 'hidden', amountE6: 0n });
    expect(claimDisplay(0n, open(null))).toEqual({ status: 'hidden', amountE6: 0n });
    expect(claimDisplay(0n, { vaultCashE6: 5_000_000n, globalMode: MODE_HALTED })).toEqual({
      status: 'hidden',
      amountE6: 0n,
    });
  });

  it('treats a negative sentinel as nothing owed', () => {
    expect(claimDisplay(-1n, open(5_000_000n))).toEqual({ status: 'hidden', amountE6: 0n });
  });
});

describe('claimDisplay: payable whenever the vault holds cash', () => {
  it('is payable when the vault holds any cash at all', () => {
    expect(claimDisplay(2_000_000n, open(1n))).toEqual({
      status: 'payable',
      amountE6: 2_000_000n,
    });
    expect(claimDisplay(2_000_000n, open(9_000_000n))).toEqual({
      status: 'payable',
      amountE6: 2_000_000n,
    });
  });

  it('carries the caller amount through untouched, not the vault cash', () => {
    // Payable does not mean the full amount clears in one call: seniors are
    // paid first. The amount shown is what the caller is owed, and the copy
    // and on-chain simulation carry the "may pay less" truth.
    expect(claimDisplay(7_500_000n, open(1_000_000n))).toEqual({
      status: 'payable',
      amountE6: 7_500_000n,
    });
  });

  it('stays payable in close-only mode, which the contract still pays under', () => {
    // Only MODE_HALTED reverts claimDeferredPayout. Close-only restricts
    // opening, not collection, so refusing here would be a false negative.
    expect(claimDisplay(2_000_000n, { vaultCashE6: 5_000_000n, globalMode: MODE_CLOSE_ONLY }))
      .toEqual({ status: 'payable', amountE6: 2_000_000n });
  });
});

describe('claimDisplay: awaiting cash only when the vault is empty', () => {
  it('awaits cash when the vault holds none', () => {
    expect(claimDisplay(2_000_000n, open(0n))).toEqual({
      status: 'awaiting-cash',
      amountE6: 2_000_000n,
    });
  });
});

describe('claimDisplay: a halt refuses the claim before cash is consulted', () => {
  // claimDeferredPayout() reverts Halted() at its first line, ahead of the
  // queue and the cash check. A full vault does not make a halted claim
  // collectable, and "Ready to collect" there is a promise the contract
  // refuses at once.
  it('reports halted even when the vault is flush with cash', () => {
    expect(claimDisplay(2_000_000n, { vaultCashE6: 50_000_000n, globalMode: MODE_HALTED }))
      .toEqual({ status: 'halted', amountE6: 2_000_000n });
  });

  it('reports halted rather than awaiting cash when both are true', () => {
    // The halt is the operative refusal: cash returning changes nothing while
    // the protocol is halted, so naming cash would send the trader waiting on
    // the wrong event.
    expect(claimDisplay(2_000_000n, { vaultCashE6: 0n, globalMode: MODE_HALTED })).toEqual({
      status: 'halted',
      amountE6: 2_000_000n,
    });
  });

  it('reports halted even when the vault read failed', () => {
    expect(claimDisplay(2_000_000n, { vaultCashE6: null, globalMode: MODE_HALTED })).toEqual({
      status: 'halted',
      amountE6: 2_000_000n,
    });
  });
});

describe('claimDisplay: an unread protocol is unknown, not empty', () => {
  it('is unknown when the vault could not be read', () => {
    // Unknown is never promised as payable, and never stated as "no cash":
    // the app does not know how much cash the vault holds.
    expect(claimDisplay(2_000_000n, open(null))).toEqual({
      status: 'unknown',
      amountE6: 2_000_000n,
    });
  });

  it('is unknown when the mode could not be read', () => {
    expect(claimDisplay(2_000_000n, { vaultCashE6: 5_000_000n, globalMode: null })).toEqual({
      status: 'unknown',
      amountE6: 2_000_000n,
    });
  });
});

describe('claimDisplay: cash, not free liquidity, decides', () => {
  // The states below are exactly the ones a free-liquidity gate got wrong.
  // _processClaims pays from the vault's raw balance, so cash the LP cap has
  // already reserved is still cash a claimant can be paid from.
  it('is payable when the vault holds precisely what the queue is owed', () => {
    // cash == totalUnpaidClaim: free liquidity is zero (cash term floors at 0)
    // and the queue pays in full on the next call.
    expect(claimDisplay(2_000_000n, open(2_000_000n))).toEqual({
      status: 'payable',
      amountE6: 2_000_000n,
    });
  });

  it('is payable when NAV is fully committed as backing', () => {
    // NAV - requiredBacking <= 0 zeroes free liquidity no matter how much
    // collateral sits in the vault; the claim queue does not consult backing.
    expect(claimDisplay(500_000n, open(15_000_000n))).toEqual({
      status: 'payable',
      amountE6: 500_000n,
    });
  });

  it('is payable on a single unit of cash, which pays a partial claim', () => {
    // _processClaims pays min(owed, cash), so one unit is a real payment and
    // claimDeferredPayout does not revert.
    expect(claimDisplay(9_000_000n, open(1n))).toEqual({
      status: 'payable',
      amountE6: 9_000_000n,
    });
  });
});
