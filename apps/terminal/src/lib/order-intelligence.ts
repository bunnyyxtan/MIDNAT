/**
 * Order intelligence lifecycle machine (Intelligence V2 §33-§38, V3 closure
 * §3-§8).
 *
 * A pure reducer -- no timers, no fetch, no React -- so every race the
 * terminal can hit (late responses, rapid symbol flips, edits mid-flight)
 * is testable as plain data. The provider in use-order-intelligence.tsx
 * owns the wall clock and the network; this file owns the truth rules:
 *
 * - Words are bound to (symbol, draftKey). A response may only commit when
 *   its requestId is the active one, the draft it was asked about is still
 *   the draft on screen, the payload echoes that same requestId back, and
 *   the payload names the same market.
 * - A symbol change is an identity break: everything clears, instantly.
 *   Cross-market contamination is structurally impossible, not merely
 *   unlikely.
 * - Model-backed words are generated ONCE per market per session, on first
 *   arrival. The allowance is spent when that request is ISSUED, not when it
 *   comes back: a first run edited over mid-flight, aborted by a symbol flip
 *   or failed outright has still been paid for, so the market rests at EMPTY
 *   (or UNAVAILABLE) behind an explicit action instead of quietly buying
 *   another. Once `initialized`, no automatic path spends a model call for
 *   that market -- not a draft edit, not a poll, not a return visit. Every
 *   later generation is the user asking.
 * - A draft change grades the old words OUTDATED with reason ORDER_CHANGED
 *   (visible but dimmed) and stops there. Rewriting the ticket does not spend
 *   a model call however material the change is: LONG to SHORT, 1x to 10x and
 *   $10 to $500 are all the same rule, because the trader scrubbing a slider
 *   is not asking a question yet. Invalid drafts go EMPTY, never stale words
 *   posing as current.
 * - The WORLD moving (age past the server's wall, mark drift beyond the
 *   snapshot threshold, reference/quality/sentinel/session/policy flips)
 *   grades words OUTDATED with the named reasons -- but does NOT auto-spend
 *   a model call. Regeneration is the user's choice via REFRESH (V3 closure
 *   §7): a new requestId and a new snapshot, never a mutation of the old.
 * - Failures surface as UNAVAILABLE with the reason kind; recovery happens
 *   on the next draft change, symbol change, or explicit REFRESH -- never
 *   by silent auto-retry.
 */
import {
  sameReasons,
  type FreshnessReason,
} from '@/lib/intelligence-freshness';

export type OrderIntelStatus =
  | 'EMPTY'
  | 'ANALYZING'
  | 'CURRENT'
  | 'OUTDATED'
  | 'UNAVAILABLE';

export type OrderIntelFailureKind = 'ABORT' | 'RATE_LIMITED' | 'ERROR';
export type OrderIntelUnavailableKind = Exclude<OrderIntelFailureKind, 'ABORT'>;

export interface OrderIntelState<R extends { symbol: string; requestId: string }> {
  /** The market whose ticket this machine describes. */
  symbol: string;
  /** Identity of the draft currently on screen (see draftKeyOf). */
  draftKey: string;
  /** Whether that draft is complete enough to analyze. */
  valid: boolean;
  status: OrderIntelStatus;
  result: R | null;
  /** Why the displayed words are OUTDATED; [] otherwise. ORDER_CHANGED is
   * set by DRAFT_CHANGED, everything else arrives via WORLD_CHANGED. */
  staleReasons: FreshnessReason[];
  /** requestId of the in-flight request, null when idle. */
  activeRequestId: string | null;
  /** The draftKey the active request was issued for; commit requires it to still match. */
  activeRequestDraftKey: string | null;
  /** Why the machine is UNAVAILABLE, null otherwise. */
  unavailableKind: OrderIntelUnavailableKind | null;
  /**
   * Whether this market has already produced an analysis in this session.
   * Set by the first successful response (or by restoring one on a return
   * visit) and never cleared while the machine stays on that symbol. It is
   * the single gate on automatic generation: false allows exactly one first
   * run, true means every further generation is an explicit request.
   */
  initialized: boolean;
}

export type OrderIntelEvent<R extends { symbol: string; requestId: string }> =
  | {
      type: 'SYMBOL_CHANGED';
      symbol: string;
      draftKey: string;
      valid: boolean;
      /**
       * Words already written for the market being switched TO, earlier in
       * this session. Present only for a market the trader has been on
       * before; restoring them is what stops a round trip between two
       * markets from buying the same analysis twice.
       */
      restore?: { result: R; draftKey: string };
      /**
       * True when this market already issued its automatic first run earlier
       * in the session, whatever became of it (answered, aborted by a symbol
       * flip, failed). Without it, a market whose first run never produced
       * words would buy a fresh one on every return visit.
       */
      attempted?: boolean;
    }
  | { type: 'DRAFT_CHANGED'; draftKey: string; valid: boolean }
  | { type: 'WORLD_CHANGED'; reasons: FreshnessReason[] }
  | { type: 'REFRESH' }
  | { type: 'REQUEST_STARTED'; requestId: string; draftKey: string }
  | { type: 'RESPONSE'; requestId: string; result: R }
  | { type: 'REQUEST_FAILED'; requestId: string; kind: OrderIntelFailureKind };

export function initialOrderIntelState<R extends { symbol: string; requestId: string }>(
  symbol: string,
  draftKey: string,
  valid: boolean,
): OrderIntelState<R> {
  return {
    symbol,
    draftKey,
    valid,
    status: valid ? 'ANALYZING' : 'EMPTY',
    result: null,
    staleReasons: [],
    activeRequestId: null,
    activeRequestDraftKey: null,
    unavailableKind: null,
    initialized: false,
  };
}

/**
 * True when the provider's fetch effect should issue a request.
 *
 * ANALYZING is the only answer, and there are exactly two ways to reach it:
 * the first arrival at a market that has never been analyzed this session,
 * and the user pressing refresh. Everything else -- a rewritten ticket, a
 * mark that moved, a poll, a session flip -- surfaces as a named OUTDATED
 * reason next to the words it affects and waits to be asked.
 */
export function wantsFetch<R extends { symbol: string; requestId: string }>(
  state: OrderIntelState<R>,
): boolean {
  if (state.activeRequestId !== null) return false;
  return state.status === 'ANALYZING';
}

export function orderIntelReduce<R extends { symbol: string; requestId: string }>(
  state: OrderIntelState<R>,
  event: OrderIntelEvent<R>,
): OrderIntelState<R> {
  switch (event.type) {
    case 'SYMBOL_CHANGED': {
      // Hard identity break: nothing generated for another market survives,
      // not even dimmed. The provider aborts the in-flight request alongside.
      const base = initialOrderIntelState<R>(event.symbol, event.draftKey, event.valid);
      const restored = event.restore;
      // Words written for a DIFFERENT market can never be restored here: the
      // payload has to name the market being switched to. Cross-market
      // contamination stays structurally impossible, not merely unlikely.
      if (!restored || !event.valid || restored.result.symbol !== event.symbol) {
        // Nothing to show. A market that already spent its automatic run and
        // has no words to show for it (aborted, failed) does not get a second
        // one for coming back: it rests at EMPTY, where the explicit Analyze
        // action lives.
        if (event.attempted !== true) return base;
        return {
          ...base,
          status: base.status === 'ANALYZING' ? 'EMPTY' : base.status,
          initialized: true,
        };
      }
      // A market analyzed earlier in this session shows what it already said
      // instead of buying it again. The words are only CURRENT while the
      // ticket still matches the one they describe, and the provider's 1s
      // world tick re-grades them for age and drift on the next frame.
      const sameDraft = restored.draftKey === event.draftKey;
      return {
        ...base,
        status: sameDraft ? 'CURRENT' : 'OUTDATED',
        result: restored.result,
        staleReasons: sameDraft ? [] : ['ORDER_CHANGED'],
        initialized: true,
      };
    }

    case 'DRAFT_CHANGED': {
      if (event.draftKey === state.draftKey && event.valid === state.valid) {
        return state;
      }
      if (!event.valid) {
        // Incomplete drafts get silence, never leftover words.
        return {
          ...state,
          draftKey: event.draftKey,
          valid: false,
          status: 'EMPTY',
          result: null,
          staleReasons: [],
          activeRequestId: null,
          activeRequestDraftKey: null,
          unavailableKind: null,
        };
      }
      // Old words stay visible but graded OUTDATED (reason: the order
      // changed). Nothing is fetched: the trader edited a ticket, which is
      // not the same as asking a question.
      //
      // With no words to grade, the machine analyzes only if this market has
      // never been analyzed this session -- the one automatic first run. Once
      // initialized, a ticket that becomes analyzable again (a size cleared
      // and retyped) rests at EMPTY with an explicit action, rather than
      // quietly buying a second analysis through the back door.
      return {
        ...state,
        draftKey: event.draftKey,
        valid: true,
        status: state.result ? 'OUTDATED' : state.initialized ? 'EMPTY' : 'ANALYZING',
        staleReasons: state.result ? ['ORDER_CHANGED'] : [],
        activeRequestId: null,
        activeRequestDraftKey: null,
        unavailableKind: null,
      };
    }

    case 'WORLD_CHANGED': {
      // The world (age, drift, conditions) only grades words that exist and
      // are gradable. ORDER_CHANGED is identity-based and owned by
      // DRAFT_CHANGED; it survives every world re-evaluation until a new
      // response or refresh replaces the words.
      if (!state.result) return state;
      if (state.status !== 'CURRENT' && state.status !== 'OUTDATED') return state;
      const orderChanged = state.staleReasons.includes('ORDER_CHANGED');
      const next: FreshnessReason[] = orderChanged
        ? ['ORDER_CHANGED', ...event.reasons]
        : event.reasons;
      const nextStatus: OrderIntelStatus = next.length > 0 ? 'OUTDATED' : 'CURRENT';
      if (nextStatus === state.status && sameReasons(next, state.staleReasons)) {
        return state; // reference equality: no render churn from the 1s tick
      }
      return { ...state, status: nextStatus, staleReasons: next };
    }

    case 'REFRESH': {
      // Explicit user action (V3 closure §7): new request, new snapshot.
      // Old words stay visible, dimmed, while the replacement is written.
      // This is also the ONLY way an initialized market analyzes again, so
      // it has to work from EMPTY -- an analyzable ticket with no words is
      // exactly the state the user is trying to leave. An incomplete ticket
      // still has nothing to ask about.
      if (!state.valid) return state;
      if (state.status === 'ANALYZING') return state;
      return {
        ...state,
        status: 'ANALYZING',
        staleReasons: [],
        activeRequestId: null,
        activeRequestDraftKey: null,
        unavailableKind: null,
      };
    }

    case 'REQUEST_STARTED': {
      // A request may only start for the draft the machine currently holds.
      if (event.draftKey !== state.draftKey || !state.valid) return state;
      return {
        ...state,
        // The automatic first run is spent HERE, at issue -- not on success.
        // An edit that lands while the first read is still loading must find
        // the door already closed, or a trader who touches the ticket during
        // those few seconds pays for a model call per edit: the exact defect
        // this machine exists to prevent.
        initialized: true,
        activeRequestId: event.requestId,
        activeRequestDraftKey: event.draftKey,
      };
    }

    case 'RESPONSE': {
      // Late or superseded responses are discarded wholesale.
      if (event.requestId !== state.activeRequestId) return state;
      if (
        state.activeRequestDraftKey !== state.draftKey ||
        event.result.symbol !== state.symbol ||
        // The server echoes the client-generated requestId inside the payload;
        // a body that does not echo the id it was fetched under (cache, proxy,
        // replay) is not an answer to this question.
        event.result.requestId !== event.requestId
      ) {
        // Identity mismatch on an otherwise-active request: drop the words
        // and free the slot so the machine can re-request for the real draft.
        return { ...state, activeRequestId: null, activeRequestDraftKey: null };
      }
      return {
        ...state,
        status: 'CURRENT',
        result: event.result,
        staleReasons: [],
        activeRequestId: null,
        activeRequestDraftKey: null,
        unavailableKind: null,
        // Already true (the door closed when this request was issued); held
        // here so a restored result is initialized on its own terms too.
        initialized: true,
      };
    }

    case 'REQUEST_FAILED': {
      // Failures of requests that are no longer active mean the world has
      // already moved on; they carry no information about the current draft.
      if (event.requestId !== state.activeRequestId) return state;
      if (event.kind === 'ABORT') {
        // The superseding event (symbol/draft change) already rewrote state.
        return state;
      }
      return {
        ...state,
        status: 'UNAVAILABLE',
        result: null,
        staleReasons: [],
        activeRequestId: null,
        activeRequestDraftKey: null,
        unavailableKind: event.kind,
      };
    }
  }
}

/**
 * Identity of an analyzable draft. Two drafts with the same key are the
 * same question; collateral and limit are pinned to cents. Market
 * conditions are deliberately NOT part of the key (V3 closure §5-§7):
 * a sentinel or regime flip no longer silently re-spends a model call --
 * it surfaces as a named OUTDATED reason via WORLD_CHANGED, and the user
 * decides whether to refresh.
 */
export function draftKeyOf(input: {
  symbol: string;
  side: string;
  orderType: string;
  collateral: number;
  leverage: number;
  limitPrice: number | null;
}): string {
  const col = Number.isFinite(input.collateral) ? input.collateral.toFixed(2) : '-';
  const lim =
    input.limitPrice !== null && Number.isFinite(input.limitPrice)
      ? input.limitPrice.toFixed(2)
      : '-';
  return [
    input.symbol,
    input.side,
    input.orderType,
    col,
    String(input.leverage),
    lim,
  ].join('|');
}
