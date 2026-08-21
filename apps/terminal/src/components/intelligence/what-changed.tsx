/**
 * WHAT CHANGED (V3 closure §14): real deterministic transitions from the
 * server observer, with the honesty laws baked in. Never fakes historical
 * observation: a young tracking window says so, a missing history says so.
 */
import {
  useGetIntelligenceChanges,
  getGetIntelligenceChangesQueryKey,
} from '@midnat/api-client-react';
import { FactGroup, Note, SectionLabel } from '@/components/intelligence/bits';
import { timeAgo } from '@/lib/format';
import { useNow } from '@/lib/use-now';

/** Shared with Ask answers: the desk's change window is one hour everywhere. */
export const WINDOW_SEC = 3600;

const KIND_LABELS: Record<string, string> = {
  REGIME: 'Regime',
  SENTINEL: 'Sentinel',
  QUALITY: 'Reference quality',
  REFERENCE_STATE: 'Reference state',
  SOURCE: 'Price source',
  CAP: 'Leverage cap',
  TRADABILITY: 'Tradability',
  DATA_STATE: 'Data state',
};

export function changeKindLabel(kind: string): string {
  const known = KIND_LABELS[kind];
  if (known) return known;
  const s = kind.replaceAll('_', ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Engine tokens said the way the rest of the desk says them. */
const VALUE_WORDS: Record<string, string> = {
  LIVE: 'live session',
  AFTER_HOURS: 'after hours',
  WEEKEND: 'weekend',
  HALTED: 'halted',
  CURRENT: 'current',
  AGING: 'aging',
  STALE: 'stale',
  UNAVAILABLE: 'unavailable',
  HIGH: 'high',
  MODERATE: 'moderate',
  LOW: 'low',
  NORMAL: 'normal',
  WATCH: 'watch',
  ALERT: 'alert',
  OPEN_ALLOWED: 'open allowed',
  OPEN_BLOCKED: 'open blocked',
  EQUITY_SESSION: 'equity session',
  TOKENIZED_24_7: 'tokenized 24/7',
  SIM: 'simulated',
  REAL: 'real',
  NONE: 'none',
};

/**
 * A transition value in trader language.
 *
 * These rows used to print the raw engine token with its underscores swapped
 * for spaces, so a leverage cap change read "20 to 10" with no unit and a
 * source change read "TOKENIZED 24 7". The unit and the vocabulary are what
 * make a transition row legible at a glance, and both are recoverable from
 * the kind, so neither needs a wire change.
 */
export function changeValueLabel(kind: string, value: string): string {
  if (value === '') return value;
  if (kind === 'CAP') return /^\d+(\.\d+)?$/.test(value) ? `${value}x` : value;
  if (kind === 'SOURCE') {
    const idx = value.indexOf(':');
    if (idx === -1) return VALUE_WORDS[value] ?? value;
    const feedKind = value.slice(0, idx);
    const feed = value.slice(idx + 1);
    const words = VALUE_WORDS[feedKind] ?? feedKind.replaceAll('_', ' ').toLowerCase();
    return feed === '' ? words : `${words} · ${feed}`;
  }
  return VALUE_WORDS[value] ?? value.replaceAll('_', ' ').toLowerCase();
}

export interface ChangeRowLike {
  kind: string;
  from: string;
  to: string;
  at: number;
}

/**
 * Shared transition rows: used by the MARKET section and by Ask answers
 * that carry a changes block. Newest first.
 */
export function ChangeRows({ rows }: { rows: ChangeRowLike[] }) {
  const now = useNow(30_000);
  const sorted = [...rows].sort((a, b) => b.at - a.at);
  return (
    // A transition list is a table of facts, so it is drawn as one: the group
    // supplies the rim and the hairline between rows. Loose rows on the panel
    // ground read as a paragraph of fragments.
    <FactGroup>
      {sorted.map((e, i) => (
        <div
          key={`${e.kind}-${e.at}-${i}`}
          className="flex items-baseline justify-between gap-3"
          data-testid={`row-change-${i}`}
        >
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {changeKindLabel(e.kind)}
          </span>
          {/*
            Wraps rather than truncates: clipping "NONE → TOKENIZED 24 7" at
            320px cut off the state the market moved TO, which is the whole
            point of a transition row.
          */}
          {/*
            Diff weighting (Beautiful UI Diff Table, adapted): the state that
            was is muted, the state that IS carries the weight. Both used to
            render identically, which made a wall of transitions read as one
            grey block -- the eye had to parse every arrow to find the current
            value. The arrow is decorative for sighted scanning; screen readers
            get the relationship as words instead of a glyph.
          */}
          <span className="min-w-0 break-words text-right font-mono text-xs tabular-nums">
            <span className="text-muted-foreground/80">{changeValueLabel(e.kind, e.from)}</span>
            <span className="sr-only"> changed to </span>
            <span aria-hidden className="mx-1 text-muted-foreground/50">→</span>
            <span className="font-medium text-foreground">{changeValueLabel(e.kind, e.to)}</span>
            <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
              {timeAgo(e.at, now)}
            </span>
          </span>
        </div>
      ))}
    </FactGroup>
  );
}

/**
 * The honesty copy for an empty or missing history (§14). Shared with Ask
 * answers so "What changed?" renders under the same law everywhere.
 */
export function changesEmptyCopy(
  historyStartedAt: number | null | undefined,
  windowCovered: boolean,
  nowMs: number,
): string {
  if (historyStartedAt === null || historyStartedAt === undefined) {
    return 'Recent change history unavailable.';
  }
  if (!windowCovered) {
    const started = timeAgo(historyStartedAt, nowMs);
    return `Change tracking started ${started} ago. No material change observed since.`;
  }
  return `No material change in the last ${Math.round(WINDOW_SEC / 60)}m.`;
}

/**
 * MARKET-mode section. Fetches only while the inspector is open; refetches
 * every 30s so an open panel stays honest without hammering the engine.
 */
export function WhatChangedSection({ symbol, open }: { symbol: string; open: boolean }) {
  const now = useNow(30_000);
  const params = { symbol, windowSec: WINDOW_SEC };
  const changes = useGetIntelligenceChanges(params, {
    query: {
      queryKey: getGetIntelligenceChangesQueryKey(params),
      enabled: open,
      refetchInterval: open ? 30_000 : false,
    },
  });

  const data = changes.data;
  const latest = data && data.events.length > 0
    ? Math.max(...data.events.map((e) => e.at))
    : null;

  return (
    <section className="space-y-2" data-testid="section-what-changed">
      <SectionLabel>
        What changed
        {latest !== null ? (
          <span className="ml-1.5 normal-case tracking-normal text-muted-foreground/80">
            · {timeAgo(latest, now)}
          </span>
        ) : null}
      </SectionLabel>
      {changes.isError || (changes.isFetched && !data) ? (
        <Note>Recent change history unavailable.</Note>
      ) : !data ? (
        <Note>Loading change history…</Note>
      ) : data.events.length === 0 ? (
        <Note testId="text-changes-empty">
          {changesEmptyCopy(data.historyStartedAt, data.windowCovered, now)}
        </Note>
      ) : (
        <ChangeRows rows={data.events} />
      )}
    </section>
  );
}
