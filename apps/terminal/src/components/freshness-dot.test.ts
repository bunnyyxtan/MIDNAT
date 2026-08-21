import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshnessOf, staleAfterPoll, FRESHNESS_GRACE_MS } from './freshness-dot';
import { CHAIN_POLL_MS } from '@/lib/chain/queries';

/**
 * A freshness badge is a claim about someone else's clock, so it can only be
 * as strict as the cadence it watches. The vault polls the chain every 8s and
 * was judged against a 6s threshold, which made it announce STALE on every
 * healthy cycle: the badge was wrong roughly a quarter of the time, and a
 * badge that cries wolf cannot warn about the real thing.
 */
describe('staleness threshold', () => {
  it('waits one refresh plus a round trip', () => {
    expect(staleAfterPoll(8_000)).toBe(8_000 + FRESHNESS_GRACE_MS);
    expect(staleAfterPoll(5_000, 1_000)).toBe(6_000);
  });

  it('never accuses a feed of missing a poll it has not missed', () => {
    for (const [name, interval] of Object.entries(CHAIN_POLL_MS)) {
      expect(staleAfterPoll(interval), `${name} threshold`).toBeGreaterThan(interval);
    }
  });

  it('keeps the slowest chain read live across a healthy cycle', () => {
    const threshold = staleAfterPoll(CHAIN_POLL_MS.protocol);
    const updatedAt = 1_000_000;
    // A poll that lands late, one full interval plus half a second of RPC.
    const late = updatedAt + CHAIN_POLL_MS.protocol + 500;
    expect(freshnessOf(updatedAt, false, late, threshold)).toBe('LIVE');
    // Two missed cycles is a real fault and must still show.
    expect(freshnessOf(updatedAt, false, updatedAt + CHAIN_POLL_MS.protocol * 2, threshold)).toBe(
      'STALE',
    );
  });

  it('still reports what it always did for errors and unread feeds', () => {
    expect(freshnessOf(1_000, true, 1_000)).toBe('RECONNECTING');
    expect(freshnessOf(0, false, 1_000)).toBe('STALE');
  });
});

/**
 * The drift guard. The threshold lives at the call site, so a surface that
 * reads the chain and judges its own freshness must say which cadence it is
 * judging, rather than inheriting the engine default meant for a 2s poll.
 */
describe('chain-fed surfaces declare their cadence', () => {
  /**
   * Walks the whole tree and matches either quote style. The first version of
   * this guard scanned two directories for a single-quoted import and missed
   * the trade page, which is double-quoted: a guard that only recognises the
   * spelling of the code it was written against is not a guard.
   */
  function sources(dir = 'src'): { file: string; text: string }[] {
    const out: { file: string; text: string }[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...sources(path));
      else if (entry.name.endsWith('.tsx')) out.push({ file: path, text: readFileSync(path, 'utf8') });
    }
    return out;
  }

  it('passes staleAfterMs wherever a chain query drives a freshness surface', () => {
    const seen: string[] = [];
    for (const { file, text } of sources()) {
      const readsChain = /from ['"]@\/lib\/chain\/queries['"]/.test(text);
      const judgesFreshness = /<(FreshnessDot|StaleDim)\b/.test(text);
      if (!readsChain || !judgesFreshness) continue;
      seen.push(file);
      expect(text.includes('staleAfterPoll('), `${file} judges chain freshness`).toBe(true);
    }
    // A guard that matches nothing passes silently, which is how the first
    // version of this test reported green while a page was still wrong.
    expect(seen.length).toBeGreaterThanOrEqual(4);
  });
});
