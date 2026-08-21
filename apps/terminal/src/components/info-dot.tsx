import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/**
 * The one affordance for "what is this number".
 *
 * A venue like this shows figures that are each correct and still read as a
 * contradiction next to one another: value locked, capacity, open interest and
 * uncommitted liquidity all measure different things in the same dollars. The
 * fix is never to round them into agreement, it is to let any figure say what
 * it is, how it is computed and where it is read from.
 *
 * Click, not hover: hover-only explanations do not exist on touch (DESIGN.md
 * law on touch targets), and this is exactly the surface a new user reaches
 * for on a phone. Escape closes it, the trigger keeps a focus ring, and the
 * panel sits on a solid token like every other popover in the app.
 */
export interface InfoCopy {
  /** What the figure is called, repeated as the panel heading. */
  title: string;
  /** One or two short sentences. Plain language, no promises. */
  body: string;
  /** The exact expression behind the figure, in the venue's own terms. */
  formula?: string;
  /** Where the value is read from, e.g. a contract call. */
  source?: string;
}

export function InfoDot({
  title,
  body,
  formula,
  source,
  side = 'bottom',
  align = 'start',
  className,
  testId,
}: InfoCopy & {
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string;
  testId?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`What ${title.toLowerCase()} means`}
          data-testid={testId}
          className={cn(
            // The visual disc stays small enough to sit inside a 10px label
            // row; the tap target does not. The pseudo element carries the
            // 44px touch area (DESIGN-MOBILE.md) without taking any layout
            // space, and it is centred so it never covers a neighbouring dot.
            'hover-elevate relative inline-grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground md:size-5',
            // Held to 44px through MEDIUM: those widths are still touch under
            // the mobile contract. Only LG, which is mouse territory, shrinks.
            "before:absolute before:left-1/2 before:top-1/2 before:size-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-[''] lg:before:size-6",
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
            className,
          )}
        >
          <Info className="size-3" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side={side}
        align={align}
        className="glass-pop w-72 max-w-[calc(100vw-2rem)] p-3"
        data-testid={testId ? `${testId}-panel` : undefined}
      >
        <p className="mb-2 font-sans text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          {title}
        </p>
        <p className="text-[12px] leading-snug text-foreground/85">{body}</p>
        {formula ? (
          <p className="mt-2 rounded border border-border/60 bg-muted/30 px-2 py-1.5 font-mono text-[11px] leading-snug text-muted-foreground">
            {formula}
          </p>
        ) : null}
        {source ? (
          <p className="mt-2 border-t border-border/60 pt-2 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/70">
            {source}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
