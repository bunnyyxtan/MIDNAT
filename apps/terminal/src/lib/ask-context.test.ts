/**
 * Ask thread identity (V3 closure §33-§34).
 *
 * A thread key is a promise: "ask again under the same conditions and you
 * are still in the same conversation." These tests pin the two ways that
 * promise can quietly break -- a key that changes when it should not, and a
 * key that stays the same when it must not (leaking one wallet's answers
 * into another's).
 */
import { describe, expect, it } from 'vitest';
import { contextKeyOf, isAddressBoundKey, type AskContext } from './ask-context';

const WALLET = '0xAbC0000000000000000000000000000000000001';

describe('contextKeyOf', () => {
  it('keeps MARKET threads off the wallet so connect/disconnect does not reset them', () => {
    const anon: AskContext = { type: 'MARKET', symbol: 'NVDA' };
    const connected: AskContext = { type: 'MARKET', symbol: 'NVDA', address: WALLET };
    expect(contextKeyOf(anon)).toBe(contextKeyOf(connected));
    expect(isAddressBoundKey(contextKeyOf(connected))).toBe(false);
  });

  it('separates MARKET threads by symbol', () => {
    expect(contextKeyOf({ type: 'MARKET', symbol: 'NVDA' })).not.toBe(
      contextKeyOf({ type: 'MARKET', symbol: 'TSLA' }),
    );
  });

  it('binds POSITION and PORTFOLIO threads to the wallet', () => {
    expect(isAddressBoundKey(contextKeyOf({ type: 'POSITION', address: WALLET, positionId: 7 }))).toBe(
      true,
    );
    expect(isAddressBoundKey(contextKeyOf({ type: 'PORTFOLIO', address: WALLET }))).toBe(true);
  });

  it('never lets one wallet read another wallet position thread', () => {
    const a = contextKeyOf({ type: 'POSITION', address: WALLET, positionId: 7 });
    const b = contextKeyOf({
      type: 'POSITION',
      address: '0xDeF0000000000000000000000000000000000002',
      positionId: 7,
    });
    expect(a).not.toBe(b);
  });

  it('is case-insensitive about the wallet address', () => {
    expect(contextKeyOf({ type: 'POSITION', address: WALLET, positionId: 7 })).toBe(
      contextKeyOf({ type: 'POSITION', address: WALLET.toLowerCase(), positionId: 7 }),
    );
  });

  /**
   * The regression this file exists for: a position can close or liquidate
   * while its Inspector is open. The pages read `symbol` off the LIVE
   * position, so it goes undefined at that moment. If the key depended on
   * it, the thread would silently become a different thread and the user's
   * answers would vanish from under the "this position is closed" message.
   */
  it('holds a POSITION thread together when the live position disappears', () => {
    const live: AskContext = {
      type: 'POSITION',
      symbol: 'NVDA',
      address: WALLET,
      positionId: 42,
      contextNote: 'Long 3x',
    };
    const gone: AskContext = { type: 'POSITION', address: WALLET, positionId: 42 };
    expect(contextKeyOf(gone)).toBe(contextKeyOf(live));
  });

  it('still separates two positions in the same market', () => {
    const one: AskContext = { type: 'POSITION', address: WALLET, positionId: 42 };
    const two: AskContext = { type: 'POSITION', address: WALLET, positionId: 43 };
    expect(contextKeyOf(one)).not.toBe(contextKeyOf(two));
  });

  it('does not fold an unidentified POSITION into an identified one', () => {
    const identified = contextKeyOf({ type: 'POSITION', address: WALLET, positionId: 42 });
    const unidentified = contextKeyOf({ type: 'POSITION', address: WALLET });
    expect(identified).not.toBe(unidentified);
  });

  /**
   * §33: editing the ticket must not wipe the ORDER conversation, so the
   * draft rides along in the context but stays out of its identity.
   */
  it('ignores the order draft and the context note', () => {
    const base: AskContext = { type: 'ORDER', symbol: 'NVDA' };
    const withDraft: AskContext = {
      ...base,
      orderDraft: { side: 'LONG', leverage: 5, collateralUsd: 250 },
      contextNote: 'Long 5x $250',
    };
    expect(contextKeyOf(withDraft)).toBe(contextKeyOf(base));
  });
});
