/**
 * The MIDNAT orb (V3 closure §43-§47, V3 UX Repair §3/§7).
 *
 * A door, not a chat app. It is the seam mark -- the same glyph as the
 * wordmark -- inside a quiet glass disc: no PFP, no robot face, no support
 * bubble, no sparkles, no glowing brain. Clicking it opens whichever
 * Inspector the current page owns, in that page's inferred context, with
 * the composer focused. It renders only where a door is registered.
 *
 * Placement is layout-derived, not decorative (§45-§47). The desktop
 * terminal has no free floating corner: bottom-right is the order ticket,
 * the chart's right edge is the price axis, the chart body carries
 * drawings, and the bottom row is the positions panel. The sticky header
 * covers none of them, so the orb lives there -- and it lives there on a
 * phone too. A floating orb above the dock was tried and rejected: it sat
 * on top of live market numbers, and MIDNAT does not cover a number with a
 * button. The header is always visible (sticky at every width), so one
 * position serves both form factors and the trader always knows where the
 * door is.
 *
 * It is the GLOBAL door, and it yields (§7). Where the page already owns an
 * always-visible market-level entry -- the trade rail at medium and expanded
 * -- the orb hides rather than becoming a second copy of the same product.
 * On trade compact, portfolio and vault no such entry is mounted, so the orb
 * is the door. The badge follows whichever door is visible, so the rail
 * carries it when the orb stands down.
 */
import { useCallback } from 'react';
import { SeamMark } from '@/components/seam-mark';
import { useUnseenChange } from '@/lib/intelligence-changes';
import {
  useHasPrimaryIntelligenceEntry,
  useIntelligenceDoor,
} from '@/lib/intelligence-door';
import { cn } from '@/lib/utils';

export function IntelligenceOrb({ className }: { className?: string }) {
  const door = useIntelligenceDoor();
  const suppressed = useHasPrimaryIntelligenceEntry();
  const { unseen, acknowledge } = useUnseenChange(door?.symbol, {
    enabled: !suppressed,
  });

  const onClick = useCallback(() => {
    acknowledge();
    door?.open();
  }, [door, acknowledge]);

  if (!door || suppressed) return null;

  return (
    <button
      type="button"
      data-testid="button-intelligence-orb"
      aria-label="Ask MIDNAT"
      onClick={onClick}
      className={cn(
        // 44px on a phone (touch target), 40px in the desktop header rail:
        // both inside the §43 band, neither big enough to read as a mascot.
        'hover-elevate group relative grid size-11 shrink-0 place-items-center lg:size-10',
        'rounded-full border border-border/60 bg-secondary/40 text-foreground/80',
        'transition-colors hover:text-foreground focus-visible:outline-none',
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        className,
      )}
    >
      <SeamMark size={18} />
      {unseen ? (
        <span
          data-testid="badge-intelligence-orb"
          className="absolute right-1 top-1 size-1.5 rounded-full bg-primary ring-2 ring-background dark:bg-accent-bright"
        >
          <span className="sr-only">New market change recorded</span>
        </span>
      ) : null}
    </button>
  );
}
