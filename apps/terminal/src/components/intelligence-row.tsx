/**
 * MIDNAT INTELLIGENCE rail (Intelligence V2 §39-§43). A thin, fully
 * deterministic conditions line under the instrument strip: reference
 * state, quality, caps, funding and sentinel, graded NORMAL / WATCH /
 * ALERT from the same facts the risk engine trades on. No model output
 * here -- the desk's words live in the Inspector (MARKET tab) and on the
 * ticket card (ORDER tab), each labeled with its source. Fixed h-7: the
 * AI surface must never resize the terminal (P0.3 law, V2 §40).
 */
import { useEffect } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Market, SentinelState } from '@midnat/api-client-react';
import { refAgeLabel } from '@/components/reference-stat';
import { Button } from '@/components/ui/button';
import { fmtPct } from '@/lib/format';
import { useUnseenChange } from '@/lib/intelligence-changes';
import { registerPrimaryIntelligenceEntry } from '@/lib/intelligence-door';
import { cn } from '@/lib/utils';

/** Mirrors the server desk's FUNDING_ELEVATED flag threshold. */
const FUNDING_NOTABLE_HOURLY_PCT = 0.01;

export type RailSeverity = 'NORMAL' | 'WATCH' | 'ALERT';

/**
 * One line, worst condition first. ALERT means new exposure is blocked or
 * the sentinel says the feed itself is compromised; WATCH is a degraded
 * condition that changes the trading rules (caps, quality, funding);
 * NORMAL names the regime so quiet is a statement, not an absence.
 */
export function railReadout(
  market: Market,
  sentinel: SentinelState | undefined,
): { severity: RailSeverity; message: string } {
  const cap = `${Math.floor(market.maxLeverage)}x cap`;
  const age = refAgeLabel(market.referenceAgeSec);
  if (market.referenceState === 'STALE') {
    return {
      severity: 'ALERT',
      message: `Reference stale ${age} \u00b7 New exposure blocked \u00b7 Close and cancel stay available`,
    };
  }
  if (market.referenceState === 'UNAVAILABLE') {
    return {
      severity: 'ALERT',
      message:
        'Reference unavailable \u00b7 New exposure blocked \u00b7 Close and cancel stay available',
    };
  }
  if (!market.canOpen) {
    return {
      severity: 'ALERT',
      message:
        market.openBlockReason ??
        'New exposure blocked \u00b7 Close and cancel stay available',
    };
  }
  if (sentinel === 'ALERT') {
    return {
      severity: 'ALERT',
      message: 'Sentinel alert on the reference feed \u00b7 Details in Inspect',
    };
  }
  if (market.state === 'HALTED') {
    return { severity: 'WATCH', message: `Market halted \u00b7 ${cap}` };
  }
  if (market.referenceState === 'TRANSITIONING') {
    return {
      severity: 'WATCH',
      message: `Reference transitioning between sources \u00b7 ${cap}`,
    };
  }
  if (market.referenceState === 'AGING') {
    return { severity: 'WATCH', message: `Reference aging ${age} \u00b7 ${cap}` };
  }
  if (market.referenceQuality === 'LOW') {
    return { severity: 'WATCH', message: `Reference quality LOW \u00b7 ${cap}` };
  }
  if (sentinel === 'WATCH') {
    return {
      severity: 'WATCH',
      message: `Sentinel watch on the reference feed \u00b7 ${cap}`,
    };
  }
  // A funding rate the chain would not answer for is not a calm rate: say
  // nothing about funding rather than treating unknown as zero.
  const funding = market.fundingRateHourly;
  if (funding !== null && Math.abs(funding) >= FUNDING_NOTABLE_HOURLY_PCT) {
    return {
      severity: 'WATCH',
      message: `Funding elevated ${fmtPct(funding, { digits: 3 })} / 1h \u00b7 ${cap}`,
    };
  }
  const regime =
    market.state === 'WEEKEND'
      ? 'Weekend'
      : market.state === 'AFTER_HOURS'
        ? 'After hours'
        : 'Live';
  return {
    severity: 'NORMAL',
    message: `${regime} reference active \u00b7 Quality ${market.referenceQuality} \u00b7 ${cap}`,
  };
}

export function IntelligenceRow({
  symbol,
  market,
  sentinel,
  onInspect,
}: {
  symbol: string;
  market: Market | undefined;
  sentinel: SentinelState | undefined;
  onInspect: () => void;
}) {
  const readout = market ? railReadout(market, sentinel) : null;

  // §7: while this rail is on screen it IS the market-level Intelligence
  // entry, so the global orb stands down rather than duplicating it. The
  // rail declares itself instead of the orb testing for a page or a width,
  // which keeps the two in sync wherever the rail is or is not rendered.
  useEffect(() => registerPrimaryIntelligenceEntry(), []);

  // The attention signal follows the visible door (§46).
  const { unseen, acknowledge } = useUnseenChange(symbol);

  return (
    <div
      className="flex h-7 shrink-0 items-center gap-2.5 overflow-hidden border-t px-4 text-[11px]"
      data-testid="row-intelligence"
    >
      <span className="shrink-0 font-sans text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground md:text-[10px]">
        MIDNAT Intelligence
      </span>
      {readout ? (
        <>
          <span
            aria-hidden
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              readout.severity === 'ALERT'
                ? 'bg-short'
                : readout.severity === 'WATCH'
                  ? 'bg-warn'
                  : 'bg-long',
            )}
          />
          <span
            className={cn(
              'min-w-0 flex-1 truncate',
              readout.severity === 'ALERT'
                ? 'text-short'
                : readout.severity === 'WATCH'
                  ? 'text-warn'
                  : 'text-muted-foreground',
            )}
            data-testid="text-intelligence-conditions"
          >
            {readout.message}
          </span>
        </>
      ) : (
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          loading {symbol} conditions
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="relative ml-auto h-5 shrink-0 gap-0.5 px-1.5 text-[11px]"
        onClick={() => {
          acknowledge();
          onInspect();
        }}
        data-testid="button-intelligence-inspect"
      >
        {unseen ? (
          <span
            data-testid="badge-intelligence-inspect"
            className="absolute -left-0.5 top-0.5 size-1.5 rounded-full bg-primary dark:bg-accent-bright"
          >
            <span className="sr-only">New market change recorded</span>
          </span>
        ) : null}
        Inspect
        <ChevronRight className="size-3" aria-hidden />
      </Button>
    </div>
  );
}
