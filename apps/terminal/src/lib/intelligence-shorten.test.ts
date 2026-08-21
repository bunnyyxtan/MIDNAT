import { describe, expect, it } from 'vitest';

import { middleEllipsis } from '@/components/intelligence/bits';

/**
 * §52/§53 overflow: the Inspector must not generate horizontal overflow for
 * maximum-length opaque values (feed IDs, hashes, transactions, signers).
 *
 * The layout defence is that every one of those goes through the same
 * shortener before it reaches the DOM, so the widest thing the Inspector can
 * ever be asked to lay out is bounded by a constant instead of by the length
 * of a hash. These tests pin the bound itself; the rendered result was
 * verified separately at 320/360/390/430 with a DOM overflow probe.
 *
 * Note the deliberate asymmetry with wrapping text: prose values now WRAP
 * rather than truncate, because a fact row that hides the fact is worse than
 * one two lines tall. Shortening is reserved for values nobody reads
 * character by character, and even then the exact value stays one tap away.
 */

/** The widest string the shortener can emit at defaults: 8 + ellipsis + 6. */
const BOUND = 15;

const HASH_64 = `0x${'a1b2c3d4'.repeat(8)}`; // 66 chars, a 32-byte hash in hex
const FEED_ID = `0x${'e'.repeat(64)}`; // full Pyth feed ID
const SIGNER = `0x${'9f'.repeat(20)}`; // 42-char EVM address
const TX = `0x${'0123456789abcdef'.repeat(4)}`; // 66-char transaction hash

describe('opaque-value shortening (overflow bound)', () => {
  it('bounds every maximum-length value the Inspector renders', () => {
    for (const value of [HASH_64, FEED_ID, SIGNER, TX]) {
      const shortened = middleEllipsis(value);
      expect(shortened.length).toBe(BOUND);
      expect(shortened.length).toBeLessThan(value.length);
    }
  });

  it('keeps the head and tail, which is what makes a hash recognisable', () => {
    // Shortening is only acceptable because the retained ends are the part a
    // human actually compares against an explorer.
    expect(middleEllipsis(HASH_64)).toBe('0xa1b2c3\u2026b2c3d4');
    expect(middleEllipsis(HASH_64).startsWith(HASH_64.slice(0, 8))).toBe(true);
    expect(middleEllipsis(HASH_64).endsWith(HASH_64.slice(-6))).toBe(true);
  });

  it('never lengthens a value, and never ellipsises one that already fits', () => {
    // A gratuitous ellipsis on a short value hides information for nothing.
    for (const value of ['0x1234', 'Pyth Core', 'NVDAX', '', '0x0']) {
      expect(middleEllipsis(value)).toBe(value);
    }
  });

  it('holds exactly at the boundary between fits and shortens', () => {
    const fits = 'x'.repeat(BOUND); // head + tail + 1
    expect(middleEllipsis(fits)).toBe(fits);

    const overflows = 'x'.repeat(BOUND + 1);
    expect(middleEllipsis(overflows)).toContain('\u2026');
    expect(middleEllipsis(overflows).length).toBe(BOUND);
  });

  it('honours a caller-tightened budget for narrow contexts', () => {
    const shortened = middleEllipsis(FEED_ID, 4, 4);
    expect(shortened.length).toBe(9);
    expect(shortened).toBe('0xee\u2026eeee');
  });
});
