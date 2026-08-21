import { describe, expect, it } from 'vitest';
import {
  groupMarkets,
  isPriceChangeColored,
  isReferenceOnly,
  marketChip,
  resolveTradeSymbol,
  tradableMarkets,
  unlistedRedirectMessage,
} from './market-listing';

/**
 * The app showed nine markets against a five-market deployment and labelled
 * the four it cannot trade PAUSED. These pin the rule that fixed it, including
 * the case that is easy to get backwards.
 */
describe('isReferenceOnly', () => {
  it('is true only when the deployment says the market is not carried', () => {
    expect(isReferenceOnly({ chainListed: false })).toBe(true);
    expect(isReferenceOnly({ chainListed: true })).toBe(false);
  });

  it('treats a response without the field as listed, never as reference only', () => {
    // A cached response from before the field existed, or an older API during
    // a rolling deploy, must not relabel every real market NOT LISTED. That
    // would be a false statement about the venue shown to every trader at
    // once. Execution stays gated on canOpen and on the contract itself, so
    // the pessimistic reading buys no safety and costs the truth.
    expect(isReferenceOnly({})).toBe(false);
    expect(isReferenceOnly({ chainListed: undefined })).toBe(false);
  });
});

// ─── marketChip ──────────────────────────────────────────────────────────────
//
// The chip a market row shows is the first visible signal the trader gets about
// whether a symbol is actionable. Getting the precedence wrong in either
// direction is a real mistake:
//
//   chainListed: false → PAUSED  claims the market exists here and is resting.
//                                It does not exist here.
//   chainListed: true, !canOpen → NOT_LISTED  hides the real state and
//                                              misidentifies the venue.
//
// These tests pin the precedence order for all four outcomes.

describe('marketChip', () => {
  it('shows NOT_LISTED for a reference-only market regardless of engine state', () => {
    // The engine keeps pricing these symbols (listingStatus: ACTIVE, state:
    // ACTIVE). The chip must reflect the deployment fact, not the engine fact.
    expect(
      marketChip({ chainListed: false, state: 'ACTIVE', canOpen: true }),
    ).toBe('NOT_LISTED');

    // canOpen: false on a reference-only market must still show NOT_LISTED,
    // not PAUSED. PAUSED implies the market is listed and resting.
    expect(
      marketChip({ chainListed: false, state: 'ACTIVE', canOpen: false }),
    ).toBe('NOT_LISTED');

    // HALTED engine state also loses to NOT_LISTED.
    expect(
      marketChip({ chainListed: false, state: 'HALTED', canOpen: false }),
    ).toBe('NOT_LISTED');
  });

  it('shows HALTED for a listed market whose engine state is HALTED', () => {
    expect(
      marketChip({ chainListed: true, state: 'HALTED', canOpen: false }),
    ).toBe('HALTED');
  });

  it('shows PAUSED for a listed market where new exposure is blocked by the risk policy', () => {
    // This is the state that was incorrectly shown on reference-only symbols
    // before the fix. It is a legitimate state for chain-listed markets.
    expect(
      marketChip({ chainListed: true, state: 'ACTIVE', canOpen: false }),
    ).toBe('PAUSED');
  });

  it('shows no chip for a fully tradable listed market', () => {
    expect(
      marketChip({ chainListed: true, state: 'ACTIVE', canOpen: true }),
    ).toBeNull();
  });

  it('treats a stale payload (no chainListed field) as listed, with no NOT_LISTED chip', () => {
    // A rolling deploy must not relabel every in-flight market NOT LISTED.
    expect(
      marketChip({ chainListed: undefined as unknown as boolean, state: 'ACTIVE', canOpen: true }),
    ).toBeNull();

    // Even a paused stale-payload market shows PAUSED, never NOT_LISTED.
    expect(
      marketChip({ chainListed: undefined as unknown as boolean, state: 'ACTIVE', canOpen: false }),
    ).toBe('PAUSED');
  });
});

// ─── groupMarkets ─────────────────────────────────────────────────────────────
//
// The markets list and the picker sheet both split the flat API response into
// two sections: listed markets first, then a labelled "Reference only" block.
// A reference-only market MUST NOT appear in the listed section, or a trader
// tapping a seemingly-normal row lands on a market with disabled buttons and
// no explanation.

describe('groupMarkets', () => {
  const listed1 = { symbol: 'NVDA', chainListed: true as const };
  const listed2 = { symbol: 'AAPL', chainListed: true as const };
  const refOnly = { symbol: 'MSFT', chainListed: false as const };
  const stale   = { symbol: 'GOOG' }; // no chainListed field

  it('puts chainListed: false markets into referenceOnly, not listed', () => {
    const { listed, referenceOnly } = groupMarkets([listed1, refOnly, listed2]);

    expect(listed.map((m) => m.symbol)).toEqual(['NVDA', 'AAPL']);
    expect(referenceOnly.map((m) => m.symbol)).toEqual(['MSFT']);
  });

  it('puts the opposite (listed) market into listed, not referenceOnly', () => {
    const { listed, referenceOnly } = groupMarkets([listed1, listed2]);

    expect(listed).toHaveLength(2);
    expect(referenceOnly).toHaveLength(0);
  });

  it('treats a stale payload with no chainListed field as listed', () => {
    // During a rolling deploy the old response shape has no chainListed.
    // Every market must still appear under the listed section.
    const { listed, referenceOnly } = groupMarkets([listed1, stale]);

    expect(listed.map((m) => m.symbol)).toContain('GOOG');
    expect(referenceOnly).toHaveLength(0);
  });

  it('produces an empty referenceOnly section when all markets are listed', () => {
    const { referenceOnly } = groupMarkets([listed1, listed2]);
    expect(referenceOnly).toHaveLength(0);
  });

  it('handles an empty list without throwing', () => {
    const { listed, referenceOnly } = groupMarkets([]);
    expect(listed).toHaveLength(0);
    expect(referenceOnly).toHaveLength(0);
  });
});

// ─── isPriceChangeColored ────────────────────────────────────────────────────
//
// Reference-only symbols carry a real price but must not visually read as
// markets the trader can act on. Showing a red or green 24h change beside a
// NOT LISTED chip would imply there is something to trade. The change is
// rendered muted (text-muted-foreground) instead.

describe('isPriceChangeColored', () => {
  it('returns false for a reference-only market, so price change must be muted', () => {
    expect(isPriceChangeColored({ chainListed: false })).toBe(false);
  });

  it('returns true for a chain-listed market, so price change carries gain/loss colour', () => {
    expect(isPriceChangeColored({ chainListed: true })).toBe(true);
  });

  it('returns true for a stale payload, so nothing is muted during a rolling deploy', () => {
    expect(isPriceChangeColored({})).toBe(true);
    expect(isPriceChangeColored({ chainListed: undefined })).toBe(true);
  });
});

// ─── tradableMarkets ─────────────────────────────────────────────────────────
//
// The Trade terminal used to offer every symbol the engine prices and disable
// the ones the clearing house does not carry. A disabled ticket is still a
// claim that the market exists here, so the terminal now offers only what can
// be traded. This filter is the single seam every Trade surface goes through;
// the tests below pin its behaviour, never the deployment's contents, because
// which symbols are listed is the contract's business and changes without the
// client being rebuilt.

describe('tradableMarkets', () => {
  const listed = { symbol: 'AAA', chainListed: true as const };
  const refOnly = { symbol: 'BBB', chainListed: false as const };
  const stale = { symbol: 'CCC' };

  it('keeps only the markets the clearing house carries, in order', () => {
    expect(tradableMarkets([listed, refOnly, stale]).map((m) => m.symbol)).toEqual([
      'AAA',
      'CCC',
    ]);
  });

  it('keeps a stale payload with no chainListed field', () => {
    // Same rolling-deploy rule as everywhere else: unknown is not a denial,
    // and emptying the switcher mid-deploy would be worse than either answer.
    expect(tradableMarkets([stale])).toHaveLength(1);
  });

  it('handles an empty list without throwing', () => {
    expect(tradableMarkets([])).toEqual([]);
  });
});

// ─── resolveTradeSymbol ──────────────────────────────────────────────────────
//
// /trade/:symbol is a public URL: it can name a market that was delisted, was
// never listed, or does not exist at all. It must never render a ticket for
// one, in active OR disabled form, and it must never send the reader to
// another symbol that has the same problem.

describe('resolveTradeSymbol', () => {
  const first = { symbol: 'AAA', chainListed: true as const };
  const second = { symbol: 'BBB', chainListed: true as const };
  const refOnly = { symbol: 'ZZZ', chainListed: false as const };

  it('decides nothing while the list is empty', () => {
    // A symbol is only unknown once there is something to be unknown against.
    // Redirecting during the loading window would bounce every deep link.
    expect(resolveTradeSymbol([], 'AAA')).toEqual({ kind: 'PENDING' });
  });

  it('leaves a listed symbol where it is', () => {
    expect(resolveTradeSymbol([first, second, refOnly], 'BBB')).toEqual({ kind: 'OK' });
  });

  it('sends a reference-only symbol to a market that can be traded', () => {
    expect(resolveTradeSymbol([first, second, refOnly], 'ZZZ')).toEqual({
      kind: 'REDIRECT',
      to: '/trade/AAA',
      requested: 'ZZZ',
      reason: 'REFERENCE_ONLY',
    });
  });

  it('sends an unknown symbol to a market that can be traded', () => {
    expect(resolveTradeSymbol([first, refOnly], 'NOPE')).toEqual({
      kind: 'REDIRECT',
      to: '/trade/AAA',
      requested: 'NOPE',
      reason: 'UNKNOWN',
    });
  });

  it('falls back to the markets list when nothing at all is tradable', () => {
    // Redirecting to another unlisted symbol would loop forever, and there is
    // no honest ticket to show, so the reader goes somewhere that can explain
    // itself.
    expect(resolveTradeSymbol([refOnly], 'NOPE')).toEqual({
      kind: 'REDIRECT',
      to: '/markets',
      requested: 'NOPE',
      reason: 'UNKNOWN',
    });
  });

  it('cannot loop: the target of a redirect always resolves OK', () => {
    const markets = [refOnly, second, first];
    const r = resolveTradeSymbol(markets, 'ZZZ');
    expect(r.kind).toBe('REDIRECT');
    if (r.kind !== 'REDIRECT') return;
    expect(resolveTradeSymbol(markets, r.to.replace('/trade/', ''))).toEqual({
      kind: 'OK',
    });
  });

  it('keeps a stale payload tradable during a rolling deploy', () => {
    expect(resolveTradeSymbol([{ symbol: 'AAA' }], 'AAA')).toEqual({ kind: 'OK' });
  });
});

describe('unlistedRedirectMessage', () => {
  it('names the symbol, the venue fact and where the reader landed', () => {
    const m = unlistedRedirectMessage('MSFT', 'REFERENCE_ONLY', 'NVDA');
    expect(m).toContain('MSFT');
    expect(m).toContain('reference only');
    expect(m).toContain('NVDA');
  });

  it('does not call an unknown symbol a reference market', () => {
    const m = unlistedRedirectMessage('ZZZZ', 'UNKNOWN', 'NVDA');
    expect(m).toContain('ZZZZ');
    expect(m).not.toContain('reference only');
    expect(m).toMatch(/not a market/i);
  });

  it('says where it went when there is no market to land on', () => {
    const m = unlistedRedirectMessage('MSFT', 'REFERENCE_ONLY', null);
    expect(m).toMatch(/markets list/i);
  });

  it('never claims the symbol can be traded here', () => {
    for (const reason of ['REFERENCE_ONLY', 'UNKNOWN'] as const) {
      const m = unlistedRedirectMessage('MSFT', reason, 'NVDA');
      expect(m).not.toMatch(/tradable here|you can trade MSFT/i);
    }
  });
});
