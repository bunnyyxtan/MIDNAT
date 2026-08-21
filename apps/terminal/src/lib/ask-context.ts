/**
 * Ask MIDNAT context identity + suggested questions (V3 closure §26-§27,
 * §31). The context key is the immutable identity a thread is bound to:
 * everything that changes the MEANING of an answer is in the key, and
 * nothing else. Notably the ORDER key excludes the draft -- editing
 * leverage must not wipe the conversation (§33); instead each turn carries
 * a contextNote stamp of the draft it described.
 */
import type { AskOrderDraft } from '@midnat/api-client-react';

import type { AskMode } from '@midnat/desk-chips';

export type { AskMode };

export interface AskContext {
  type: AskMode;
  symbol?: string;
  /** Wallet address; only POSITION and PORTFOLIO threads bind to it (§34). */
  address?: string;
  positionId?: number;
  /** Current draft, sent with ORDER questions; NOT part of the key. */
  orderDraft?: AskOrderDraft;
  /** Human stamp of the sub-context at ask time, e.g. "Long 3x $250". */
  contextNote?: string;
}

/**
 * `type|symbol|address|positionId` with '-' for unbound parts. Address is
 * folded in only for account-scoped modes so a MARKET thread survives
 * connect/disconnect, while POSITION/PORTFOLIO threads can never leak
 * across wallets.
 *
 * A POSITION thread deliberately drops the symbol: a position id already
 * identifies the subject completely, and the symbol is read off the LIVE
 * position, which disappears the moment the position closes or liquidates.
 * Keying on it would rename the thread at exactly the moment the user most
 * wants to re-read what they were told.
 */
export function contextKeyOf(ctx: AskContext): string {
  const accountScoped = ctx.type === 'POSITION' || ctx.type === 'PORTFOLIO';
  const addr = accountScoped ? (ctx.address?.toLowerCase() ?? '-') : '-';
  const pos = ctx.type === 'POSITION' && ctx.positionId !== undefined ? String(ctx.positionId) : '-';
  const sym = ctx.type === 'POSITION' ? '-' : (ctx.symbol ?? '-');
  return `${ctx.type}|${sym}|${addr}|${pos}`;
}

/** True when the thread key is bound to a wallet (evicted on account switch). */
export function isAddressBoundKey(key: string): boolean {
  return key.split('|')[2] !== '-';
}

/**
 * The chips themselves live in @midnat/desk-chips: the desk has to pin
 * every label it can be asked, and a list that only existed in this artifact
 * could drift out from under it. Re-exported so callers keep one import.
 */
export type { AskSuggestion } from '@midnat/desk-chips';
export { suggestionsFor } from '@midnat/desk-chips';
