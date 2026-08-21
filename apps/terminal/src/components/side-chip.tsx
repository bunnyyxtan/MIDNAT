import { cn } from '@/lib/utils';

/** LONG/SHORT tag, shared by tables, cards, and sheets. */
export function SideChip({ side }: { side: 'LONG' | 'SHORT' }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded px-1.5 font-mono text-[10px] font-semibold tracking-wide',
        side === 'LONG' ? 'bg-long/12 text-long' : 'bg-short/12 text-short',
      )}
    >
      {side}
    </span>
  );
}
