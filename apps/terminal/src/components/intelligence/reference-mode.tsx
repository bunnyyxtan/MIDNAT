/**
 * REFERENCE mode body (V3 closure §21, V3 UX Repair §32).
 *
 * Reference mode is not a database debugger. The default view answers six
 * questions and stops: what source is active, how fresh, how healthy, what
 * regime, what changed, what happens next. Feed IDs, hashes, redemption-rate
 * mechanics and the raw source-update record are real and stay reachable,
 * but they live behind SOURCE DETAILS -- they were what turned this panel
 * into a horizontally scrolling data dump. Deep cryptographic provenance is
 * Verify's job (§33), not this panel's.
 *
 * Exact server truth from the reference health report; nothing derived,
 * nothing invented.
 */
import { useState } from 'react';
import {
  useGetIntelligenceChanges,
  getGetIntelligenceChangesQueryKey,
  useGetReferenceHealth,
  getGetReferenceHealthQueryKey,
  type Market,
  type MarketStateReport,
} from '@midnat/api-client-react';
import {
  Disclosure,
  FactGroup,
  Hash,
  KV,
  Note,
  SectionLabel,
  feedKindLabel,
  providerLabel,
  qualityCls,
  refStateCls,
  sentinelCls,
} from '@/components/intelligence/bits';
import {
  IntegrityEvidenceRows,
  reasonLabel,
  severityCls,
  useAssetIntegrity,
  verdictFor,
} from '@/components/intelligence/integrity';
import { ChangeRows } from '@/components/intelligence/what-changed';
import { timeAgo } from '@/lib/format';
import { useNow } from '@/lib/use-now';

/** "Listed reference eligible in 14h" -- the honest next-state sentence. */
function nextLabel(report: MarketStateReport | undefined, now: number): string | null {
  const next = report?.nextTransition;
  if (!next) return null;
  const inSec = Math.max(0, next.at - now);
  if (inSec === 0) return `${next.regime} reference eligible now`;
  const h = Math.floor(inSec / 3600);
  const m = Math.floor((inSec % 3600) / 60);
  const when = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return `${next.regime} reference in ${when}`;
}

export function ReferenceMode({
  open,
  symbol,
  market,
  report,
}: {
  open: boolean;
  symbol: string;
  market: Market | undefined;
  /** Regime + next transition come from the market state report. */
  report?: MarketStateReport | undefined;
}) {
  const now = useNow(30_000);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const integrity = useAssetIntegrity(open);
  const verdict = verdictFor(integrity.data, symbol);
  const health = useGetReferenceHealth({
    query: {
      queryKey: getGetReferenceHealthQueryKey(),
      enabled: open,
      refetchInterval: open ? 15_000 : false,
    },
  });
  const changesParams = { symbol, windowSec: 3600 };
  const changes = useGetIntelligenceChanges(changesParams, {
    query: {
      queryKey: getGetIntelligenceChangesQueryKey(changesParams),
      enabled: open,
      refetchInterval: open ? 30_000 : false,
    },
  });

  const healthReport = health.data;
  const item = healthReport?.markets.find((m) => m.symbol === symbol);
  const findings = (healthReport?.findings ?? []).filter(
    (f) => f.active && (f.scope === 'GLOBAL' || f.scope === symbol),
  );
  const sourceEvents = (changes.data?.events ?? []).filter(
    (e) => e.kind === 'SOURCE' || e.kind === 'REFERENCE_STATE',
  );

  if (health.isError) {
    return <Note>Reference health unavailable. The engine did not answer.</Note>;
  }
  if (!healthReport || !item) {
    return <Note>Loading reference health…</Note>;
  }

  const regime = report?.regime ?? market?.state;
  const next = nextLabel(report, now);

  return (
    <div className="space-y-5" data-testid="section-reference">
      {/*
        The officer's verdict leads this panel because it is the answer the
        rows below are evidence for. It is placed here rather than in a tab of
        its own on purpose: integrity IS the reference story, and splitting the
        judgement from the facts it was signed over would let a reader take one
        without the other.
      */}
      {verdict ? (
        <section className="space-y-2" data-testid="section-integrity">
          <SectionLabel>Asset integrity</SectionLabel>
          {/*
            The verdict and the sentences that justify it are ONE object. Left
            loose on the panel ground they read as four unrelated lines, and
            the severity -- the single most important word on this surface --
            carried no more weight than the prose under it.
          */}
          <FactGroup>
            <div className="flex items-baseline justify-between gap-3">
              <span
                className={`font-mono text-sm uppercase tracking-wide ${severityCls(verdict.severity)}`}
                data-testid="text-integrity-severity"
                data-severity={verdict.severity}
              >
                {verdict.severity}
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                {verdict.source === 'MODEL' ? 'reviewed' : 'deterministic'}
                {' · '}
                {timeAgo(verdict.timestamp, now)} ago
              </span>
            </div>
            <p className="intel-prose-sm text-foreground/90" data-testid="text-integrity-finding">
              {verdict.finding}
            </p>
            {/*
              A severity word alone is just a colour. WATCH reads as an error
              to a trader unless the panel also says what it changes for them
              right now, so the policy the verdict was signed over is stated
              here rather than left inside the evidence disclosure. This does
              not soften the severity: it is the same canOpen and leverage cap
              the hash commits to, printed where the word is read.
            */}
            <Note testId="text-integrity-effect" className="text-muted-foreground/80">
              {verdict.evidence.canOpen
                ? `Trading is open on this market at up to ${verdict.evidence.effectiveMaxLeverage}x.`
                : `Opening new exposure on this market is blocked: ${reasonLabel(verdict.evidence.blockCode)}.`}
            </Note>
            {/*
              The floor is the whole safety argument, so it is stated rather than
              implied. The officer can raise severity and must justify it; it can
              never publish below what the engine computed from evidence.
            */}
            <Note testId="text-integrity-floor" className="text-muted-foreground/80">
              {verdict.escalated
                ? `Engine floor ${verdict.floor.toLowerCase()}. The officer raised this above the floor; it can never publish below it.`
                : `Engine floor ${verdict.floor.toLowerCase()}, matched by the officer. The officer can raise this floor, never lower it.`}
            </Note>
            {verdict.reasons.length > 0 ? (
              <Note>Drivers: {verdict.reasons.map(reasonLabel).join(', ')}.</Note>
            ) : null}
          </FactGroup>
          <Disclosure
            label="Signed evidence"
            open={evidenceOpen}
            onToggle={() => setEvidenceOpen((v) => !v)}
            testId="disclosure-integrity-evidence"
          >
            <div className="space-y-2 pt-2">
              <IntegrityEvidenceRows evidence={verdict.evidence} />
              <FactGroup>
                <Hash
                  label="Evidence hash"
                  value={verdict.evidenceHash}
                  testId="text-integrity-evidence-hash"
                />
                <Hash
                  label="Finding hash"
                  value={verdict.findingHash}
                  testId="text-integrity-finding-hash"
                />
                <Note className="text-muted-foreground/80">
                  This verdict is signed by the same oracle key the anchor
                  contract registers on chain. Verify recovers it in your browser.
                </Note>
              </FactGroup>
            </div>
          </Disclosure>
        </section>
      ) : null}

      <section className="space-y-2">
        <SectionLabel>Reference</SectionLabel>
        {/*
          One pane, one hairline per fact. Each qualifying sentence is a Note,
          so it hangs off the row it explains instead of floating between two
          rows that both look equally likely to own it.
        */}
        <FactGroup>
          {/* SOURCE: who is pricing this market, in one row plus one line. */}
          <KV
            label="Source"
            value={`${providerLabel(healthReport.provider)} · ${item.feedSymbol}`}
            testId="text-reference-source"
          />
          <Note>{feedKindLabel(item.feedKind, symbol)}</Note>
          {/* STATE: freshness and health read together, never apart. */}
          <KV
            label="State"
            value={
              <span className={refStateCls(item.referenceState)}>
                {item.referenceState}
                {item.ageSec !== null ? (
                  <span className="text-muted-foreground"> · {item.ageSec}s</span>
                ) : null}
              </span>
            }
            testId="text-reference-freshness"
          />
          <KV
            label="Quality"
            value={<span className={qualityCls(item.quality.state)}>{item.quality.state}</span>}
            testId="text-reference-quality"
          />
          {item.quality.reasons.map((r) => (
            <Note key={r}>{r}</Note>
          ))}
          <KV
            label="Mark / reference"
            value={
              item.divergence
                ? `${item.divergence.bps > 0 ? '+' : ''}${item.divergence.bps.toFixed(1)} bps`
                : '--'
            }
            testId="text-reference-divergence"
          />
          <KV label="Regime" value={regime ?? '--'} testId="text-reference-regime" />
          <KV
            label="Sentinel"
            value={
              <span className={sentinelCls(healthReport.sentinel)}>
                {healthReport.sentinel}
              </span>
            }
            testId="text-reference-sentinel"
          />
          {next ? <KV label="Next" value={next} testId="text-reference-next" /> : null}
          {/* Engine findings close the pane: they qualify the rows above, and
              outside it they were the loosest text on the whole panel. */}
          {findings.slice(0, 3).map((f) => (
            <Note key={`${f.code}-${f.scope}`}>{f.message}</Note>
          ))}
        </FactGroup>
      </section>

      {sourceEvents.length > 0 ? (
        <section className="space-y-2">
          <SectionLabel>What changed</SectionLabel>
          <ChangeRows rows={sourceEvents} />
        </section>
      ) : null}

      {/* §32: everything below is real and reachable, and none of it is
          needed to answer "can I trust this price right now". */}
      <section className="space-y-2">
        <Disclosure
          label="Source details"
          open={detailsOpen}
          onToggle={() => setDetailsOpen((v) => !v)}
          testId="button-source-details"
        >
          <FactGroup className="mt-2">
            <KV label="Provider" value={providerLabel(healthReport.provider)} />
            <KV label="Feed kind" value={item.feedKind} />
            <KV label="Feed symbol" value={item.feedSymbol} testId="text-reference-feed-symbol" />
            <KV
              // Provider price uncertainty, not system self-assessment.
              label="Confidence band"
              value={item.confBps !== null ? `${item.confBps.toFixed(1)} bps` : '--'}
            />
            <KV label="Data state" value={item.dataState} />
            {item.rr ? (
              <>
                <KV
                  label="Redemption rate"
                  value={`${item.rr.value.toFixed(4)} shares`}
                  testId="text-reference-rr"
                />
                <KV
                  label="RR deviation"
                  value={`${item.rr.deviationBps > 0 ? '+' : ''}${item.rr.deviationBps.toFixed(1)} bps`}
                />
                <KV label="RR published" value={`${timeAgo(item.rr.publishTime, now)} ago`} />
              </>
            ) : (
              <KV label="Redemption rate" value="No observation" />
            )}
            {sourceEvents.length === 0 ? (
              <KV label="Source history" value="No transition in 60m" />
            ) : null}
            <Note className="text-muted-foreground/80">{healthReport.rrNote}</Note>
          </FactGroup>
        </Disclosure>
      </section>
    </div>
  );
}
