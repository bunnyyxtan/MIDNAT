import { describe, expect, it } from 'vitest';
import {
  settledCount,
  settledRealizedPnl,
  toSettledHistory,
  type SettledQueryFacts,
} from './settled-history';

/**
 * CROSS-SURFACE FINANCIAL CONSISTENCY -- the settled history model.
 *
 * The defect this suite exists for: Portfolio History listed a real closed
 * NVDA position (CLOSED, $1.00 notional, -$0.03 realised) while the terminal's
 * Trade History tab told the same trader, at the same second, that position
 * history was not available. Two surfaces, two answers, because each surface
 * decided for itself what "no history" meant.
 *
 * Every rule below is a rule about a *shared* answer. If a surface ever needs
 * to bend one of them, the bend belongs here, once, not in that surface.
 */

const WALLET = '0x034fb31f0000000000000000000000000000b3f0';

/** The exact row from the defect report, so the regression is named data. */
const NVDA_CLOSE = {
  txHash: '0xd5113577000000000000000000000000000000000000000000000000c351ec6a',
  kind: 'CLOSED' as const,
  positionId: 41,
  symbol: 'NVDA',
  notionalUsd: 1.0,
  realizedPnl: -0.03,
  atSec: 1_787_150_000,
};

function facts(over: Partial<SettledQueryFacts> = {}): SettledQueryFacts {
  return { data: undefined, isError: false, ...over };
}

function real(
  trades: Array<typeof NVDA_CLOSE>,
  realizedPnlTotal: number | null = 0,
) {
  return {
    dataState: 'REAL' as const,
    unavailableReason: null,
    trades,
    realizedPnlTotal,
    count: trades.length,
  };
}

const UNAVAILABLE = {
  dataState: 'UNAVAILABLE' as const,
  unavailableReason: 'Event replay has not reached the chain head.',
  trades: null,
  realizedPnlTotal: null,
  count: null,
};

describe('CROSS-SURFACE FINANCIAL CONSISTENCY: settled history states', () => {
  it('is DISCONNECTED without a wallet, whatever the cache holds', () => {
    const h = toSettledHistory(null, facts({ data: real([NVDA_CLOSE], -0.03) }));
    expect(h.state).toBe('DISCONNECTED');
    // A disconnected trader has no count, not a count of zero.
    expect(settledCount(h)).toBeNull();
  });

  it('is LOADING before the first answer arrives', () => {
    expect(toSettledHistory(WALLET, facts()).state).toBe('LOADING');
  });

  it('is UNAVAILABLE, never empty, when the read fails with nothing cached', () => {
    const h = toSettledHistory(WALLET, facts({ isError: true }));
    expect(h.state).toBe('UNAVAILABLE');
    expect(settledCount(h)).toBeNull();
  });

  it('keeps a cached answer through a failed refetch rather than blinking out', () => {
    const h = toSettledHistory(
      WALLET,
      facts({ data: real([NVDA_CLOSE], -0.03), isError: true }),
    );
    expect(h.state).toBe('REAL');
    expect(settledCount(h)).toBe(1);
  });

  it('carries the server reason when the replay is behind', () => {
    const h = toSettledHistory(WALLET, facts({ data: UNAVAILABLE }));
    expect(h.state).toBe('UNAVAILABLE');
    if (h.state !== 'UNAVAILABLE') throw new Error('unreachable');
    expect(h.detail).toBe(UNAVAILABLE.unavailableReason);
    // The short line every surface prints must not promise a figure.
    expect(h.reason).toMatch(/not available yet/i);
  });

  it('treats a REAL response with no rows as a contradiction, not an empty history', () => {
    const h = toSettledHistory(
      WALLET,
      facts({ data: { ...real([]), trades: null, count: null } }),
    );
    expect(h.state).toBe('UNAVAILABLE');
  });

  it('reports a genuinely empty history as REAL with zero rows', () => {
    const h = toSettledHistory(WALLET, facts({ data: real([]) }));
    expect(h.state).toBe('REAL');
    expect(settledCount(h)).toBe(0);
  });

  it('never prints zero for an unknown count', () => {
    for (const f of [facts(), facts({ isError: true }), facts({ data: UNAVAILABLE })]) {
      expect(settledCount(toSettledHistory(WALLET, f))).toBeNull();
    }
    expect(settledCount(toSettledHistory(null, facts()))).toBeNull();
  });

  it('refuses a count that cannot describe the rows beside it', () => {
    // The indexer once read rows and totals as two concurrent statements: a
    // settlement written between the two snapshots came back as a row with a
    // count of zero, which would print "History 0" above that very row.
    const inconsistent = [
      { ...real([NVDA_CLOSE], -0.03), count: 0 },
      { ...real([NVDA_CLOSE], -0.03), count: -1 },
      { ...real([NVDA_CLOSE], -0.03), count: 1.5 },
    ];
    for (const data of inconsistent) {
      const h = toSettledHistory(WALLET, facts({ data }));
      expect(h.state).toBe('UNAVAILABLE');
      expect(settledCount(h)).toBeNull();
    }
  });

  it('accepts a count above the page, which is ordinary paging', () => {
    const h = toSettledHistory(
      WALLET,
      facts({ data: { ...real([NVDA_CLOSE], -0.03), count: 140 } }),
    );
    expect(h.state).toBe('REAL');
    expect(settledCount(h)).toBe(140);
  });

  it('treats a non-finite realised total as unknown', () => {
    const h = toSettledHistory(
      WALLET,
      facts({ data: real([NVDA_CLOSE], Number.NaN) }),
    );
    expect(h.state).toBe('REAL');
    expect(settledRealizedPnl(h)).toBeNull();
  });

  it('reproduces the NVDA row exactly as the contract settled it', () => {
    const h = toSettledHistory(WALLET, facts({ data: real([NVDA_CLOSE], -0.03) }));
    if (h.state !== 'REAL') throw new Error('expected REAL');
    expect(h.trades).toHaveLength(1);
    expect(h.trades[0]).toMatchObject({
      symbol: 'NVDA',
      kind: 'CLOSED',
      notionalUsd: 1.0,
      realizedPnl: -0.03,
    });
    // The sub-cent settlement survives: no rounding to zero anywhere.
    expect(settledRealizedPnl(h)).toBe(-0.03);
  });

  it('refuses a realised total the server could not compute, while still listing rows', () => {
    const h = toSettledHistory(
      WALLET,
      facts({ data: real([NVDA_CLOSE], null) }),
    );
    expect(h.state).toBe('REAL');
    expect(settledCount(h)).toBe(1);
    // A partial sum would understate the wallet: unknown stays unknown.
    expect(settledRealizedPnl(h)).toBeNull();
  });

  it('gives every surface the same count and the same total from one state', () => {
    const h = toSettledHistory(
      WALLET,
      facts({ data: real([NVDA_CLOSE, { ...NVDA_CLOSE, positionId: 42 }], -0.06) }),
    );
    // Portfolio's heading, the terminal tab label and the phone segment label
    // all read these two functions. Same input, same figure, by construction.
    expect(settledCount(h)).toBe(2);
    expect(settledRealizedPnl(h)).toBe(-0.06);
    if (h.state !== 'REAL') throw new Error('expected REAL');
    expect(h.trades).toHaveLength(settledCount(h) as number);
  });
});
