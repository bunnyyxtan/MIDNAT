/**
 * MIDNAT INTELLIGENCE order card (V3 closure §18).
 *
 * The ticket's always-on analysis surface, and a door -- never a terminal.
 * It carries exactly four things: the label, an honest status that always
 * names its age, ONE line of read, and two actions (Refresh, Ask). The
 * full analysis, fact pack and audit trail live in the Inspector's ORDER
 * mode, one tap away.
 *
 * Freshness law: there is no naked "Current". Outdated says what happened
 * in words a trader can act on, and offers the regeneration explicitly --
 * refreshing writes a NEW snapshot, it never mutates the old one (§7).
 */
import { ChevronRight, RefreshCw } from 'lucide-react';
import { AnalyzedAgo } from '@/components/intelligence/bits';
import { useOrderIntel } from '@/lib/use-order-intelligence';
import { cn } from '@/lib/utils';
import { useRenderProbe } from '@/lib/render-probe';

export function OrderIntelligenceCard({ big = false }: { big?: boolean }) {
  useRenderProbe('orderCard');
  const intel = useOrderIntel();
  if (!intel) return null;
  const { state, inspectOrder, refresh } = intel;

  // Belt and suspenders on top of the machine: never render another
  // market's words even if a future refactor breaks the reducer's guard.
  const result =
    state.result && state.result.symbol === state.symbol ? state.result : null;

  const analyzing = state.status === 'ANALYZING';
  const outdated = state.status === 'OUTDATED';
  // A complete ticket with no words on it: this market was analyzed earlier,
  // so the desk no longer reads a rewritten ticket on its own. The card has
  // to offer the read rather than imply one is coming.
  const canAnalyze = state.status === 'EMPTY' && state.valid;

  // Old words stay readable while the replacement is being written, but
  // visibly graded: dimmed, status says why (DESIGN.md staleness law).
  const dimmed = outdated || (analyzing && result !== null);

  let headline: string;
  let headlineCls = 'text-foreground';
  if (result) {
    headline = result.read.structure;
  } else if (state.status === 'UNAVAILABLE') {
    headline =
      state.unavailableKind === 'RATE_LIMITED'
        ? 'Analysis paused, rate limit reached.'
        : 'Analysis unavailable right now.';
    headlineCls = 'text-muted-foreground';
  } else if (analyzing) {
    headline = 'Analyzing this order against live conditions\u2026';
    headlineCls = 'text-muted-foreground';
  } else if (canAnalyze) {
    headline = 'This order has not been read.';
    headlineCls = 'text-muted-foreground';
  } else {
    headline = 'Set order details to analyze risk.';
    headlineCls = 'text-muted-foreground';
  }

  // §18: status always carries its age. The tick is an isolated leaf.
  const status = result ? (
    <>
      {outdated ? 'Outdated' : analyzing ? 'Refreshing' : 'Current'}
      {' \u00b7 '}
      <AnalyzedAgo generatedAt={result.snapshot.generatedAt} />
    </>
  ) : analyzing ? (
    'Analyzing\u2026'
  ) : state.status === 'UNAVAILABLE' ? (
    state.unavailableKind === 'RATE_LIMITED' ? 'At capacity' : 'Unavailable'
  ) : canAnalyze ? (
    'Not analyzed'
  ) : null;

  const statusCls = result
    ? outdated
      ? 'text-warn'
      : analyzing
        ? 'text-muted-foreground'
        : 'text-long'
    : analyzing
      ? 'animate-pulse text-muted-foreground'
      : 'text-warn';

  const canAct = result !== null || state.status === 'UNAVAILABLE' || canAnalyze;

  return (
    <div
      data-testid="card-order-intelligence"
      className="overflow-hidden rounded-lg border bg-surface"
    >
      <button
        type="button"
        onClick={() => inspectOrder()}
        data-testid="button-order-intelligence"
        className="hover-elevate block w-full px-3 py-2 text-left"
      >
        <span className="flex items-center gap-2">
          {/* §5-§6: the rail above already carries the product name. This is
              a contextual child surface, so it names its subject instead of
              re-branding itself as a second Intelligence product. */}
          <span className="min-w-0 truncate font-sans text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground md:text-[10px]">
            Order read
          </span>
          {status ? (
            <span
              data-testid="text-order-intel-status"
              className={cn('shrink-0 font-mono text-[11px] tabular-nums md:text-[10px]', statusCls)}
            >
              {status}
            </span>
          ) : null}
          <ChevronRight
            className="ml-auto size-3 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </span>
        <span className={cn('block', dimmed && 'opacity-60')}>
          <span
            data-testid="text-order-intel-headline"
            className={cn(
              'mt-1 block truncate font-medium leading-snug',
              big ? 'text-[13px]' : 'text-xs',
              headlineCls,
            )}
          >
            {headline}
          </span>
        </span>
        {outdated ? (
          <span
            data-testid="text-order-intel-outdated"
            className="mt-0.5 block truncate text-[11px] leading-snug text-muted-foreground md:text-[10px]"
          >
            The market or order changed since this read.
          </span>
        ) : result ? (
          <span
            data-testid="text-order-intel-source"
            className="mt-0.5 block truncate text-[11px] leading-snug text-muted-foreground md:text-[10px]"
          >
            {result.source === 'MODEL' ? 'Verified analysis' : 'Deterministic checks'}
            {' \u00b7 '}
            {result.stateLabel}
          </span>
        ) : state.status === 'UNAVAILABLE' ? (
          <span className="mt-0.5 block truncate text-[11px] leading-snug text-muted-foreground md:text-[10px]">
            Deterministic order checks stay current.
          </span>
        ) : null}
      </button>

      {canAct ? (
        <div className="grid grid-cols-2 divide-x divide-border/60 border-t border-border/60">
          <button
            type="button"
            data-testid="button-order-intel-refresh"
            onClick={refresh}
            disabled={analyzing}
            className={cn(
              'hover-elevate flex h-8 items-center justify-center gap-1.5 text-[11px] font-medium text-muted-foreground',
              analyzing && 'opacity-50',
            )}
          >
            <RefreshCw
              className={cn('size-3', analyzing && 'motion-safe:animate-spin')}
              aria-hidden
            />
            {!result ? 'Analyze' : outdated ? 'Refresh analysis' : 'Refresh'}
          </button>
          <button
            type="button"
            data-testid="button-order-intel-ask"
            onClick={() => inspectOrder({ focusComposer: true })}
            className="hover-elevate flex h-8 items-center justify-center text-[11px] font-medium text-muted-foreground"
          >
            Ask
          </button>
        </div>
      ) : null}
    </div>
  );
}
