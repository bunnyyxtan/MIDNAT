import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_BATCH_CALLS, createProtocolPublicClient } from './clients';

/**
 * The read client batches, and the node it reads has a ceiling on how many
 * calls one JSON-RPC array may carry.
 *
 * WHY THIS FILE EXISTS. On 2026-08-19 the vault page reported VAULT STATE
 * UNREADABLE against a chain that was answering every single read put to it.
 * The protocol snapshot fires fourteen reads at once; viem posted them as one
 * array; `testrpc.xlayer.tech` refused anything over ten with a single
 * `-32014 too many RPC calls in batch request` object, which is not the array
 * of per-call results a batch client is looking for. viem indexed into a
 * response that was not there and threw an error that named neither the batch
 * nor the limit. The whole snapshot failed, while every un-batched read on the
 * same client kept working, so the outage looked like a vault problem rather
 * than a transport one.
 *
 * These tests pin the property that prevents it: no HTTP request this client
 * makes may carry more calls than the cap, however many reads are issued
 * together. They do not pin the RPC's ceiling, which is the node's to change.
 */

interface Recorded {
  readonly count: number;
}

/** Distinct addresses, so no two reads can be folded into one request. */
function addresses(count: number): `0x${string}`[] {
  return Array.from(
    { length: count },
    (_unused, index) => `0x${(index + 1).toString(16).padStart(40, '0')}` as `0x${string}`,
  );
}

let posts: Recorded[] = [];

/**
 * A JSON-RPC endpoint that answers correctly and remembers how many calls each
 * HTTP request carried. It deliberately does NOT enforce a limit: the
 * assertion is about what the client sends, not about what a node tolerates.
 */
function stubFetch(): void {
  posts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body?: string }) => {
      const payload = JSON.parse(init.body ?? 'null') as unknown;
      const calls = Array.isArray(payload) ? payload : [payload];
      posts.push({ count: calls.length });
      const answers = calls.map((call) => ({
        jsonrpc: '2.0',
        id: (call as { id: number }).id,
        result: '0x1',
      }));
      return new Response(JSON.stringify(Array.isArray(payload) ? answers : answers[0]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

beforeEach(stubFetch);
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('batched reads stay inside the node batch limit', () => {
  it('splits a snapshot-sized read set across requests instead of one oversized array', async () => {
    const client = createProtocolPublicClient();
    // Twenty reads issued inside one batching window: more than any single
    // snapshot this codebase performs, and well over the node's ceiling.
    // Distinct addresses, because viem folds identical in-flight requests into
    // one and a deduped test would pass without the cap doing anything.
    await Promise.all(addresses(20).map((address) => client.getBalance({ address })));

    expect(posts.length).toBeGreaterThan(1);
    for (const post of posts) {
      expect(post.count).toBeLessThanOrEqual(MAX_BATCH_CALLS);
    }
    expect(posts.reduce((sum, post) => sum + post.count, 0)).toBe(20);
  });

  it('keeps the cap below the measured ceiling of ten so a one-call tightening cannot break it', () => {
    expect(MAX_BATCH_CALLS).toBeLessThan(10);
    expect(MAX_BATCH_CALLS).toBeGreaterThan(0);
  });

  it('sends one call per request when batching is off', async () => {
    const client = createProtocolPublicClient({ batch: false });
    await Promise.all(addresses(4).map((address) => client.getBalance({ address })));

    expect(posts).toHaveLength(4);
    for (const post of posts) {
      expect(post.count).toBe(1);
    }
  });
});
