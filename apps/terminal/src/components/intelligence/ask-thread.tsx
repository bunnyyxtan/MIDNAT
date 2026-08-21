/**
 * Ask MIDNAT feed + composer (V3 closure §24-§27, §39-§40).
 *
 * Not a chat app: a compact intelligence interaction pattern. The feed
 * shows the professional opening state with the directive's exact
 * suggested questions while empty, recent contextual exchanges after,
 * and restrained system loading copy -- never chatbot dots.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowUp } from 'lucide-react';
import type { AskAnswer } from '@midnat/api-client-react';
import { AnswerCard, type AnswerActionHandler } from '@/components/intelligence/ask-answer';
import { Elapsed } from '@/components/intelligence/elapsed';
import type { AskMode, AskSuggestion } from '@/lib/ask-context';
import type { AskThreadHandle } from '@/lib/use-ask-midnat';
import { cn } from '@/lib/utils';

const OPENING_LINE: Record<AskMode, string> = {
  MARKET: 'Ask about this market, reference, order or a scenario.',
  ORDER: 'Ask about this order, its structure, or run a scenario.',
  POSITION: 'Ask about this position, liquidation distance, or a scenario.',
  PORTFOLIO: 'Ask about your exposure, concentration, or portfolio risk.',
  REFERENCE: 'Ask about this reference, its source, quality or freshness.',
  VERIFY: 'Ask about this proof and what it verifies.',
};

/** Mirrors the server's question-length law; the counter reads from it. */
const MAX_QUESTION_LEN = 280;

/** §40: restrained system language, context-aware. */
function loadingCopy(mode: AskMode, symbol: string | undefined, question: string): string {
  if (/scenario/i.test(question)) return 'Running scenario...';
  if (mode === 'ORDER') return `Analyzing this ${symbol ?? ''} order...`.replace('  ', ' ');
  if (symbol) return `Analyzing current ${symbol} state...`;
  return 'Analyzing current state...';
}

export function AskFeed({
  handle,
  mode,
  symbol,
  suggestions,
  onRefreshSuggestion,
  onAction,
  onFocusComposer,
}: {
  handle: AskThreadHandle;
  mode: AskMode;
  symbol?: string;
  /** Directive §27 chips; shown only while the thread is empty. */
  suggestions: AskSuggestion[];
  /** REFRESH-kind suggestion pressed (order re-analysis, never an ask). */
  onRefreshSuggestion?: () => void;
  onAction: AnswerActionHandler;
  onFocusComposer: () => void;
}) {
  const { thread, ask, retry } = handle;
  const empty = thread.turns.length === 0 && !thread.pending && !thread.failure;
  const bottomRef = useRef<HTMLDivElement>(null);
  const turnCount = thread.turns.length;
  const pendingId = thread.pending?.requestId ?? null;

  // Keep the newest exchange visible as it arrives. 'nearest' avoids
  // yanking the whole inspector scroll when the user is reading a section.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [turnCount, pendingId]);

  return (
    <div className="space-y-4" data-testid={`ask-feed-${mode.toLowerCase()}`}>
      {empty ? (
        <div className="space-y-2.5">
          <p className="text-xs text-muted-foreground">{OPENING_LINE[mode]}</p>
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((s) => (
              <button
                key={s.label}
                type="button"
                data-testid={`button-suggestion-${s.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                onClick={() => {
                  if (s.kind === 'REFRESH') onRefreshSuggestion?.();
                  else ask(s.label);
                }}
                // Chips, not links: a bordered pill with a fill reads as
                // something to press. Borderless text at 11px was the loosest
                // element on the panel and it was the panel's main call to
                // action.
                className="hover-elevate rounded-full border border-border/70 bg-surface/70 px-2.5 py-1 text-[11px] text-foreground/80"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {thread.turns.map((turn, i) => (
        <AnswerCard
          key={turn.id}
          turn={turn}
          isLatest={i === thread.turns.length - 1 && !thread.pending}
          onAction={onAction}
          onFollowUp={(q) => {
            if (q.length === 0) onFocusComposer();
            else ask(q);
          }}
        />
      ))}

      {thread.pending ? (
        <div className="space-y-1.5" data-testid="ask-pending">
          <p className="text-xs font-medium text-muted-foreground">
            <span aria-hidden className="mr-1 text-muted-foreground/60">›</span>
            {thread.pending.question}
          </p>
          {/*
            An elapsed readout instead of a pulse. The pulse animated whether
            or not anything was happening; the counter reports a real quantity
            and lets a trader judge whether the engine is slow. The clock lives
            inside <Elapsed/>, so this status line does not re-render with it.
          */}
          <div className="flex items-baseline justify-between gap-3 border-l-2 border-border/60 pl-3">
            <p role="status" className="min-w-0 text-xs text-muted-foreground">
              {loadingCopy(mode, symbol, thread.pending.question)}
            </p>
            <Elapsed startedAtMs={thread.pending.startedAtMs} />
          </div>
        </div>
      ) : null}

      {thread.failure ? (
        <div className="space-y-1.5" data-testid="ask-failure">
          <p className="text-xs font-medium text-muted-foreground">
            <span aria-hidden className="mr-1 text-muted-foreground/60">›</span>
            {thread.failure.question}
          </p>
          <div className="space-y-1.5 border-l-2 border-warn/50 pl-3">
            <p className="text-xs text-muted-foreground">{thread.failure.message}</p>
            <button
              type="button"
              data-testid="button-ask-retry"
              onClick={retry}
              className="hover-elevate rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium"
            >
              Try again
            </button>
          </div>
        </div>
      ) : null}

      <div ref={bottomRef} aria-hidden />
    </div>
  );
}

/**
 * Sticky composer (§24): persistent, contextual placeholder, single line,
 * 280-char server law. Disabled while a question is pending -- the reducer
 * enforces single-flight, this is just the visible half.
 */
export function AskComposer({
  handle,
  placeholder,
  inputRef,
}: {
  handle: AskThreadHandle;
  placeholder: string;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const [value, setValue] = useState('');
  const pending = handle.thread.pending !== null;
  const canSend = !pending && value.trim().length > 0;

  const remaining = MAX_QUESTION_LEN - value.length;

  return (
    /*
     * One shell, not two boxes (Beautiful UI Prompt Bar, adapted).
     *
     * The input and its submit control used to be separate bordered
     * rectangles with a gap between them, which read as two unrelated
     * widgets and gave focus no single visible home. They now share one
     * bordered surface that lights up as a unit via focus-within, so the
     * composer reads as one instrument.
     *
     * Everything else that primitive ships with -- model picker, dictation,
     * @-sources, slash commands -- is deliberately absent. The model is
     * infrastructure, and context comes from the surface the trader is
     * already on, not from a tagging syntax they have to learn.
     */
    <form
      className={cn(
        'flex items-center gap-1 rounded-md border border-border/70 bg-surface/60 pl-3 pr-1',
        'transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring',
        pending && 'opacity-60',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSend) return;
        handle.ask(value);
        setValue('');
      }}
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        maxLength={MAX_QUESTION_LEN}
        disabled={pending}
        placeholder={placeholder}
        data-testid="input-ask-composer"
        aria-label={placeholder}
        onChange={(e) => setValue(e.target.value)}
        /*
         * DELIBERATELY NO ESCAPE HANDLER.
         *
         * "First Escape clears the question, second closes the Inspector" was
         * built and reverted. Radix Sheet and Vaul Drawer both dismiss from a
         * CAPTURE-phase listener on the document, which runs before anything
         * this input can do in the bubble phase -- a stopPropagation() here is
         * simply too late, and it was verified closing the whole sheet on the
         * first keypress.
         *
         * Making it work means giving the composer a veto over dismissal and
         * threading that through both dismissal paths (Radix on desktop, Vaul
         * plus the mobile back-button contract on compact). That is exactly
         * the architecture this pass is required not to destabilise, for an
         * ergonomic nicety. Escape closes the panel, as it does everywhere
         * else in the product.
         */
        className={cn(
          'h-9 min-w-0 flex-1 bg-transparent',
          // 16px on touch viewports avoids iOS focus zoom (§50); the visual
          // size is corrected back down at sm where zoom is not a concern.
          'text-[16px] sm:text-xs',
          'placeholder:text-muted-foreground focus-visible:outline-none md:placeholder:text-muted-foreground/70',
          'disabled:cursor-not-allowed',
        )}
      />
      {/* Silent until the server's 280-character law is actually in reach. */}
      {remaining <= 40 ? (
        <span
          aria-hidden
          className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
        >
          {remaining}
        </span>
      ) : null}
      <button
        type="submit"
        disabled={!canSend}
        data-testid="button-ask-send"
        aria-label="Ask MIDNAT"
        className={cn(
          'hover-elevate flex size-7 shrink-0 items-center justify-center rounded',
          !canSend && 'opacity-40',
        )}
      >
        <ArrowUp className="size-3.5" aria-hidden />
      </button>
    </form>
  );
}
