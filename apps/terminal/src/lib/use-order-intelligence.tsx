/**
 * Order intelligence provider (Intelligence V2 §33-§38, V3 closure §3-§8).
 * Owns the impure half of the lifecycle: the debounce clock, the
 * AbortController, the POST to /ai/order-intelligence, and the 1s world
 * re-evaluation against the snapshot's own freshness law. All truth rules
 * (what may commit, what clears, what goes stale) live in the pure machine
 * in order-intelligence.ts; the staleness comparisons themselves live in
 * intelligence-freshness.ts and mirror the server verbatim.
 *
 * Mounted once per trade page, above BOTH the desktop ticket aside and the
 * mobile trade sheet, so one machine serves whichever surface is visible.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import {
  createOrderIntelligence,
  type AskOrderDraft,
  type Market,
  type OrderIntelligence,
  type SentinelState,
} from '@midnat/api-client-react';
import {
  worldFreshnessReasons,
  type LiveWorld,
} from '@/lib/intelligence-freshness';
import {
  draftKeyOf,
  initialOrderIntelState,
  orderIntelReduce,
  wantsFetch,
  type OrderIntelEvent,
  type OrderIntelState,
} from '@/lib/order-intelligence';
import { parseTicketDraft, type TicketDraft } from '@/lib/ticket-draft';

/** Editing pause before the machine asks the desk (directive §36). */
const DEBOUNCE_MS = 400;

interface OrderIntelContextValue {
  state: OrderIntelState<OrderIntelligence>;
  /** Opens the Intelligence Inspector on the ORDER tab. */
  inspectOrder: (opts?: { focusComposer?: boolean }) => void;
  /** Explicit regeneration (V3 §7): new requestId, new snapshot. */
  refresh: () => void;
  /**
   * The live ticket draft in Ask's wire shape (§26), or null while the
   * ticket is incomplete. Ask sends it with every ORDER question so the
   * answer describes the order the user is actually looking at.
   */
  askDraft: AskOrderDraft | null;
}

const OrderIntelContext = createContext<OrderIntelContextValue | null>(null);

/** Null-safe: surfaces outside the provider simply render nothing. */
export function useOrderIntel(): OrderIntelContextValue | null {
  return useContext(OrderIntelContext);
}

export function OrderIntelProvider({
  symbol,
  market,
  sentinel,
  draft,
  onInspectOrder,
  children,
}: {
  symbol: string;
  market: Market | undefined;
  sentinel: SentinelState | undefined;
  draft: TicketDraft;
  onInspectOrder: (opts?: { focusComposer?: boolean }) => void;
  children: ReactNode;
}) {
  const parsed = parseTicketDraft(draft);
  const draftKey = draftKeyOf({
    symbol,
    side: parsed.side,
    orderType: parsed.orderType,
    collateral: parsed.collateral,
    leverage: parsed.leverage,
    limitPrice: parsed.limitPrice,
  });
  const hasMarket = market !== undefined;
  const valid = parsed.valid && hasMarket;

  const [state, dispatch] = useReducer(
    (
      s: OrderIntelState<OrderIntelligence>,
      e: OrderIntelEvent<OrderIntelligence>,
    ) => orderIntelReduce(s, e),
    undefined,
    () => initialOrderIntelState<OrderIntelligence>(symbol, draftKey, valid),
  );

  const prevSymbolRef = useRef(symbol);
  const abortRef = useRef<AbortController | null>(null);

  // First-run memory for this session. A market the trader has already been
  // on shows the words it produced rather than buying them again, so moving
  // between two markets costs one analysis each instead of one per visit.
  // Deliberately a ref: "already analyzed" must not outlive the session as
  // durable state nobody can see or clear -- it dies with the page, exactly
  // like the ticket draft it describes.
  const seenRef = useRef(
    new Map<string, { result: OrderIntelligence; draftKey: string }>(),
  );

  // Markets whose automatic first run has already been ISSUED this session,
  // regardless of what became of it. A run aborted by a fast symbol flip, or
  // one that failed, produces no entry in seenRef -- without this set, every
  // return visit would buy the market another automatic call. Same lifetime
  // as seenRef, and for the same reason: it dies with the page.
  const attemptedRef = useRef(new Set<string>());

  // Mirror the outside world into the machine. A page symbol change is a
  // hard identity break (in-flight work is aborted on the spot); a draft
  // change grades the old words OUTDATED (order changed) and stops there.
  useEffect(() => {
    if (prevSymbolRef.current !== symbol) {
      prevSymbolRef.current = symbol;
      abortRef.current?.abort();
      abortRef.current = null;
      const restore = seenRef.current.get(symbol);
      dispatch({
        type: 'SYMBOL_CHANGED',
        symbol,
        draftKey,
        valid,
        attempted: attemptedRef.current.has(symbol),
        ...(restore ? { restore } : {}),
      });
    } else {
      // The old question is superseded the moment the draft changes. Abort
      // NOW, not at the next debounced request: a doomed model call must
      // stop burning the per-IP budget the instant its answer can no longer
      // commit. (This effect only runs when identity really changed; on
      // first mount the controller is null and this is a no-op.)
      abortRef.current?.abort();
      abortRef.current = null;
      dispatch({ type: 'DRAFT_CHANGED', draftKey, valid });
    }
  }, [symbol, draftKey, valid]);

  // Remember the words the moment they commit. CURRENT is the only status
  // that guarantees the result describes the draft currently on screen, so
  // the pair stored here is always self-consistent -- and a restore can never
  // reattach an analysis to a ticket it was not written for.
  useEffect(() => {
    if (state.status === 'CURRENT' && state.result) {
      seenRef.current.set(state.symbol, {
        result: state.result,
        draftKey: state.draftKey,
      });
    }
  }, [state.status, state.result, state.symbol, state.draftKey]);

  // The freshness law, client side (V3 P0): every second, re-grade the
  // displayed snapshot against the live world using the SAME comparisons
  // and thresholds the server promised (policy echo + per-snapshot drift
  // threshold). Live values are read through a ref so the 2s/10s polls
  // never tear the interval down; the reducer returns the same reference
  // when nothing changed, so this loop causes zero render churn.
  const liveRef = useRef<{ market: Market | undefined; sentinel: SentinelState | undefined }>({
    market,
    sentinel,
  });
  liveRef.current = { market, sentinel };

  const snapshot = state.result?.snapshot ?? null;
  const outdatedAfterSec = state.result?.freshness.outdatedAfterSec ?? null;
  useEffect(() => {
    if (!snapshot || outdatedAfterSec === null) return;
    const tick = () => {
      const { market: m, sentinel: s } = liveRef.current;
      const live: LiveWorld = {
        markPrice: m?.markPrice ?? undefined,
        referenceState: m?.referenceState,
        referenceSourceKind: m?.referenceSource.feedKind,
        quality: m?.referenceQuality,
        sentinel: s,
        regime: m?.state,
        effectiveMaxLeverage: m?.maxLeverage,
        canOpen: m?.canOpen,
      };
      dispatch({
        type: 'WORLD_CHANGED',
        reasons: worldFreshnessReasons(snapshot, outdatedAfterSec, live, Date.now()),
      });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [snapshot, outdatedAfterSec]);

  // Fetch only when the machine is ANALYZING, which now has exactly two
  // causes: the single first run for a market this session, and a refresh the
  // user asked for. Ticket edits and a moving world never reach here. The
  // 400ms pause coalesces the keystrokes of a first ticket into one request.
  useEffect(() => {
    if (!wantsFetch(state)) return;
    if (state.draftKey !== draftKey || !valid || !hasMarket) return;

    const timer = window.setTimeout(() => {
      const requestId = crypto.randomUUID();
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      // Recorded against the symbol the question is about, at the moment it
      // is asked -- the machine's own `initialized` flag dies with the symbol
      // change, this survives it.
      attemptedRef.current.add(symbol);
      dispatch({ type: 'REQUEST_STARTED', requestId, draftKey });
      createOrderIntelligence(
        {
          requestId,
          symbol,
          side: parsed.side,
          leverage: parsed.leverage,
          collateralUsd: parsed.collateral,
          orderType: parsed.orderType,
          ...(parsed.orderType === 'LIMIT' && parsed.limitPrice !== null
            ? { limitPrice: parsed.limitPrice }
            : {}),
        },
        { signal: ac.signal },
      )
        .then((result) => dispatch({ type: 'RESPONSE', requestId, result }))
        .catch((err: unknown) => {
          if (ac.signal.aborted) {
            dispatch({ type: 'REQUEST_FAILED', requestId, kind: 'ABORT' });
          } else if ((err as { status?: number }).status === 429) {
            dispatch({ type: 'REQUEST_FAILED', requestId, kind: 'RATE_LIMITED' });
          } else {
            dispatch({ type: 'REQUEST_FAILED', requestId, kind: 'ERROR' });
          }
        });
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [
    state,
    draftKey,
    valid,
    hasMarket,
    symbol,
    parsed.side,
    parsed.leverage,
    parsed.collateral,
    parsed.orderType,
    parsed.limitPrice,
  ]);

  // Leaving the page abandons any in-flight question.
  useEffect(() => () => abortRef.current?.abort(), []);

  const { side, orderType, leverage, collateral, limitPrice, valid: parsedValid } = parsed;
  const askDraft = useMemo<AskOrderDraft | null>(
    () =>
      parsedValid
        ? {
            symbol,
            side,
            leverage,
            collateralUsd: collateral,
            orderType,
            ...(orderType === 'LIMIT' && limitPrice !== null ? { limitPrice } : {}),
          }
        : null,
    [parsedValid, symbol, side, leverage, collateral, orderType, limitPrice],
  );

  const value = useMemo(
    () => ({
      state,
      inspectOrder: onInspectOrder,
      refresh: () => dispatch({ type: 'REFRESH' }),
      askDraft,
    }),
    [state, onInspectOrder, askDraft],
  );

  return (
    <OrderIntelContext.Provider value={value}>{children}</OrderIntelContext.Provider>
  );
}
