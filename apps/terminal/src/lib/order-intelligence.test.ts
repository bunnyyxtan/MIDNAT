/**
 * Truth rules for the order intelligence machine (V3 closure §3-§8):
 * response binding, identity breaks, world-graded staleness, explicit
 * refresh, and the auto-fetch policy. Pure data in, pure data out.
 */
import { describe, expect, it } from 'vitest';
import {
  draftKeyOf,
  initialOrderIntelState,
  orderIntelReduce,
  wantsFetch,
  type OrderIntelEvent,
  type OrderIntelState,
} from './order-intelligence';

interface FakeResult {
  symbol: string;
  requestId: string;
  words?: string;
}

type S = OrderIntelState<FakeResult>;
type E = OrderIntelEvent<FakeResult>;

const KEY_A = draftKeyOf({
  symbol: 'NVDA',
  side: 'LONG',
  orderType: 'MARKET',
  collateral: 250,
  leverage: 3,
  limitPrice: null,
});
const KEY_B = draftKeyOf({
  symbol: 'NVDA',
  side: 'LONG',
  orderType: 'MARKET',
  collateral: 300,
  leverage: 3,
  limitPrice: null,
});

function reduce(state: S, ...events: E[]): S {
  return events.reduce(orderIntelReduce, state);
}

/** Boot a machine and walk it to CURRENT with a committed result. */
function currentState(): S {
  const s0 = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
  return reduce(
    s0,
    { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
    {
      type: 'RESPONSE',
      requestId: 'req-1',
      result: { symbol: 'NVDA', requestId: 'req-1', words: 'v1' },
    },
  );
}

describe('draftKeyOf', () => {
  it('pins money fields to cents and is conditions-free', () => {
    const a = draftKeyOf({
      symbol: 'NVDA',
      side: 'LONG',
      orderType: 'LIMIT',
      collateral: 250.001,
      leverage: 3,
      limitPrice: 180.999,
    });
    const b = draftKeyOf({
      symbol: 'NVDA',
      side: 'LONG',
      orderType: 'LIMIT',
      collateral: 250.0009,
      leverage: 3,
      limitPrice: 181.0001,
    });
    expect(a).toBe(b);
    expect(a).toContain('250.00');
    expect(a).toContain('181.00');
  });

  it('treats a missing limit as a distinct identity', () => {
    const market = draftKeyOf({
      symbol: 'NVDA',
      side: 'LONG',
      orderType: 'MARKET',
      collateral: 250,
      leverage: 3,
      limitPrice: null,
    });
    expect(market).not.toBe(KEY_B);
    expect(market.endsWith('|-')).toBe(true);
  });
});

describe('initial state', () => {
  it('is hungry when the draft is valid', () => {
    const s = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    expect(s.status).toBe('ANALYZING');
    expect(wantsFetch(s)).toBe(true);
  });

  it('is EMPTY when the draft is invalid', () => {
    const s = initialOrderIntelState<FakeResult>('NVDA', KEY_A, false);
    expect(s.status).toBe('EMPTY');
    expect(wantsFetch(s)).toBe(false);
  });
});

describe('response binding', () => {
  it('commits only the active request with a matching echo', () => {
    const s = currentState();
    expect(s.status).toBe('CURRENT');
    expect(s.result?.words).toBe('v1');
    expect(s.activeRequestId).toBeNull();
  });

  it('discards a response whose transport id is not the active one', () => {
    const s0 = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    const s1 = reduce(s0, {
      type: 'REQUEST_STARTED',
      requestId: 'req-2',
      draftKey: KEY_A,
    });
    const s2 = reduce(s1, {
      type: 'RESPONSE',
      requestId: 'req-1',
      result: { symbol: 'NVDA', requestId: 'req-1' },
    });
    expect(s2).toBe(s1);
  });

  it('drops a payload that does not echo its own transport id', () => {
    const s0 = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    const s1 = reduce(
      s0,
      { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
      {
        type: 'RESPONSE',
        requestId: 'req-1',
        result: { symbol: 'NVDA', requestId: 'req-9' },
      },
    );
    expect(s1.result).toBeNull();
    expect(s1.activeRequestId).toBeNull();
  });

  it('refuses words generated for another market', () => {
    const s0 = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    const s1 = reduce(
      s0,
      { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
      {
        type: 'RESPONSE',
        requestId: 'req-1',
        result: { symbol: 'HOOD', requestId: 'req-1' },
      },
    );
    expect(s1.result).toBeNull();
  });

  it('refuses to commit under a draft the request was not issued for', () => {
    const s0 = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    // Request goes out for draft A; user edits to draft B mid-flight; the
    // DRAFT_CHANGED clears the slot, so even a same-id response cannot bind.
    const s1 = reduce(
      s0,
      { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
      { type: 'DRAFT_CHANGED', draftKey: KEY_B, valid: true },
      {
        type: 'RESPONSE',
        requestId: 'req-1',
        result: { symbol: 'NVDA', requestId: 'req-1' },
      },
    );
    expect(s1.result).toBeNull();
    // And it does not re-ask: the automatic run was spent when the request
    // went out, so the edited ticket rests at EMPTY behind an explicit action.
    expect(s1.status).toBe('EMPTY');
    expect(s1.initialized).toBe(true);
  });
});

describe('identity breaks', () => {
  it('symbol change resets everything instantly', () => {
    const s = reduce(currentState(), {
      type: 'SYMBOL_CHANGED',
      symbol: 'HOOD',
      draftKey: 'HOOD|LONG|MARKET|250.00|3|-',
      valid: true,
    });
    expect(s.symbol).toBe('HOOD');
    expect(s.result).toBeNull();
    expect(s.status).toBe('ANALYZING');
    expect(s.staleReasons).toEqual([]);
  });

  it('draft edit grades old words OUTDATED with ORDER_CHANGED and does not refetch', () => {
    const s = reduce(currentState(), {
      type: 'DRAFT_CHANGED',
      draftKey: KEY_B,
      valid: true,
    });
    expect(s.status).toBe('OUTDATED');
    expect(s.staleReasons).toEqual(['ORDER_CHANGED']);
    expect(s.result?.words).toBe('v1'); // visible, dimmed
    // Rewriting a ticket is not asking a question. The old words are graded
    // so nobody mistakes them for current, and the model call waits to be
    // asked for. Scrubbing a leverage slider used to buy one analysis per
    // pause; now it buys none.
    expect(wantsFetch(s)).toBe(false);
  });

  it('invalid draft goes EMPTY, never stale words posing as current', () => {
    const s = reduce(currentState(), {
      type: 'DRAFT_CHANGED',
      draftKey: KEY_B,
      valid: false,
    });
    expect(s.status).toBe('EMPTY');
    expect(s.result).toBeNull();
  });

  it('same draft key is a no-op with reference equality', () => {
    const s0 = currentState();
    const s1 = reduce(s0, { type: 'DRAFT_CHANGED', draftKey: KEY_A, valid: true });
    expect(s1).toBe(s0);
  });
});

describe('world-graded staleness (the freshness law, client side)', () => {
  it('world reasons grade CURRENT words OUTDATED without auto-fetching', () => {
    const s = reduce(currentState(), {
      type: 'WORLD_CHANGED',
      reasons: ['PRICE_DRIFT', 'SENTINEL_CHANGED'],
    });
    expect(s.status).toBe('OUTDATED');
    expect(s.staleReasons).toEqual(['PRICE_DRIFT', 'SENTINEL_CHANGED']);
    expect(s.result?.words).toBe('v1');
    expect(wantsFetch(s)).toBe(false); // regeneration is the user's choice
  });

  it('returns the same reference when nothing changed (no render churn)', () => {
    const s0 = reduce(currentState(), {
      type: 'WORLD_CHANGED',
      reasons: ['AGE_LIMIT'],
    });
    const s1 = reduce(s0, { type: 'WORLD_CHANGED', reasons: ['AGE_LIMIT'] });
    expect(s1).toBe(s0);
    const s2 = reduce(currentState(), { type: 'WORLD_CHANGED', reasons: [] });
    expect(s2.status).toBe('CURRENT');
  });

  it('recovers to CURRENT when the world matches the snapshot again', () => {
    const s0 = reduce(currentState(), {
      type: 'WORLD_CHANGED',
      reasons: ['PRICE_DRIFT'],
    });
    const s1 = reduce(s0, { type: 'WORLD_CHANGED', reasons: [] });
    expect(s1.status).toBe('CURRENT');
    expect(s1.staleReasons).toEqual([]);
  });

  it('preserves ORDER_CHANGED across world re-evaluations', () => {
    const s0 = reduce(currentState(), {
      type: 'DRAFT_CHANGED',
      draftKey: KEY_B,
      valid: true,
    });
    const s1 = reduce(s0, { type: 'WORLD_CHANGED', reasons: ['AGE_LIMIT'] });
    expect(s1.staleReasons).toEqual(['ORDER_CHANGED', 'AGE_LIMIT']);
    const s2 = reduce(s1, { type: 'WORLD_CHANGED', reasons: [] });
    expect(s2.staleReasons).toEqual(['ORDER_CHANGED']);
    expect(s2.status).toBe('OUTDATED');
  });

  it('does not grade words that do not exist', () => {
    const s0 = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    const s1 = reduce(s0, { type: 'WORLD_CHANGED', reasons: ['AGE_LIMIT'] });
    expect(s1).toBe(s0);
  });
});

describe('REFRESH (explicit regeneration, §7)', () => {
  it('rearms the fetch from world-OUTDATED, keeping old words visible', () => {
    const s0 = reduce(currentState(), {
      type: 'WORLD_CHANGED',
      reasons: ['AGE_LIMIT'],
    });
    const s1 = reduce(s0, { type: 'REFRESH' });
    expect(s1.status).toBe('ANALYZING');
    expect(s1.staleReasons).toEqual([]);
    expect(s1.result?.words).toBe('v1');
    expect(wantsFetch(s1)).toBe(true);
  });

  it('recovers from UNAVAILABLE', () => {
    const s0 = reduce(
      initialOrderIntelState<FakeResult>('NVDA', KEY_A, true),
      { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
      { type: 'REQUEST_FAILED', requestId: 'req-1', kind: 'RATE_LIMITED' },
    );
    expect(s0.status).toBe('UNAVAILABLE');
    expect(s0.unavailableKind).toBe('RATE_LIMITED');
    const s1 = reduce(s0, { type: 'REFRESH' });
    expect(s1.status).toBe('ANALYZING');
    expect(s1.unavailableKind).toBeNull();
    expect(wantsFetch(s1)).toBe(true);
  });

  it('no-ops while EMPTY or already ANALYZING', () => {
    const empty = initialOrderIntelState<FakeResult>('NVDA', KEY_A, false);
    expect(reduce(empty, { type: 'REFRESH' })).toBe(empty);
    const analyzing = initialOrderIntelState<FakeResult>('NVDA', KEY_A, true);
    expect(reduce(analyzing, { type: 'REFRESH' })).toBe(analyzing);
  });
});

describe('failures', () => {
  it('maps failure kinds and ignores stale failures', () => {
    const s0 = reduce(
      initialOrderIntelState<FakeResult>('NVDA', KEY_A, true),
      { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
    );
    const failed = reduce(s0, {
      type: 'REQUEST_FAILED',
      requestId: 'req-1',
      kind: 'ERROR',
    });
    expect(failed.status).toBe('UNAVAILABLE');
    expect(failed.unavailableKind).toBe('ERROR');

    const staleFail = reduce(s0, {
      type: 'REQUEST_FAILED',
      requestId: 'req-0',
      kind: 'ERROR',
    });
    expect(staleFail).toBe(s0);
  });

  it('treats ABORT as no news', () => {
    // Symbol flip aborts in flight; the reset already rewrote the state and
    // the late ABORT (delivered after SYMBOL_CHANGED) must not disturb it.
    const s0 = reduce(
      initialOrderIntelState<FakeResult>('NVDA', KEY_A, true),
      { type: 'REQUEST_STARTED', requestId: 'req-1', draftKey: KEY_A },
      {
        type: 'SYMBOL_CHANGED',
        symbol: 'HOOD',
        draftKey: 'HOOD|LONG|MARKET|250.00|3|-',
        valid: true,
      },
    );
    const s1 = reduce(s0, {
      type: 'REQUEST_FAILED',
      requestId: 'req-1',
      kind: 'ABORT',
    });
    expect(s1).toBe(s0);
    expect(s1.status).toBe('ANALYZING');
  });
});

describe('wantsFetch policy', () => {
  it('never fetches while a request is active', () => {
    const s = reduce(initialOrderIntelState<FakeResult>('NVDA', KEY_A, true), {
      type: 'REQUEST_STARTED',
      requestId: 'req-1',
      draftKey: KEY_A,
    });
    expect(wantsFetch(s)).toBe(false);
  });

  it('fetches for ANALYZING only: no kind of staleness buys a model call', () => {
    const world = reduce(currentState(), {
      type: 'WORLD_CHANGED',
      reasons: ['REGIME_CHANGED'],
    });
    expect(wantsFetch(world)).toBe(false);

    const order = reduce(currentState(), {
      type: 'DRAFT_CHANGED',
      draftKey: KEY_B,
      valid: true,
    });
    expect(wantsFetch(order)).toBe(false);

    // Both kinds of staleness leave by the same door, and only the user
    // opens it.
    expect(wantsFetch(reduce(world, { type: 'REFRESH' }))).toBe(true);
    expect(wantsFetch(reduce(order, { type: 'REFRESH' }))).toBe(true);
  });
});

// ─── the spending law ────────────────────────────────────────────────────────
//
// Intelligence costs money per call and attention per appearance. The rule is
// one automatic analysis per market per session, on first arrival; everything
// after that is the trader asking. These tests count calls rather than assert
// statuses, because the number of calls is the thing that must not grow.

describe('one automatic analysis per market per session', () => {
  const KEY_HOOD = draftKeyOf({
    symbol: 'HOOD',
    side: 'LONG',
    orderType: 'MARKET',
    collateral: 250,
    leverage: 3,
    limitPrice: null,
  });

  /**
   * The client boundary is the reducer plus wantsFetch: the provider's fetch
   * effect issues a request exactly when wantsFetch says so and never
   * otherwise, so driving the two together counts what a session spends.
   * This project's vitest runs in node with no DOM, so the effect wiring on
   * top is proven separately at the network level, by intercepting
   * POST /ai/order-intelligence in the browser test.
   */
  class Session {
    state: S;
    calls = 0;
    private n = 0;
    /** Mirrors the provider's per-symbol memory of committed words. */
    private seen = new Map<string, { result: FakeResult; draftKey: string }>();
    /** ...and its memory of which markets have already ASKED, answer or not. */
    private attempted = new Set<string>();
    /** A request issued and not yet answered: the seconds a real read takes. */
    private pending: { requestId: string; symbol: string; words: string } | null = null;

    constructor(
      symbol: string,
      draftKey: string,
      opts: { valid?: boolean; hold?: boolean } = {},
    ) {
      this.state = initialOrderIntelState<FakeResult>(symbol, draftKey, opts.valid ?? true);
      if (opts.hold === true) {
        // Arrive and ask, but leave the answer outstanding.
        this.pending = this.issue();
      } else {
        this.settle();
      }
    }

    private apply(...events: E[]): void {
      this.state = reduce(this.state, ...events);
    }

    /** One turn of the provider's fetch effect. */
    private issue(): { requestId: string; symbol: string; words: string } | null {
      if (!wantsFetch(this.state)) return null;
      this.n += 1;
      this.calls += 1;
      const req = {
        requestId: `req-${this.n}`,
        symbol: this.state.symbol,
        words: `v${this.n}`,
      };
      this.attempted.add(req.symbol);
      this.apply({
        type: 'REQUEST_STARTED',
        requestId: req.requestId,
        draftKey: this.state.draftKey,
      });
      return req;
    }

    /** Run the fetch effect to exhaustion, answering every request it issues. */
    private settle(): void {
      let guard = 0;
      let req = this.issue();
      while (req !== null) {
        if ((guard += 1) > 8) throw new Error('fetch loop: wantsFetch never settles');
        this.apply({ type: 'RESPONSE', requestId: req.requestId, result: req });
        req = this.issue();
      }
      if (this.state.status === 'CURRENT' && this.state.result) {
        this.seen.set(this.state.symbol, {
          result: this.state.result,
          draftKey: this.state.draftKey,
        });
      }
    }

    edit(draftKey: string, valid = true): this {
      this.apply({ type: 'DRAFT_CHANGED', draftKey, valid });
      // The provider aborts in-flight work on the spot; the fetch's catch
      // lands a moment later, after the machine has already moved on.
      const aborted = this.pending;
      this.pending = null;
      if (aborted !== null) {
        this.apply({ type: 'REQUEST_FAILED', requestId: aborted.requestId, kind: 'ABORT' });
      }
      this.settle();
      return this;
    }

    /** The outstanding read comes back a failure rather than words. */
    failPending(kind: 'ERROR' | 'RATE_LIMITED' = 'ERROR'): this {
      if (this.pending === null) throw new Error('no request in flight');
      this.apply({ type: 'REQUEST_FAILED', requestId: this.pending.requestId, kind });
      this.pending = null;
      this.settle();
      return this;
    }

    worldMoved(): this {
      this.apply({ type: 'WORLD_CHANGED', reasons: ['REGIME_CHANGED'] });
      this.settle();
      return this;
    }

    refresh(): this {
      this.apply({ type: 'REFRESH' });
      this.settle();
      return this;
    }

    switchTo(symbol: string, draftKey: string): this {
      const restore = this.seen.get(symbol);
      // A symbol change aborts whatever was in flight for the old market.
      this.pending = null;
      this.apply({
        type: 'SYMBOL_CHANGED',
        symbol,
        draftKey,
        valid: true,
        attempted: this.attempted.has(symbol),
        ...(restore ? { restore } : {}),
      });
      this.settle();
      return this;
    }
  }

  it('analyzes once on arrival, then not for edits or a moving world', () => {
    const s = new Session('NVDA', KEY_A);
    expect(s.calls).toBe(1);

    s.edit(KEY_B).worldMoved().edit(KEY_A).edit(KEY_B);
    expect(s.calls).toBe(1);

    // The words on screen are still the ones bought on arrival, and they say
    // so: graded, never silently passed off as a read of the current ticket.
    expect(s.state.result?.words).toBe('v1');
    expect(s.state.status).toBe('OUTDATED');
  });

  it('spends a call when the trader asks, and only then', () => {
    const s = new Session('NVDA', KEY_A).edit(KEY_B);
    expect(s.calls).toBe(1);

    s.refresh();
    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('CURRENT');
    expect(s.state.result?.words).toBe('v2');
  });

  it('does not buy a second analysis when a cleared ticket is retyped', () => {
    // The back door: an incomplete ticket drops the words, and completing it
    // again looks exactly like a first arrival to a machine that only checks
    // whether a result exists.
    const s = new Session('NVDA', KEY_A);
    s.edit(KEY_B, false);
    expect(s.state.status).toBe('EMPTY');
    expect(s.state.result).toBeNull();

    s.edit(KEY_B, true);
    expect(s.calls).toBe(1);
    expect(s.state.status).toBe('EMPTY');

    // EMPTY on an analyzable ticket is a real destination, so refresh has to
    // be able to leave it -- it is the only way back to having words.
    s.refresh();
    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('CURRENT');
  });

  it('an incomplete ticket on arrival still gets its one first run', () => {
    const s = new Session('NVDA', KEY_A, { valid: false });
    expect(s.calls).toBe(0);
    s.edit(KEY_A, true);
    expect(s.calls).toBe(1);
  });

  it('an edit while the first read is still loading does not buy another', () => {
    // The window that matters in practice: the first read takes seconds, and
    // the trader keeps scrubbing the ticket while it loads. The allowance has
    // to be spent when the question is ASKED -- gate it on the answer instead
    // and every edit inside that window is a fresh model call.
    const s = new Session('NVDA', KEY_A, { hold: true });
    expect(s.calls).toBe(1);

    s.edit(KEY_B).edit(KEY_A).edit(KEY_B);
    expect(s.calls).toBe(1);
    // Not UNAVAILABLE: an abort the trader caused by typing is not a failure
    // to report. Analyzable, unread, and one tap from words.
    expect(s.state.status).toBe('EMPTY');

    s.refresh();
    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('CURRENT');
  });

  it('a failed first read does not auto-retry on the next edit', () => {
    const s = new Session('NVDA', KEY_A, { hold: true }).failPending('ERROR');
    expect(s.calls).toBe(1);
    expect(s.state.status).toBe('UNAVAILABLE');

    // A desk that is down must not be re-asked once per keystroke.
    s.edit(KEY_B).edit(KEY_A);
    expect(s.calls).toBe(1);

    s.refresh();
    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('CURRENT');
  });

  it('a market whose first read never landed does not buy another on return', () => {
    // Arrive, ask, flip away before the answer, come back. There are no words
    // to restore -- but the call was already paid for, so returning rests at
    // EMPTY behind the explicit action instead of asking again.
    const s = new Session('NVDA', KEY_A, { hold: true });
    s.switchTo('HOOD', KEY_HOOD);
    expect(s.calls).toBe(2); // HOOD's own first run

    s.switchTo('NVDA', KEY_A);
    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('EMPTY');
    expect(s.state.result).toBeNull();

    s.refresh();
    expect(s.calls).toBe(3);
    expect(s.state.result?.words).toBe('v3');
  });

  it('returning to a market analyzed earlier this session costs nothing', () => {
    const s = new Session('NVDA', KEY_A);
    s.switchTo('HOOD', KEY_HOOD);
    expect(s.calls).toBe(2); // HOOD's own first run

    s.switchTo('NVDA', KEY_A);
    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('CURRENT');
    expect(s.state.result?.words).toBe('v1');

    // And back again: a trader comparing two markets pays twice, not once
    // per glance.
    s.switchTo('HOOD', KEY_HOOD).switchTo('NVDA', KEY_A);
    expect(s.calls).toBe(2);
  });

  it('grades restored words when the ticket moved on, instead of refetching', () => {
    const s = new Session('NVDA', KEY_A);
    s.switchTo('HOOD', KEY_HOOD);
    s.switchTo('NVDA', KEY_B); // returning with a different ticket

    expect(s.calls).toBe(2);
    expect(s.state.status).toBe('OUTDATED');
    expect(s.state.staleReasons).toEqual(['ORDER_CHANGED']);
    expect(s.state.result?.words).toBe('v1');
  });

  it('never restores another market\u2019s words', () => {
    // The provider keys its memory by symbol, but the reducer must not trust
    // that: contamination across markets stays structurally impossible.
    const s = reduce(currentState(), {
      type: 'SYMBOL_CHANGED',
      symbol: 'HOOD',
      draftKey: KEY_A,
      valid: true,
      restore: {
        result: { symbol: 'NVDA', requestId: 'req-1', words: 'v1' },
        draftKey: KEY_A,
      },
    });
    expect(s.result).toBeNull();
    expect(s.status).toBe('ANALYZING');
  });
});
