/**
 * The Intelligence Inspector (V3 closure §9-§11, §24-§25, §49-§52).
 *
 * ONE surface. There is no separate chatbot, order modal, oracle popup or
 * scenario window anywhere in MIDNAT -- every intelligence interaction
 * happens here, under a header that states exactly which context is being
 * inspected. Desktop renders a terminal-width right panel that leaves the
 * chart legible; compact renders a near-full-height native sheet with a
 * mobile IA: context header, scrollable content, sticky composer.
 *
 * The shell owns no intelligence of its own. Mode bodies render server
 * truth; the Ask thread lives in the app-level provider so it survives
 * close/reopen and mode switches; back/close ownership is delegated to the
 * established Mobile V2 laws in useSheetBackClose (§52).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type MutableRefObject,
} from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import type {
  AiAssessment,
  AiDeskState,
  AskAnswer,
  AskOrderDraft,
  Market,
  MarketStateReport,
  SentinelState,
} from '@midnat/api-client-react';
import type { ChainPositionView } from '@/lib/chain/positions';
import type { AnswerActionHandler } from '@/components/intelligence/ask-answer';
import { AskComposer, AskFeed } from '@/components/intelligence/ask-thread';
import { MarketMode } from '@/components/intelligence/market-mode';
import { OrderMode } from '@/components/intelligence/order-mode';
import { PositionMode } from '@/components/intelligence/position-mode';
import {
  PortfolioMode,
  type PortfolioDataState,
} from '@/components/intelligence/portfolio-mode';
import { ReferenceMode } from '@/components/intelligence/reference-mode';
import { VerifyMode } from '@/components/intelligence/verify-mode';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import {
  suggestionsFor,
  type AskContext,
  type AskMode,
} from '@/lib/ask-context';
import { fmtUsd, positionContextNote, shortAddr } from '@/lib/format';
import { useAskThread } from '@/lib/use-ask-midnat';
import { useOrderIntel } from '@/lib/use-order-intelligence';
import { useSession } from '@/lib/session';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { useWindowClass } from '@/lib/use-window-class';
import { cn } from '@/lib/utils';
import { useRenderProbe } from '@/lib/render-probe';

/** The Inspector's modes are exactly Ask's contexts -- one surface, one map. */
export type InspectorTab = AskMode;

const TAB_LABEL: Record<InspectorTab, string> = {
  MARKET: 'Market',
  ORDER: 'Order',
  POSITION: 'Position',
  PORTFOLIO: 'Portfolio',
  REFERENCE: 'Reference',
  VERIFY: 'Verify',
};

/** §25: the placeholder states the context, and never says "chat". */
function placeholderFor(mode: InspectorTab, symbol: string | undefined): string {
  switch (mode) {
    case 'MARKET':
      return symbol ? `Ask MIDNAT about ${symbol}\u2026` : 'Ask MIDNAT about this market\u2026';
    case 'ORDER':
      return 'Ask about this order\u2026';
    case 'POSITION':
      return 'Ask about this position\u2026';
    case 'PORTFOLIO':
      return 'Ask about your portfolio\u2026';
    case 'REFERENCE':
      return 'Ask about this reference\u2026';
    case 'VERIFY':
      return 'Ask about this proof\u2026';
  }
}

export interface InspectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  /** Which modes this host offers, in display order. */
  tabs: readonly InspectorTab[];
  symbol?: string;
  market?: Market | undefined;
  desk?: AiDeskState | undefined;
  assessment?: AiAssessment | undefined;
  report?: MarketStateReport | undefined;
  capReason?: string | null | undefined;
  deskFailed?: boolean;
  sentinel?: SentinelState | undefined;
  /** POSITION mode subject. */
  position?: ChainPositionView | undefined;
  /**
   * The POSITION thread's identity. Separate from `position` on purpose: a
   * position can close or liquidate while its Inspector is open, and when
   * the live object vanishes the conversation about it must NOT vanish with
   * it. Identity comes from here; every number on screen comes from
   * `position`.
   */
  positionId?: number | undefined;
  /** PORTFOLIO mode subject: OPEN positions plus their honest load state. */
  positions?: ChainPositionView[];
  positionsState?: PortfolioDataState;
  /**
   * Writes an Ask order draft into the ticket controls (§35-§36). Absent on
   * hosts with no ticket, which also hides the Apply affordance's effect.
   */
  onApplyTicket?: (draft: AskOrderDraft) => void;
  /**
   * Bumped by the caller to move focus into the composer (the orb's job,
   * §46). Changing it while open focuses; it never opens the Inspector.
   */
  composerFocusNonce?: number;
}

export function IntelligenceInspector(props: InspectorProps) {
  const { open, onOpenChange } = props;
  const wc = useWindowClass();
  // Hardware/browser back dismisses the Inspector before it leaves the page.
  // Called before the shell branch so the ownership laws see one lifecycle.
  const closeThroughHistory = useSheetBackClose(open, () => onOpenChange(false));
  const requestClose = useCallback(() => closeThroughHistory(), [closeThroughHistory]);

  // Focus return (§51). Radix restores focus to whatever it captured when the
  // panel mounted, but that anchor is fragile here: the page re-renders
  // underneath an open Inspector on every poll, and if the opener is replaced
  // Radix silently drops focus to <body>, stranding keyboard users. So the
  // opener is captured by identity and restored by hand.
  // Survives the panel's unmount on purpose -- see the nonce law in the
  // frame below; a ref inside the frame resets on every close and lets a
  // spent nonce fire again.
  const handledNonceRef = useRef<number | undefined>(undefined);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    openerRef.current = active instanceof HTMLElement ? active : null;
  }
  wasOpen.current = open;

  const restoreFocus = useCallback((event: Event) => {
    const opener = openerRef.current;
    if (!opener?.isConnected) return;
    // Take the restore away from Radix: its own anchor may be detached, and
    // its fallback is <body>, which would undo ours a tick later.
    event.preventDefault();
    opener.focus({ preventScroll: true });
  }, []);

  if (wc === 'compact') {
    return (
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        onClose={() => onOpenChange(false)}
        shouldScaleBackground={false}
      >
        <DrawerContent
          onCloseAutoFocus={restoreFocus}
          data-testid="sheet-intelligence"
          // Near-full height so the composer, the content and the keyboard
          // can coexist (§49); dvh keeps it honest with mobile browser chrome.
          className="mt-0 flex h-[96dvh] max-h-[96dvh] flex-col"
        >
          <InspectorFrame
            {...props}
            onRequestClose={requestClose}
            handledNonceRef={handledNonceRef}
            compact
          />
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        hideClose
        onCloseAutoFocus={restoreFocus}
        data-testid="sheet-intelligence"
        // Terminal panel width; the scrim stays light so the chart behind
        // remains readable while the panel is open (§10).
        //
        // §25-§26: no backdrop-filter on either layer. A full-viewport
        // blur sat on top of a live candlestick surface, so every chart
        // repaint -- twice a second, all day -- forced the compositor to
        // re-blur the entire viewport, and the panel's own blur(24px) was
        // doing it again underneath a 95%-opaque fill that hid the result.
        // Separation now comes from an opaque surface, a rim and a drop:
        // the same read, none of the per-frame GPU cost.
        overlayClassName="[--glass-scrim-fill:hsl(var(--background)/0.6)]"
        className="flex w-full flex-col gap-0 border-l border-border/70 p-0 [--glass-sheet-border:hsl(var(--border)/0.7)] [--glass-sheet-shadow:-12px_0_32px_-16px_rgba(0,0,0,0.55)] sm:max-w-[400px]"
      >
        <InspectorFrame
          {...props}
          onRequestClose={requestClose}
          handledNonceRef={handledNonceRef}
          compact={false}
        />
      </SheetContent>
    </Sheet>
  );
}

function InspectorFrame({
  handledNonceRef,
  positionId,
  open,
  tab,
  onTabChange,
  tabs,
  symbol,
  market,
  desk,
  assessment,
  report,
  capReason,
  deskFailed = false,
  position,
  positions = [],
  positionsState = 'READY',
  onApplyTicket,
  composerFocusNonce,
  onRequestClose,
  compact,
}: InspectorProps & {
  onRequestClose: () => void;
  compact: boolean;
  /** Owned by the parent so it outlives this panel's unmount. */
  handledNonceRef: MutableRefObject<number | undefined>;
}) {
  useRenderProbe('inspectorFrame');
  const { address, requestConnect } = useSession();
  const intel = useOrderIntel();
  const inputRef = useRef<HTMLInputElement>(null);

  const askDraft = intel?.askDraft ?? null;
  const draftNote = askDraft
    ? `${askDraft.side === 'LONG' ? 'Long' : 'Short'} ${askDraft.leverage}x ${fmtUsd(askDraft.collateralUsd)}`
    : undefined;

  // The thread's identity: everything that changes an answer's MEANING, and
  // nothing else. The draft rides along but is deliberately not in the key,
  // so editing the ticket never wipes the conversation (§33).
  const askCtx = useMemo<AskContext>(
    () => ({
      type: tab,
      ...(symbol !== undefined ? { symbol } : {}),
      ...(address !== null ? { address } : {}),
      ...(tab === 'POSITION' && (positionId ?? position?.id) !== undefined
        ? { positionId: (positionId ?? position?.id)! }
        : {}),
      ...(tab === 'ORDER' && askDraft ? { orderDraft: askDraft } : {}),
      ...(tab === 'ORDER' && draftNote !== undefined ? { contextNote: draftNote } : {}),
      ...(tab === 'POSITION' && position
        ? { contextNote: positionContextNote(position) }
        : {}),
    }),
    [tab, symbol, address, position, positionId, askDraft, draftNote],
  );
  const handle = useAskThread(askCtx);

  const focusComposer = useCallback(() => {
    inputRef.current?.focus();
  }, []);

  /**
   * Arrow / Home / End across the tab strip (§51). Selection follows focus,
   * which is the right pattern here: every panel is already-fetched
   * deterministic content, so moving through them costs nothing.
   */
  const onTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, current: InspectorTab) => {
      const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      let next: InspectorTab | undefined;
      if (event.key === 'Home') next = tabs[0];
      else if (event.key === 'End') next = tabs[tabs.length - 1];
      else if (step !== 0) {
        const i = tabs.indexOf(current);
        next = tabs[(i + step + tabs.length) % tabs.length];
      }
      if (next === undefined || next === current) return;
      event.preventDefault();
      const target = next;
      onTabChange(target);
      requestAnimationFrame(() => {
        document.getElementById(`inspector-tab-${target.toLowerCase()}`)?.focus();
      });
    },
    [tabs, onTabChange],
  );

  // Focus is a request from the caller (the orb, or a button that says
  // "Ask"), never an automatic grab: stealing focus on every open would pop
  // the mobile keyboard over content the user opened the Inspector to read.
  //
  // Each nonce is honoured exactly ONCE. Without this the nonce stays set
  // after the first Ask, and every later open -- a rail click, a card
  // headline, a reopen -- inherits it and raises the keyboard again. The
  // watermark is marked when the focus actually fires, not when it is
  // scheduled, so a cancelled run (StrictMode's double invoke) does not
  // spend the nonce without focusing anything.
  useEffect(() => {
    if (!open || composerFocusNonce === undefined) return;
    if (handledNonceRef.current === composerFocusNonce) return;
    const id = window.setTimeout(() => {
      handledNonceRef.current = composerFocusNonce;
      focusComposer();
    }, 120);
    return () => window.clearTimeout(id);
  }, [open, composerFocusNonce, focusComposer, handledNonceRef]);

  /**
   * §35-§36: Apply writes the ticket controls and NOTHING else. Policy,
   * reference and execution are re-read at click time, and any drift from
   * what the answer assumed is explained instead of silently applied.
   */
  const applyToTicket = useCallback(
    (a: AskAnswer) => {
      const intent = a.orderIntent;
      if (!intent) return;
      if (!onApplyTicket) {
        toast('Open the trade ticket to apply this draft', {
          description: `This draft is for ${intent.symbol}.`,
        });
        return;
      }
      if (symbol !== undefined && intent.symbol !== symbol) {
        toast('That draft is for another market', {
          description: `Open ${intent.symbol} to apply it. Nothing was changed here.`,
        });
        return;
      }
      const notes: string[] = [];
      let leverage = intent.leverage;
      if (market && leverage > market.maxLeverage) {
        notes.push(`Leverage set to the current ${market.maxLeverage}x cap.`);
        leverage = market.maxLeverage;
      }
      if (market && !market.canOpen) {
        notes.push(market.openBlockReason ?? 'This market cannot open right now.');
      }
      if (market && market.referenceState !== 'CURRENT') {
        notes.push(`Reference is ${market.referenceState} since that answer.`);
      }
      onApplyTicket({ ...intent, leverage });
      toast('Applied to the ticket', {
        description:
          notes.length > 0
            ? `${notes.join(' ')} Nothing was submitted. Review it and place it yourself.`
            : 'Nothing was submitted. Review it and place it yourself.',
      });
    },
    [market, onApplyTicket, symbol],
  );

  const onAction = useCallback<AnswerActionHandler>(
    (code, answer) => {
      if (code === 'CONNECT_WALLET') {
        requestConnect({ kind: 'VIEW_ACCOUNT', area: 'portfolio' });
      } else if (code === 'OPEN_VERIFY') {
        if (tabs.includes('VERIFY')) onTabChange('VERIFY');
      } else if (code === 'APPLY_TO_TICKET') {
        applyToTicket(answer);
      }
    },
    [applyToTicket, onTabChange, requestConnect, tabs],
  );

  // §44: suggested questions must not recompute on every price tick. The
  // whole `market` object gets a new identity on each 2s poll, so depending
  // on it rebuilt this list roughly twice a second for two fields that
  // almost never change. Subscribe to the two fields, not the object.
  const sourceLabel = market?.referenceSource.feedSymbol;
  const quality = market?.referenceQuality;
  const suggestions = useMemo(
    () =>
      suggestionsFor(tab, {
        ...(sourceLabel !== undefined ? { sourceLabel } : {}),
        ...(quality !== undefined ? { quality } : {}),
      }),
    [tab, sourceLabel, quality],
  );

  // §11: the header always states which context is being inspected.
  const subject =
    tab === 'POSITION'
      ? position
        ? `Position #${position.id}`
        : 'Position'
      : tab === 'PORTFOLIO'
        ? address
          ? shortAddr(address)
          : 'Portfolio'
        : (symbol ?? 'MIDNAT');

  return (
    <>
      <header className="shrink-0 border-b border-border/60 px-4 pb-3 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <SheetTitleShim compact={compact}>MIDNAT Intelligence</SheetTitleShim>
            <SheetDescriptionShim compact={compact}>
              <span data-testid="text-inspector-context">
                {subject}
                <span className="text-muted-foreground/60"> · </span>
                {tab}
              </span>
            </SheetDescriptionShim>
          </div>
          {/* Explicit close: the scrim alone is not a reliable dismiss on
              touch, and the panel must never trap the user.

              No negative right margin: it pushed the 36px hit target past
              the header's padding box and was the one element genuinely
              overflowing the panel (§28-§29). Optical alignment is not
              worth six pixels of horizontal scroll. */}
          <button
            type="button"
            data-testid="button-inspector-dismiss"
            aria-label="Close MIDNAT Intelligence"
            onClick={onRequestClose}
            className="hover-elevate -mt-1.5 grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {tabs.length > 1 ? (
          <div
            role="tablist"
            aria-label="Intelligence context"
            className="mt-3 grid gap-0.5 rounded-md border border-border/60 p-0.5"
            style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
          >
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`inspector-tab-${t.toLowerCase()}`}
                aria-selected={tab === t}
                aria-controls="inspector-panel"
                // Roving tabindex: one stop for the whole strip, arrows move
                // between tabs (§51). tabIndex=-1 without this traps keyboard
                // users on the selected tab with no way to reach the others.
                tabIndex={tab === t ? 0 : -1}
                onKeyDown={(e) => onTabKeyDown(e, t)}
                data-testid={`tab-inspector-${t.toLowerCase()}`}
                onClick={() => onTabChange(t)}
                className={cn(
                  'hover-elevate h-8 rounded text-xs font-medium transition-colors',
                  tab === t ? 'bg-secondary text-foreground' : 'text-muted-foreground',
                )}
              >
                {TAB_LABEL[t]}
              </button>
            ))}
          </div>
        ) : null}
      </header>

      <div
        id="inspector-panel"
        role="tabpanel"
        aria-labelledby={`inspector-tab-${tab.toLowerCase()}`}
        className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4"
      >
        {tab === 'MARKET' ? (
          <MarketMode
            open={open && tab === 'MARKET'}
            symbol={symbol ?? ''}
            market={market}
            assessment={assessment}
            deskFailed={deskFailed}
            report={report}
            capReason={capReason}
            onOpenReference={() => {
              if (tabs.includes('REFERENCE')) onTabChange('REFERENCE');
            }}
          />
        ) : null}
        {tab === 'ORDER' ? <OrderMode symbol={symbol ?? ''} /> : null}
        {tab === 'POSITION' ? <PositionMode position={position} /> : null}
        {tab === 'PORTFOLIO' ? (
          <PortfolioMode
            dataState={positionsState}
            positions={positions}
            connected={address !== null}
          />
        ) : null}
        {tab === 'REFERENCE' ? (
          <ReferenceMode
            open={open && tab === 'REFERENCE'}
            symbol={symbol ?? ''}
            market={market}
            report={report}
          />
        ) : null}
        {tab === 'VERIFY' ? (
          <VerifyMode
            open={open && tab === 'VERIFY'}
            market={market}
            assessment={assessment}
            desk={desk}
          />
        ) : null}

        <div className="border-t border-border/60 pt-4">
          <AskFeed
            handle={handle}
            mode={tab}
            {...(symbol !== undefined ? { symbol } : {})}
            suggestions={suggestions}
            {...(intel ? { onRefreshSuggestion: intel.refresh } : {})}
            onAction={onAction}
            onFocusComposer={focusComposer}
          />
        </div>
      </div>

      <footer
        className={cn(
          'shrink-0 border-t border-border/60 bg-card/95 px-4 py-3',
          // Keyboard-safe on touch: the composer clears the home indicator
          // and, with the drawer's own input repositioning, the keyboard.
          compact && 'pb-[calc(0.75rem+env(safe-area-inset-bottom))]',
        )}
      >
        <AskComposer
          handle={handle}
          placeholder={placeholderFor(tab, symbol)}
          inputRef={inputRef}
        />
      </footer>
    </>
  );
}

/**
 * Radix requires Title/Description inside its Dialog; vaul's drawer already
 * has its own. These shims keep one frame serving both shells without
 * rendering a second title element into the wrong tree.
 */
function SheetTitleShim({ compact, children }: { compact: boolean; children: string }) {
  const cls = 'font-sans text-sm font-semibold tracking-tight';
  if (compact) return <DrawerTitle className={cls}>{children}</DrawerTitle>;
  return <SheetTitle className={cls}>{children}</SheetTitle>;
}

function SheetDescriptionShim({
  compact,
  children,
}: {
  compact: boolean;
  children: React.ReactNode;
}) {
  const cls = 'font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground';
  if (compact) return <p className={cls}>{children}</p>;
  return <SheetDescription className={cls}>{children}</SheetDescription>;
}
