/**
 * The Ref stat in the instrument strip: the reference provenance surface
 * (V2 directive). Shows the reference price with a policy-state dot; the
 * popover carries the exact source record: provider, feed, kind, coverage,
 * age, and mark divergence. STALE and AGING are said out loud with their
 * age, TRANSITIONING while a source bridge converges, and a blocked market
 * shows the policy's WHAT/WHY/NEXT reason verbatim. The terminal never
 * silently substitutes a reference, and never calls a single feed an index.
 */
import type { Market } from '@midnat/api-client-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { fmtPrice } from '@/lib/format';
import { cn } from '@/lib/utils';

const KIND_LABELS: Record<string, string> = {
  TOKENIZED_24_7: '24/7 Tokenized Equity',
  EQUITY_SESSION: 'Listed Equity Reference',
  SIM: 'Labeled simulator, no external feed',
};

const STATE_META: Record<
  string,
  { dot: string; cls: string; label: string }
> = {
  CURRENT: { dot: 'bg-long', cls: 'text-long', label: 'CURRENT' },
  AGING: { dot: 'bg-warn', cls: 'text-warn', label: 'AGING' },
  TRANSITIONING: { dot: 'bg-warn', cls: 'text-warn', label: 'TRANSITIONING' },
  STALE: { dot: 'bg-warn', cls: 'text-warn', label: 'STALE' },
  UNAVAILABLE: { dot: 'bg-short', cls: 'text-short', label: 'UNAVAILABLE' },
};

/** Age of the reference print: "12s" / "34m" / "21.9h" */
export function refAgeLabel(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '--';
  const s = Math.max(0, sec);
  if (s < 90) return `${Math.round(s)}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 font-sans text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
        {label}
      </span>
      <span className="min-w-0 truncate text-right font-mono text-xs tabular-nums">
        {children}
      </span>
    </div>
  );
}

export function ReferenceStat({ market }: { market: Market }) {
  const meta = STATE_META[market.referenceState] ?? STATE_META.UNAVAILABLE!;
  const src = market.referenceSource;
  const d = market.divergenceBps;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Reference source details"
          data-testid="stat-reference"
          className="hover-elevate -mx-1 flex shrink-0 flex-col justify-center gap-0.5 rounded px-1 text-left"
        >
          <span className="flex items-center gap-1.5 font-sans text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
            Ref
            <span aria-hidden className={cn('size-1.5 rounded-full', meta.dot)} />
          </span>
          <span
            data-testid="text-ref-price"
            className="font-mono text-[13px] leading-none tabular-nums"
          >
            {market.referencePrice !== null ? fmtPrice(market.referencePrice) : '--'}
            {market.referenceState !== 'CURRENT' ? (
              <span className={cn('ml-1 text-[10px]', meta.cls)}>
                {market.referenceState === 'UNAVAILABLE'
                  ? 'n/a'
                  : refAgeLabel(market.referenceAgeSec)}
              </span>
            ) : null}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="glass-pop w-72 p-3"
        data-testid="popover-reference-source"
      >
        <p className="mb-2 font-sans text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
          Reference source
        </p>
        <div className="space-y-1.5">
          <Row label="State">
            <span className={meta.cls}>
              {meta.label}
              {market.referenceAgeSec !== null
                ? ` \u00b7 ${refAgeLabel(market.referenceAgeSec)}`
                : ''}
            </span>
          </Row>
          <Row label="Quality">
            <span
              data-testid="text-ref-quality"
              className={
                market.referenceQuality === 'HIGH'
                  ? 'text-long'
                  : market.referenceQuality === 'MODERATE'
                    ? undefined
                    : 'text-warn'
              }
            >
              {market.referenceQuality}
            </span>
          </Row>
          <Row label="Provider">{src.provider}</Row>
          <Row label="Feed">{src.feedSymbol}</Row>
          <Row label="Kind">{KIND_LABELS[src.feedKind] ?? src.feedKind}</Row>
          <Row label="Coverage">
            {market.referenceCoverage === '24_7'
              ? '24/7 tokenized feed'
              : 'US listed sessions only'}
          </Row>
          <Row label="Mark vs ref">
            {d !== null ? (
              <span>
                {d >= 0 ? '+' : ''}
                {d.toFixed(1)} bps
              </span>
            ) : (
              '--'
            )}
          </Row>
        </div>
        {!market.canOpen && market.openBlockReason ? (
          <p className="mt-2 border-t border-border/60 pt-2 text-[11px] leading-snug text-muted-foreground">
            {market.openBlockReason} The mark holds flat against the last
            validated reference; nothing is fabricated on top of it.
          </p>
        ) : market.referenceState === 'AGING' ? (
          <p className="mt-2 border-t border-border/60 pt-2 text-[11px] leading-snug text-muted-foreground">
            No new print for 30s+. Leverage caps are halved until the feed
            refreshes; if it stays quiet, new exposure pauses at 180s.
          </p>
        ) : market.referenceState === 'TRANSITIONING' ? (
          <p className="mt-2 border-t border-border/60 pt-2 text-[11px] leading-snug text-muted-foreground">
            The reference source just changed. The mark converges under a
            bounded bridge -- no snaps -- and liquidations stay suppressed
            until mark and reference agree.
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
