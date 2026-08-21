/**
 * MARKET mode body (V3 closure §12-§16): MARKET READ, WHAT CHANGED,
 * MARKET STRUCTURE, EXECUTION, NEXT, REFERENCE. Sections and compact rows,
 * never stacked card soup. Every value is server truth; the desk reads are
 * clearly attributed; nothing here invents status.
 *
 * Funding and open interest are the exception to "server truth": they are
 * settlement facts the clearing house owns, so they come from the chain read
 * the trade surfaces use. The paper engine's copies describe database rows
 * the protocol never settles against, and printing them here put two
 * different open-interest figures for one market on one product.
 */
import type {
  AiAssessment,
  Market,
  MarketStateReport,
} from '@midnat/api-client-react';
import {
  FactGroup,
  FlagChips,
  KV,
  Note,
  SectionLabel,
  feedKindLabel,
  providerLabel,
  qualityCls,
  refStateCls,
  sentinelCls,
} from '@/components/intelligence/bits';
import { WhatChangedSection } from '@/components/intelligence/what-changed';
import { useChainMarketStats } from '@/lib/chain/market-stats';
import { fmtDurationShort, fmtPct, fmtPrice, fmtUsdCompact } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';
import { isReferenceOnly } from '@/lib/market-listing';

const NEXT_REGIME_LABELS: Record<string, string> = {
  LIVE: 'Listed session',
  AFTER_HOURS: 'After hours',
  WEEKEND: 'Weekend reference',
  HALTED: 'Halted',
};

/** Leaf countdown so the 30s tick never rerenders the mode body (§57). */
function NextRow({ regime, at }: { regime: string; at: number }) {
  const now = useNow(30_000);
  if (at * 1000 <= now) return null;
  return (
    <section className="space-y-2">
      <SectionLabel>Next</SectionLabel>
      <FactGroup>
      <KV
        label={NEXT_REGIME_LABELS[regime] ?? regime.replaceAll('_', ' ')}
        value={fmtDurationShort(at, now)}
        testId="text-next-transition"
      />
      </FactGroup>
    </section>
  );
}

const EXECUTION_CLS: Record<string, string> = {
  ORDERLY: 'text-long',
  ELEVATED: 'text-warn',
  RESTRICTED: 'text-short',
  UNAVAILABLE: 'text-short',
};

export function MarketMode({
  open,
  symbol,
  market,
  assessment,
  deskFailed,
  report,
  capReason,
  onOpenReference,
}: {
  open: boolean;
  symbol: string;
  market: Market | undefined;
  assessment: AiAssessment | undefined;
  deskFailed: boolean;
  report: MarketStateReport | undefined;
  capReason: string | null | undefined;
  onOpenReference: () => void;
}) {
  const conditions = report?.conditions?.find((c) => c.symbol === symbol);
  const nextTransition = report?.nextTransition;
  const chain = useChainMarketStats(symbol);

  return (
    <div className="space-y-5">
      {/* MARKET READ (§13): the desk's 1-3 factual sentences, attributed. */}
      <section className="space-y-2">
        <SectionLabel>Market read</SectionLabel>
        {deskFailed ? (
          <p className="text-xs text-warn" data-testid="banner-desk-unreachable">
            Desk unreachable. The deterministic surfaces below stay live.
          </p>
        ) : null}
        {market && isReferenceOnly(market) ? (
          // Deliberately no desk read. The clearing house does not carry this
          // market, so there is nothing to trade against and nothing to
          // interpret -- absence here is a decision, not a service warming up.
          // This also outranks a stale cached assessment, which would put
          // trade-shaped prose on a market no position can be opened against.
          <p className="intel-prose text-muted-foreground" data-testid="text-desk-not-listed">
            {market.openBlockReason ?? 'MIDNAT does not list this market.'} Desk analysis covers the
            markets the clearing house carries.
          </p>
        ) : assessment ? (
          <>
            <p className="text-[15px] leading-snug md:text-[13px]" data-testid="text-inspector-headline">
              {assessment.marketRead}
            </p>
            {assessment.whatMatters ? (
              <p className="intel-prose text-foreground/85">
                {assessment.whatMatters}
              </p>
            ) : null}
            {assessment.conditionChange ? (
              <p className="intel-prose text-muted-foreground">
                {assessment.conditionChange}
              </p>
            ) : null}
            <p
              className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground md:text-[10px] md:text-muted-foreground/70"
              data-testid="text-inspector-source"
            >
              {assessment.source === 'MODEL' ? 'Verified analysis' : 'Deterministic read'}
            </p>
            <FlagChips flags={assessment.riskFlags} />
          </>
        ) : !deskFailed ? (
          <Note>Waiting for the desk…</Note>
        ) : null}
      </section>

      <WhatChangedSection symbol={symbol} open={open} />

      {/* MARKET STRUCTURE: the deterministic condition rows. */}
      <section className="space-y-2">
        <SectionLabel>Market structure</SectionLabel>
        {market ? (
          <FactGroup>
            <KV
              label="Regime"
              value={market.state.replaceAll('_', ' ')}
              testId="text-structure-regime"
            />
            <KV
              label="Reference"
              value={
                <span className={refStateCls(market.referenceState)}>
                  {market.referenceState}
                  {market.referenceAgeSec !== null ? (
                    <span className="text-muted-foreground"> · {market.referenceAgeSec}s</span>
                  ) : null}
                </span>
              }
              testId="text-structure-reference"
            />
            <KV
              label="Quality"
              value={
                <span className={qualityCls(market.referenceQuality)}>
                  {market.referenceQuality}
                </span>
              }
            />
            <KV
              label="Leverage cap"
              value={`${market.maxLeverage}x of ${market.maxLeverageLive}x live`}
              testId="text-structure-cap"
            />
            {capReason ? <Note>{capReason}</Note> : null}
            <KV
              label="Funding 1h"
              value={fmtPct(chain.fundingPctHourly, { signed: true, digits: 4 })}
              testId="text-structure-funding"
            />
            <KV
              label="Mark vs ref"
              value={
                market.divergenceBps !== null
                  ? `${market.divergenceBps > 0 ? '+' : ''}${market.divergenceBps.toFixed(1)} bps`
                  : '--'
              }
            />
            <KV
              label="OI long / short"
              value={
                chain.oiLongUsd === null || chain.oiShortUsd === null
                  ? '--'
                  : `${fmtUsdCompact(chain.oiLongUsd)} / ${fmtUsdCompact(chain.oiShortUsd)}`
              }
              testId="text-structure-oi"
            />
            {!market.canOpen && market.openBlockReason ? (
              <Note tone="warn" testId="text-open-block">
                {market.openBlockReason}
              </Note>
            ) : null}
          </FactGroup>
        ) : (
          <Note>Market unavailable.</Note>
        )}
      </section>

      {/* EXECUTION (§15): server classification only, never invented. */}
      {conditions ? (
        <section className="space-y-2">
          <SectionLabel>Execution</SectionLabel>
          <p
            className={cn(
              'font-mono text-xs font-medium uppercase tracking-[0.08em]',
              EXECUTION_CLS[conditions.state] ?? 'text-muted-foreground',
            )}
            data-testid="text-execution-state"
          >
            {conditions.state}
          </p>
          {conditions.reasons.map((r) => (
            <Note key={r}>{r}</Note>
          ))}
        </section>
      ) : null}

      {nextTransition ? <NextRow regime={nextTransition.regime} at={nextTransition.at} /> : null}

      {/* REFERENCE summary; the full layer lives in the Reference tab. */}
      <section className="space-y-2">
        <SectionLabel>Reference</SectionLabel>
        {market ? (
          <div className="space-y-2">
            <FactGroup>
            <KV
              label="Source"
              value={feedKindLabel(market.referenceSource.feedKind, symbol)}
            />
            <KV
              label="Feed"
              value={`${providerLabel(market.referenceSource.provider)} · ${market.referenceSource.feedSymbol}`}
            />
            <KV
              label="Reference price"
              value={market.referencePrice !== null ? fmtPrice(market.referencePrice) : '--'}
            />
            </FactGroup>
            <button
              type="button"
              data-testid="button-open-reference"
              onClick={onOpenReference}
              className="hover-elevate rounded-md border border-border/60 px-2.5 py-1.5 text-[11px] text-muted-foreground"
            >
              Open Reference →
            </button>
          </div>
        ) : (
          <Note>Market unavailable.</Note>
        )}
      </section>
    </div>
  );
}
