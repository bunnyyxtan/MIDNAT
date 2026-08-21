/**
 * The one place fair use is ever mentioned to a trader.
 *
 * It appears only when an answer was actually affected, or when the
 * allowance is nearly spent, and it disappears again the moment it stops
 * being true. There is deliberately no meter, no counter and no percentage:
 * a number on screen turns curiosity into budgeting, which is the behaviour
 * this whole layer exists to protect.
 */
import type { IntelligenceUsage } from '@midnat/api-client-react';
import { usageNoteCopy } from '@/lib/usage-copy';
import { cn } from '@/lib/utils';

export function UsageNote({ usage }: { usage: IntelligenceUsage | undefined }) {
  const copy = usageNoteCopy(usage);
  if (!copy) return null;

  return (
    <p
      className={cn(
        'intel-prose-sm',
        copy.tone === 'limited'
          ? 'border-l-2 border-warn/40 pl-2 text-muted-foreground'
          : 'text-muted-foreground/80',
      )}
      data-testid={`text-usage-${copy.tone}`}
    >
      {copy.text}
    </p>
  );
}
