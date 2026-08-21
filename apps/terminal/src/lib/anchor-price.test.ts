import { describe, expect, it } from 'vitest';
import {
  anchorAgeSec,
  anchorDeltaBps,
  anchorReadout,
  anchorStateOf,
  type AnchorSource,
} from './anchor-price';

const NOW_SEC = 1_800_000_000;
const NOW_MS = NOW_SEC * 1000;

function source(over: Partial<AnchorSource> = {}): AnchorSource {
  return {
    markPriceE8: 21_999_000_000n,
    anchor: { timestamp: NOW_SEC - 20 },
    rules: { maxPriceAgeSec: 120 },
    ...over,
  };
}

describe('anchorAgeSec', () => {
  it('ages a posted report in whole seconds', () => {
    expect(anchorAgeSec(NOW_SEC - 31, NOW_MS)).toBe(31);
  });

  it('treats a never posted report as unknown, not as brand new', () => {
    expect(anchorAgeSec(0, NOW_MS)).toBeNull();
    expect(anchorAgeSec(null, NOW_MS)).toBeNull();
  });

  it('floors a clock skew at zero rather than reporting a future report', () => {
    expect(anchorAgeSec(NOW_SEC + 45, NOW_MS)).toBe(0);
  });
});

describe('anchorStateOf', () => {
  it('is fresh inside half the contract window', () => {
    expect(anchorStateOf(0, 120)).toBe('FRESH');
    expect(anchorStateOf(59, 120)).toBe('FRESH');
  });

  it('turns aging once a post has been missed', () => {
    expect(anchorStateOf(60, 120)).toBe('AGING');
    expect(anchorStateOf(119, 120)).toBe('AGING');
  });

  it('expires exactly at the contract ceiling', () => {
    expect(anchorStateOf(120, 120)).toBe('EXPIRED');
    expect(anchorStateOf(400, 120)).toBe('EXPIRED');
  });

  it('will not guess a state without an age or a ceiling', () => {
    expect(anchorStateOf(null, 120)).toBe('UNAVAILABLE');
    expect(anchorStateOf(30, null)).toBe('UNAVAILABLE');
    expect(anchorStateOf(30, 0)).toBe('UNAVAILABLE');
  });
});

describe('anchorReadout', () => {
  it('reads the price the contract answers with, and its age', () => {
    const r = anchorReadout(source(), NOW_MS);
    expect(r.price).toBeCloseTo(219.99, 8);
    expect(r.ageSec).toBe(20);
    expect(r.state).toBe('FRESH');
    expect(r.maxAgeSec).toBe(120);
  });

  it('calls the market expired when the contract refuses to price it', () => {
    // The clock says fresh; the contract says no. The contract wins.
    const r = anchorReadout(source({ markPriceE8: null }), NOW_MS);
    expect(r.price).toBeNull();
    expect(r.state).toBe('EXPIRED');
    expect(r.ageSec).toBe(20);
  });

  it('reports unavailable when the chain read is missing', () => {
    const r = anchorReadout(null, NOW_MS);
    expect(r).toEqual({ price: null, ageSec: null, state: 'UNAVAILABLE', maxAgeSec: null });
  });

  it('will not announce a refusal the contract has not made', () => {
    // The browser clock says the report is past the ceiling, but the contract
    // answered with a price, which means it accepted the report against its
    // own clock. Claiming EXPIRED here would tell a trader the market cannot
    // be priced while it demonstrably just was.
    const r = anchorReadout(source({ anchor: { timestamp: NOW_SEC - 130 } }), NOW_MS);
    expect(r.price).toBeCloseTo(219.99, 2);
    expect(r.ageSec).toBe(130);
    expect(r.state).toBe('AGING');
    // and the clock verdict on its own is still the honest arithmetic
    expect(anchorStateOf(130, 120)).toBe('EXPIRED');
  });

  it('takes the contract at its word once it stops answering', () => {
    // Same aged report, but now the read comes back with no price: that is
    // the chain refusing, and it is EXPIRED on the chain's authority.
    const r = anchorReadout(
      source({ markPriceE8: null, anchor: { timestamp: NOW_SEC - 130 } }),
      NOW_MS,
    );
    expect(r.state).toBe('EXPIRED');
  });

  it('reports unavailable when nothing was ever anchored', () => {
    const r = anchorReadout(source({ markPriceE8: null, anchor: { timestamp: 0 } }), NOW_MS);
    expect(r.state).toBe('UNAVAILABLE');
    expect(r.ageSec).toBeNull();
  });
});

describe('anchorDeltaBps', () => {
  it('measures how far the live price has moved past the anchor', () => {
    expect(anchorDeltaBps(219.99, 220.01)).toBeCloseTo(0.909, 2);
  });

  it('signs a live price below the anchor', () => {
    expect(anchorDeltaBps(220, 219.78)).toBeCloseTo(-10, 6);
  });

  it('refuses to divide by an unusable anchor', () => {
    expect(anchorDeltaBps(null, 220)).toBeNull();
    expect(anchorDeltaBps(220, null)).toBeNull();
    expect(anchorDeltaBps(0, 220)).toBeNull();
    expect(anchorDeltaBps(Number.NaN, 220)).toBeNull();
  });
});
