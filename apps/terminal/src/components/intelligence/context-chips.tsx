/**
 * Deterministic context chips (Beautiful UI Tool Chips, adapted -- §24-§25).
 *
 * The derivation rule -- and the reasoning behind it -- lives in
 * lib/context-chips.ts. This file is presentation only.
 *
 * The chips are intentionally NOT interactive. Answers already carry real
 * action chips ("View proof", "Connect wallet"); making these clickable too
 * would put two different kinds of affordance side by side wearing the same
 * silhouette, and the trader would have to click one to learn the difference.
 */
import type { AskAnswer } from '@midnat/api-client-react';
import { contextChipsFor } from '@/lib/context-chips';

export function ContextChips({ answer }: { answer: AskAnswer }) {
  const chips = contextChipsFor(answer);
  if (chips.length === 0) return null;

  return (
    <div
      className="flex flex-wrap gap-1"
      aria-label="Context used for this answer"
      data-testid="context-chips"
    >
      {chips.map((c) => (
        <span
          key={c}
          data-testid={`chip-context-${c.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
          className="rounded border border-border/50 px-1.5 py-0.5 text-[11px] text-muted-foreground md:text-[10px]"
        >
          {c}
        </span>
      ))}
    </div>
  );
}
