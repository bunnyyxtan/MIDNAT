/**
 * Elapsed-time readout for work that is genuinely in flight.
 *
 * Beautiful UI's Loading State replaces the usual bouncing dots with a
 * running elapsed counter, which is the one idea from that primitive worth
 * taking: it reports a real quantity instead of performing activity. The
 * shimmering pixel grid it ships with is loading theatre and is not adapted.
 *
 * Two laws hold this component's shape:
 *
 * 1. It is a LEAF. The clock lives here, so a 10Hz tick re-renders this text
 *    node and nothing else -- not the answer body, not the Inspector, and
 *    above all not the chart. Never lift this state to a parent.
 * 2. It counts from the request's real start (`pending.startedAtMs`, set by
 *    the Ask reducer when the request was actually dispatched), not from the
 *    moment this component mounted. A remount must not restart the clock, or
 *    the number stops being the truth about how long the engine has taken.
 */
import { useEffect, useState } from 'react';
import { useRenderProbe } from '@/lib/render-probe';
import { cn } from '@/lib/utils';

export function Elapsed({
  startedAtMs,
  className,
}: {
  startedAtMs: number;
  className?: string;
}) {
  useRenderProbe('askElapsed');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(id);
  }, []);

  const seconds = Math.max(0, (now - startedAtMs) / 1000);

  return (
    <span
      // The surrounding status line is what gets announced. A number changing
      // ten times a second is noise in a screen reader, so the readout itself
      // stays out of the accessibility tree.
      aria-hidden
      className={cn('shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/70', className)}
    >
      {seconds.toFixed(1)}s
    </span>
  );
}
