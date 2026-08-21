/**
 * Structured Ask MIDNAT answer renderer (V3 closure §28-§30, §35-§38).
 *
 * Never raw markdown: every block the server can return has a MIDNAT-native
 * rendering. Turns are immutable historical records -- the stamps come from
 * the answer's own provenance, never from live clocks, so a five-minute-old
 * answer still says exactly what it said (§30).
 */
import { useState } from 'react';
import type { AskAnswer } from '@midnat/api-client-react';
import { FactGroup, hms, KV, Note, SectionLabel } from '@/components/intelligence/bits';
import { UsageNote } from '@/components/intelligence/usage-note';
import { ContextChips } from '@/components/intelligence/context-chips';
import { OrderDraft } from '@/components/intelligence/order-draft';
import { followUpsFor } from '@/lib/ask-followups';
import { visibleFactsFor, VISIBLE_FACT_LIMIT } from '@/lib/draft-facts';
import {
  ChangeRows,
  changesEmptyCopy,
  WINDOW_SEC,
} from '@/components/intelligence/what-changed';
import type { AskTurn } from '@/lib/ask-midnat';
import { fmtPnl, fmtPrice, fmtUsd, signCls } from '@/lib/format';
import { cn } from '@/lib/utils';

function movePctLabel(movePct: number): string {
  return `${movePct > 0 ? '+' : ''}${movePct}%`;
}

/** Stable test id from a chip label. */
function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Quiet source semantics (§29): fact vs interpretation, no badges everywhere. */
function sourceLabel(a: AskAnswer): string {
  if (a.intent === 'SCENARIO') return 'SCENARIO';
  return a.source === 'DETERMINISTIC' ? 'DETERMINISTIC' : 'MODEL';
}

function ScenarioTable({ scenario }: { scenario: NonNullable<AskAnswer['scenario']> }) {
  const priceOnly = scenario.priceOnly;
  return (
    <div className="space-y-1.5" data-testid="table-scenario">
      <div className="flex items-center gap-2">
        <span className="rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.08em] text-warn">
          Scenario
        </span>
        <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
          basis {fmtPrice(scenario.basisPrice)} · current policy
        </span>
      </div>
      {/* Five numeric columns cannot shrink below their digits: on a narrow
          phone the table has to scroll rather than crush the last column. */}
      <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[19rem] border-separate border-spacing-0 font-mono text-[11px] tabular-nums">
        <thead>
          <tr className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
            <th className="pb-1 text-left font-medium">Move</th>
            <th className="pb-1 text-right font-medium">Ref</th>
            {!priceOnly ? (
              <>
                <th className="pb-1 text-right font-medium">P&L</th>
                <th className="pb-1 text-right font-medium">Margin</th>
                <th className="pb-1 text-right font-medium">Liq dist</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {scenario.rows.map((r) => (
            <tr key={r.movePct} className="border-t border-border/40">
              <td className="py-0.5 text-left">{movePctLabel(r.movePct)}</td>
              <td className="py-0.5 text-right">{fmtPrice(r.scenarioPrice)}</td>
              {!priceOnly ? (
                <>
                  <td className={cn('py-0.5 text-right', r.pnlUsd !== null ? signCls(r.pnlUsd) : '')}>
                    {r.pnlUsd !== null ? fmtPnl(r.pnlUsd) : '--'}
                  </td>
                  <td className="py-0.5 text-right">
                    {r.marginRemainingPct !== null ? `${r.marginRemainingPct.toFixed(0)}%` : '--'}
                  </td>
                  {/* liq-tone-exempt: a settled outcome, not a live distance */}
                  <td className={cn('py-0.5 text-right', r.liquidated ? 'text-short' : '')}>
                    {r.liquidated
                      ? 'LIQUIDATED'
                      : r.liqDistancePct !== null
                        ? `${r.liqDistancePct.toFixed(1)}%`
                        : '--'}
                  </td>
                </>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

function ComparisonTable({ comparison }: { comparison: NonNullable<AskAnswer['comparison']> }) {
  return (
    <div className="space-y-1.5" data-testid="table-comparison">
      <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        basis {fmtPrice(comparison.basisPrice)}
      </span>
      <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[21rem] border-separate border-spacing-0 font-mono text-[11px] tabular-nums">
        <thead>
          <tr className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
            <th className="pb-1 text-left font-medium">Lev</th>
            <th className="pb-1 text-right font-medium">Size</th>
            <th className="pb-1 text-right font-medium">Liq price</th>
            <th className="pb-1 text-right font-medium">Dist</th>
            <th className="pb-1 text-right font-medium">Fund/d</th>
          </tr>
        </thead>
        <tbody>
          {comparison.rows.map((r) => (
            <tr
              key={r.leverage}
              className={cn('border-t border-border/40', r.overCap && 'text-warn')}
            >
              <td className="py-0.5 text-left">
                {r.leverage}x{r.overCap ? ' · over cap' : ''}
              </td>
              <td className="py-0.5 text-right">{fmtUsd(r.sizeUsd)}</td>
              <td className="py-0.5 text-right">{fmtPrice(r.liquidationPrice)}</td>
              <td className="py-0.5 text-right">{r.liqDistancePct.toFixed(1)}%</td>
              <td className="py-0.5 text-right">
                {r.fundingPerDayUsd === null ? '--' : fmtPnl(r.fundingPerDayUsd)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

export interface AnswerActionHandler {
  (code: string, answer: AskAnswer): void;
}

/**
 * One committed turn: the question line, then the structured answer.
 * `isLatest` gates scenario follow-up chips so history stays quiet (§38).
 */
export function AnswerCard({
  turn,
  isLatest,
  onAction,
  onFollowUp,
}: {
  turn: AskTurn<AskAnswer>;
  isLatest: boolean;
  onAction: AnswerActionHandler;
  onFollowUp: (question: string) => void;
}) {
  const a = turn.answer;
  const snapshot = a.snapshot;
  const stampParts = [
    `Answered ${hms(a.provenance.generatedAt)}`,
    `Data through ${hms(a.provenance.dataThrough)}`,
  ];
  if (a.symbol) {
    stampParts.push(
      snapshot ? `${a.symbol} · ${fmtPrice(snapshot.markAtAnalysis)}` : a.symbol,
    );
  }

  // The order-draft panel below is the review surface for the draft's own
  // numbers, so the fact list stops repeating them a few rows earlier. Risk
  // facts the panel does not carry (caps, entry basis, liquidation) stay.
  const visibleFacts = visibleFactsFor(a);
  const [factsOpen, setFactsOpen] = useState(false);
  const followUps = followUpsFor(a, turn.question);

  const chips: { code: string; label: string }[] = [];
  for (const code of a.actions) {
    if (code === 'CONNECT_WALLET') chips.push({ code, label: 'Connect wallet' });
    else if (code === 'OPEN_VERIFY') chips.push({ code, label: 'View proof' });
    // APPLY_TO_TICKET renders inside the order-intent panel, never twice.
  }

  return (
    <article className="space-y-2" data-testid="ask-turn">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-xs font-medium text-muted-foreground">
          <span aria-hidden className="mr-1 text-muted-foreground/60">›</span>
          {turn.question}
        </p>
        {turn.contextNote ? (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground md:text-[10px] md:text-muted-foreground/70">
            {turn.contextNote}
          </span>
        ) : null}
      </div>

      <div className="space-y-2.5 border-l-2 border-border/60 pl-3">
        {/*
          Hierarchy (§56-§62): the answer is the loudest thing in the card, the
          reasoning sits under it, and the evidence table sits under THAT. It
          used to run the other way -- a 13px headline above a wall of
          identically weighted fact rows -- so the eye landed on the telemetry
          and had to work back up to find what was actually answered.
        */}
        <p
          className="text-[15px] font-semibold leading-snug tracking-[-0.01em]"
          data-testid="text-ask-headline"
        >
          {a.headline}
        </p>
        {a.summary ? (
          <p className="text-[13px] leading-relaxed text-foreground/85">{a.summary}</p>
        ) : null}

        {a.notes.length > 0 ? (
          <div className="space-y-1" data-testid="block-what-matters">
            <SectionLabel>What matters</SectionLabel>
            {a.notes.map((n) => (
              <p
                key={n}
                className="flex gap-1.5 intel-prose text-foreground/75"
              >
                <span aria-hidden className="text-muted-foreground/50">·</span>
                <span className="min-w-0">{n}</span>
              </p>
            ))}
          </div>
        ) : null}

        {a.changes ? (
          a.changes.events.length > 0 ? (
            <ChangeRows rows={a.changes.events} />
          ) : (
            <Note>
              {/* Coverage is derived, never assumed: a restart leaves the
                  observer seconds old, and claiming a quiet hour on top of
                  a minute of history would be the exact fabrication the
                  change buffer exists to prevent. Both sides of that
                  comparison are server clocks, so a skewed browser clock
                  cannot invent coverage. */}
              {changesEmptyCopy(
                a.changes.historyStartedAt,
                a.changes.historyStartedAt !== null &&
                  a.changes.historyStartedAt <=
                    a.provenance.generatedAt - WINDOW_SEC,
                a.provenance.generatedAt * 1000,
              )}
            </Note>
          )
        ) : null}

        {a.scenario ? <ScenarioTable scenario={a.scenario} /> : null}
        {a.comparison ? <ComparisonTable comparison={a.comparison} /> : null}

        {/*
          The draft is a decision point, so it gets a reviewable panel with a
          real dismissal, not one line of prose and a lone Apply button. See
          order-draft.tsx: Apply still only fills the ticket.
        */}
        {a.orderIntent ? (
          <OrderDraft intent={a.orderIntent} onApply={() => onAction('APPLY_TO_TICKET', a)} />
        ) : null}

        {a.needsInput ? (
          <Note testId="text-needs-input">{a.needsInput.message}</Note>
        ) : null}

        {/*
          Evidence, under the answer it supports. The server ranks the pack by
          relevance to the question, so the first rows are the ones that
          earned their place; the rest stay one press away rather than
          burying the prose above them.
        */}
        {visibleFacts.length > 0 ? (
          <FactGroup testId="block-ask-facts">
            {(factsOpen ? visibleFacts : visibleFacts.slice(0, VISIBLE_FACT_LIMIT)).map((f) => (
              <KV key={f.label} label={f.label} value={f.value} />
            ))}
            {visibleFacts.length > VISIBLE_FACT_LIMIT ? (
              <button
                type="button"
                data-testid="button-ask-facts-toggle"
                aria-expanded={factsOpen}
                onClick={() => setFactsOpen((v) => !v)}
                className="hover-elevate w-full text-left font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground/80 md:text-[10px]"
              >
                {factsOpen
                  ? 'Show less'
                  : `Show ${visibleFacts.length - VISIBLE_FACT_LIMIT} more`}
              </button>
            ) : null}
          </FactGroup>
        ) : null}

        {/* Only ever present when this answer was actually affected (§34). */}
        <UsageNote usage={a.usage} />

        {/* Static context, above the interactive row so the two don't blur. */}
        <ContextChips answer={a} />

        {chips.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <button
                key={c.code}
                type="button"
                data-testid={`button-ask-action-${c.code.toLowerCase()}`}
                onClick={() => onAction(c.code, a)}
                className="hover-elevate rounded-md border border-border/70 px-2 py-1 text-[11px] font-medium"
              >
                {c.label}
              </button>
            ))}
          </div>
        ) : null}

        {isLatest && followUps.length > 0 ? (
          <div className="flex flex-wrap gap-1.5" data-testid="row-ask-followups">
            {followUps.map((f) => (
              <button
                key={f.question}
                type="button"
                data-testid={`button-ask-followup-${slug(f.label)}`}
                onClick={() => onFollowUp(f.question)}
                className="hover-elevate rounded-md border border-border/60 px-2 py-1 text-[11px] text-muted-foreground"
              >
                {f.label}
              </button>
            ))}
          </div>
        ) : null}

        <p
          className="font-mono text-[11px] tabular-nums text-muted-foreground"
          data-testid="text-ask-stamp"
        >
          <span className="uppercase tracking-[0.08em]">{sourceLabel(a)}</span>
          {' · '}
          {stampParts.join(' · ')}
        </p>
      </div>
    </article>
  );
}
