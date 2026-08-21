/**
 * ORDER mode body (V3 closure §17): ORDER READ / STRUCTURE / EXECUTION /
 * MARKET CONTEXT / SENSITIVITY from the server's read sentences, plus the
 * trimmed deterministic essentials. Facts already visible in the ticket are
 * never narrated again (§42 purge of verbose Order Facts).
 *
 * Freshness law (§4-§7): the status line always names its age; OUTDATED
 * names its reasons; world-moved staleness regenerates only through the
 * user's "Refresh analysis".
 */
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  AnalyzedAgo,
  Disclosure,
  FactGroup,
  FlagChips,
  KV,
  Note,
  SectionLabel,
} from '@/components/intelligence/bits';
import { UsageNote } from '@/components/intelligence/usage-note';
import { fmtPct } from '@/lib/format';
import { staleReasonsLabel } from '@/lib/intelligence-freshness';
import { useOrderIntel } from '@/lib/use-order-intelligence';
import { cn } from '@/lib/utils';

export function OrderMode({ symbol }: { symbol: string }) {
  const intel = useOrderIntel();
  const [factsOpen, setFactsOpen] = useState(false);
  if (!intel) return null;
  const { state, refresh } = intel;
  const result = state.result;
  const analyzing = state.status === 'ANALYZING';
  // An analyzable ticket with no words on it. Reached once this market has
  // been analyzed before: the desk no longer reads a rewritten ticket on its
  // own, so the action to read it has to be here.
  const canAnalyze = state.status === 'EMPTY' && state.valid;

  const readRows = result
    ? ([
        ['Structure', result.read.structure],
        ['Execution', result.read.execution],
        ['Market context', result.read.marketContext],
        ['Sensitivity', result.read.sensitivity],
      ] as const)
    : null;

  const facts = result?.factPack;

  return (
    <div className="space-y-5">
      {/* Status line: never a naked CURRENT (§4). */}
      <section className="space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <p
            className={cn(
              'font-mono text-[11px] font-medium uppercase tracking-[0.08em]',
              state.status === 'CURRENT' && 'text-long',
              state.status === 'OUTDATED' && 'text-warn',
              state.status === 'UNAVAILABLE' && 'text-warn',
              (analyzing || state.status === 'EMPTY') && 'text-muted-foreground',
            )}
            data-testid="text-inspector-order-status"
          >
            {state.status === 'CURRENT' && result ? (
              <>
                Current · <AnalyzedAgo generatedAt={result.snapshot.generatedAt} />
              </>
            ) : state.status === 'OUTDATED' && result ? (
              <>
                Outdated · <AnalyzedAgo generatedAt={result.snapshot.generatedAt} />
              </>
            ) : analyzing ? (
              'Analyzing'
            ) : state.status === 'EMPTY' ? (
              canAnalyze ? (
                'Not analyzed'
              ) : (
                'No order to analyze'
              )
            ) : state.unavailableKind === 'RATE_LIMITED' ? (
              'At capacity'
            ) : (
              'Unavailable'
            )}
          </p>
          {result || state.status === 'UNAVAILABLE' || canAnalyze ? (
            <button
              type="button"
              data-testid="button-refresh-analysis"
              onClick={refresh}
              disabled={analyzing}
              className={cn(
                'hover-elevate flex items-center gap-1.5 rounded-md border border-border/70 px-2 py-1 text-[11px] font-medium',
                analyzing && 'opacity-50',
              )}
            >
              <RefreshCw className={cn('size-3', analyzing && 'motion-safe:animate-spin')} aria-hidden />
              {result ? 'Refresh analysis' : 'Analyze'}
            </button>
          ) : null}
        </div>
        {state.status === 'OUTDATED' && state.staleReasons.length > 0 ? (
          <Note testId="text-stale-reasons">{staleReasonsLabel(state.staleReasons)}</Note>
        ) : null}
        {result ? (
          <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground md:text-[10px] md:text-muted-foreground/70">
            {result.source === 'MODEL' ? 'Verified analysis' : 'Deterministic checks'} ·{' '}
            {result.stateLabel}
          </p>
        ) : null}
      </section>

      {analyzing && !result ? (
        <p
          role="status"
          className="text-xs text-muted-foreground motion-safe:animate-pulse"
        >
          Analyzing current {symbol} state...
        </p>
      ) : null}
      {state.status === 'EMPTY' ? (
        <Note>
          {canAnalyze
            ? 'This order has not been read. Analyze reads it against live conditions.'
            : 'Set side, collateral and leverage before the desk can read the ticket.'}
        </Note>
      ) : null}
      {result ? <UsageNote usage={result.usage} /> : null}
      {state.status === 'UNAVAILABLE' ? (
        <Note>
          {state.unavailableKind === 'RATE_LIMITED'
            ? 'The desk is at capacity right now. Refresh analysis to retry.'
            : 'The desk could not analyze this order. Deterministic checks in the ticket remain live.'}
        </Note>
      ) : null}

      {readRows ? (
        <section
          className={cn('space-y-3', state.status === 'OUTDATED' && 'opacity-60')}
          data-testid="section-order-read"
        >
          <SectionLabel>Order read</SectionLabel>
          {readRows.map(([label, sentence]) => (
            <div key={label} className="space-y-0.5">
              <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground md:text-[10px] md:text-muted-foreground/70">
                {label}
              </p>
              <p
                className="intel-prose"
                data-testid={label === 'Structure' ? 'text-inspector-order-headline' : undefined}
              >
                {sentence}
              </p>
            </div>
          ))}
          {/* §9, §36: when model prose is rejected the deterministic read is
              rendered exactly like any other read. No banner, no rule id, no
              "fallback" language. The rejection is a server-side event and
              lives in the logs (validatorRuleId / rejectedField), never here. */}
        </section>
      ) : null}

      {/* A blocked order and its risk flags are decisions, not supporting
          detail, so they stay visible above the fold. */}
      {facts && !facts.canOpen && facts.blockMessage ? (
        <Note tone="warn" testId="text-order-block">
          {facts.blockMessage}
        </Note>
      ) : null}
      {facts && facts.riskFlags.length > 0 ? <FlagChips flags={facts.riskFlags} /> : null}

      {/*
        §35: the ticket owns the numbers. ESSENTIALS repeated liquidation,
        estimated cost and the leverage cap straight back at a trader who was
        already looking at all three in the ticket beside it. What survives is
        only what the ticket does NOT show -- reference freshness, mark
        divergence, funding as a share of collateral, distance to liquidation
        -- and it is collapsed, because the Inspector's job is to explain.
      */}
      {facts ? (
        <section className="space-y-2" data-testid="section-order-facts">
          <Disclosure
            label="Order facts"
            open={factsOpen}
            onToggle={() => setFactsOpen((v) => !v)}
            testId="button-order-facts"
          >
            <FactGroup className="mt-2">
              <KV
                label="Reference"
                value={`${facts.referenceState}${
                  facts.referenceAgeSec !== null ? ` · ${facts.referenceAgeSec}s` : ''
                }`}
                testId="text-fact-reference"
              />
              <KV
                label="Mark / reference"
                value={
                  facts.divergenceBps !== null
                    ? `${facts.divergenceBps > 0 ? '+' : ''}${Math.round(facts.divergenceBps)} bps`
                    : '--'
                }
              />
              <KV
                label="Liquidation distance"
                value={
                  facts.liqDistancePct !== null
                    ? fmtPct(facts.liqDistancePct, { signed: false })
                    : '--'
                }
                testId="text-fact-liq-distance"
              />
              <KV
                label={
                  // Direction is unknown when the rate is: do not imply the
                  // draft would earn funding just because nothing was read.
                  facts.fundingPerDayUsd === null
                    ? 'Funding / day'
                    : facts.fundingPerDayUsd >= 0
                      ? 'Funding / day (pays)'
                      : 'Funding / day (earns)'
                }
                value={
                  facts.fundingPerDayPctOfCollateral === null
                    ? '--'
                    : `${fmtPct(Math.abs(facts.fundingPerDayPctOfCollateral), { signed: false })} of collateral`
                }
              />
            </FactGroup>
          </Disclosure>
        </section>
      ) : null}
    </div>
  );
}
