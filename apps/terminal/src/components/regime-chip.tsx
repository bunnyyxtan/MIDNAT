import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { fmtCountdown } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

export type Regime = 'LIVE' | 'AFTER_HOURS' | 'WEEKEND' | 'HALTED';

const REGIME_STYLE: Record<Regime, { dot: string; text: string; bg: string; label: string }> = {
  LIVE: {
    dot: 'bg-long shadow-[0_0_8px_hsl(var(--long)/0.6)]',
    text: 'text-long',
    bg: 'bg-long/10 border-long/25',
    label: 'LIVE',
  },
  AFTER_HOURS: {
    dot: 'bg-warn shadow-[0_0_8px_hsl(var(--warn)/0.55)]',
    text: 'text-warn',
    bg: 'bg-warn/10 border-warn/25',
    label: 'AFTER HOURS',
  },
  WEEKEND: {
    dot: 'bg-primary shadow-[0_0_8px_hsl(var(--primary)/0.6)] dark:bg-accent-bright dark:shadow-[0_0_8px_hsl(var(--accent-bright)/0.6)]',
    text: 'text-primary dark:text-accent-bright',
    bg: 'bg-primary/10 border-primary/25',
    label: 'WEEKEND',
  },
  HALTED: {
    dot: 'bg-short shadow-[0_0_8px_hsl(var(--short)/0.55)]',
    text: 'text-short',
    bg: 'bg-short/10 border-short/30',
    label: 'HALTED',
  },
};

interface RegimeChipProps {
  regime: Regime;
  /** Engine's one-line explanation, shown in the tooltip. */
  headline?: string;
  /** Next scheduled transition, unix seconds. */
  nextTransition?: { regime: Regime; at: number };
  className?: string;
  testId?: string;
  /**
   * Collapse to a dot-only pill below sm (shell header space law): the
   * colored dot keeps the ambient regime signal, the label returns at sm.
   */
  mobileDotOnly?: boolean;
}

/**
 * The market regime is always visible (DESIGN.md law 9). The dot breathes
 * only through data refresh, never through looping animation.
 */
export function RegimeChip({
  regime,
  headline,
  nextTransition,
  className,
  testId = 'chip-regime',
  mobileDotOnly = false,
}: RegimeChipProps) {
  const now = useNow(1000);
  const s = REGIME_STYLE[regime];

  const chip = (
    <button
      type="button"
      data-testid={testId}
      aria-label={`Market regime: ${s.label}`}
      className={cn(
        'inline-flex h-6 cursor-default select-none items-center gap-1.5 rounded-md border px-2',
        'font-mono text-[11px] font-medium uppercase tracking-[0.08em]',
        s.bg,
        s.text,
        className,
      )}
    >
      <span aria-hidden className={cn('size-1.5 rounded-full', s.dot)} />
      <span className={cn(mobileDotOnly && 'max-sm:hidden')}>{s.label}</span>
    </button>
  );

  if (!headline && !nextTransition) return chip;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-[260px]">
        <div className="space-y-1">
          {headline ? <p className="text-xs leading-snug">{headline}</p> : null}
          {nextTransition ? (
            <p className="tooltip-muted font-mono text-[11px] tabular-nums">
              Next: {REGIME_STYLE[nextTransition.regime].label} in{' '}
              {fmtCountdown(nextTransition.at, now)}
            </p>
          ) : null}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
