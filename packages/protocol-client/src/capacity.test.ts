import { describe, expect, it } from 'vitest';
import {
  BPS,
  capacityHeadroomE6,
  capacityUtilizationPct,
  globalCapacityE6,
  marketCapacityE6,
  sideCapacityE6,
} from '@midnat/protocol-math';

/**
 * The capacity formula had three copies: the pre-trade check, the API's vault
 * stats and the vault page. They agreed, which is exactly why the duplication
 * was dangerous -- the next edit only had to land in two of them for the app
 * to promise room the contract does not have.
 *
 * These tests pin the shared implementation to the contract's arithmetic:
 * integer truncation, zero NAV meaning zero capacity, headroom that floors at
 * zero when open interest survives a NAV drop, and utilisation that refuses to
 * exist when there is nothing to divide by.
 */

const NAV = 15_000_000n; // 15.000000 collateral units

describe('capacity mirrors the clearing house', () => {
  it('takes a basis-point fraction of NAV and truncates like Solidity', () => {
    // 15e6 * 8000 / 10000 = 12e6 exactly.
    expect(globalCapacityE6(NAV, 8000)).toBe(12_000_000n);
    // 1 wei of collateral at 33.33% truncates to zero, as it does on chain.
    expect(globalCapacityE6(1n, 3333)).toBe(0n);
    // Truncation direction matters: never round a limit upward.
    expect(globalCapacityE6(9_999_999n, 3333)).toBe((9_999_999n * 3333n) / BPS);
  });

  it('nests market and side caps the way openPosition does', () => {
    const marketCap = marketCapacityE6(NAV, 4000); // 6.000000
    expect(marketCap).toBe(6_000_000n);
    expect(sideCapacityE6(marketCap, 6000)).toBe(3_600_000n);
  });

  it('has no capacity when the vault has no assets', () => {
    expect(globalCapacityE6(0n, 8000)).toBe(0n);
    expect(marketCapacityE6(0n, 4000)).toBe(0n);
    expect(sideCapacityE6(0n, 6000)).toBe(0n);
    // An insolvent vault (negative NAV) is not negative capacity.
    expect(globalCapacityE6(-1n, 8000)).toBe(0n);
  });

  it('floors headroom at zero when open interest outlives the capacity', () => {
    expect(capacityHeadroomE6(12_000_000n, 2_000_000n)).toBe(10_000_000n);
    // NAV fell after the positions opened: over capacity, not owed capacity.
    expect(capacityHeadroomE6(1_000_000n, 4_000_000n)).toBe(0n);
  });

  it('reports no utilisation rather than a fabricated zero', () => {
    expect(capacityUtilizationPct(12_000_000n, 3_000_000n)).toBeCloseTo(25, 10);
    expect(capacityUtilizationPct(0n, 0n)).toBeNull();
    expect(capacityUtilizationPct(0n, 5n)).toBeNull();
  });

  it('refuses nonsense inputs instead of guessing', () => {
    expect(() => globalCapacityE6(NAV, -1)).toThrow(RangeError);
    expect(() => globalCapacityE6(NAV, 1.5)).toThrow(RangeError);
    expect(() => capacityHeadroomE6(-1n, 0n)).toThrow(RangeError);
    expect(() => capacityUtilizationPct(1n, -1n)).toThrow(RangeError);
  });
});
