import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { analysisAgeSec } from '@/lib/intelligence-freshness';
import { useRenderProbe } from '@/lib/render-probe';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

/**
 * The age tick (§4-§5). An isolated leaf on purpose: it re-renders once a
 * second, and nothing above it -- no chart, no panel, no analysis body --
 * may re-render with it. Never render a naked "Current" without this.
 */
export function AnalyzedAgo({ generatedAt }: { generatedAt: number }) {
  useRenderProbe('analyzedAgo');
  const now = useNow(1000);
  const age = analysisAgeSec(generatedAt, now);
  const label = age < 90 ? `${age}s` : `${Math.floor(age / 60)}m`;
  return <>analyzed {label} ago</>;
}

/**
 * Shared atoms for the Intelligence Inspector (V3 §12): the inspector speaks
 * in quiet uppercase section rows and mono KV lines, never stacked card soup.
 */
export function SectionLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    /*
     * The label carries a rule to the panel edge (`.intel-rule::after`).
     * Uppercase tracking alone was doing all the sectioning work here, and
     * at this density it could not: six labels down a scrolling panel read
     * as six more lines of text rather than as the tops of six blocks.
     */
    <p
      className={cn(
        'intel-rule flex items-center gap-2.5 font-sans text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground md:text-[10px]',
        className,
      )}
    >
      <span className="shrink-0">{children}</span>
    </p>
  );
}

/**
 * A group of fact rows as one pane with hairlines between them, instead of
 * rows floating on the panel ground. Anything row-shaped can go inside: KV,
 * Hash, ChangeRows' children, evidence rows, Notes.
 */
export function FactGroup({
  children,
  className,
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={cn('intel-facts', className)} data-testid={testId}>
      {children}
    </div>
  );
}

/**
 * A qualifying line that belongs to the row above it -- a quality reason, a
 * cap explanation, a finding. Inside a FactGroup it hangs off that row with
 * no divider between them; outside one it is just muted prose.
 */
export function Note({
  children,
  className,
  tone = 'muted',
  testId,
}: {
  children: ReactNode;
  className?: string;
  tone?: 'muted' | 'warn';
  testId?: string;
}) {
  return (
    <p
      data-testid={testId}
      className={cn(
        'intel-note intel-prose-sm',
        tone === 'warn' ? 'text-warn' : 'text-muted-foreground',
        className,
      )}
    >
      {children}
    </p>
  );
}

/**
 * One fact row (V3 UX Repair §29-§30).
 *
 * A label column plus an unbreakable value column is what produced the
 * horizontal scrollbar: a 64-character hash simply pushed the panel wider
 * than the viewport. Both columns are now `minmax(0, …)` grid tracks, which
 * is what actually lets a child shrink below its content size.
 *
 * Values WRAP by default. Truncating was the first fix and it was the wrong
 * one: at 320-360px it silently ate the end of real sentences -- "AFTER_HOURS
 * reference eligible now" became "AFTER_HOURS reference eli…", and the feed
 * symbol vanished off "Pyth Core · Crypto.NVDAX/USD". A fact row that hides
 * the fact is worse than a fact row two lines tall. Opaque single-token
 * values that genuinely must stay on one line pass `truncate`; long hex goes
 * through Hash instead, which shortens from the middle and can reveal itself.
 */
export function KV({
  label,
  value,
  valueCls,
  testId,
  truncate = false,
}: {
  label: string;
  value: ReactNode;
  valueCls?: string;
  testId?: string;
  /** Keep the value on one line, clipping it, instead of wrapping. */
  truncate?: boolean;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] items-baseline gap-3">
      <span className="min-w-0 truncate text-[12px] text-muted-foreground md:text-[11px]" title={label}>
        {label}
      </span>
      <span
        data-testid={testId}
        title={typeof value === 'string' ? value : undefined}
        className={cn(
          'block min-w-0 text-right font-mono text-[13px] tabular-nums md:text-xs',
          truncate ? 'truncate' : 'break-words',
          valueCls,
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** `4244d078…503b7f` -- §31's default shape for any long opaque value. */
export function middleEllipsis(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}\u2026${value.slice(-tail)}`;
}

/**
 * A cryptographic value as a fact row, not as telemetry (§31).
 *
 * Feed IDs, source hashes, context/input/output hashes, transactions and
 * signers are 64+ characters of opaque hex. Rendered raw they forced a
 * horizontal scrollbar through the whole Inspector to read a value nobody
 * reads character by character. Default is the shortened form with copy;
 * Inspect reveals the exact value, wrapped, for the rare time it is needed.
 */
export function Hash({
  label,
  value,
  href,
  testId,
}: {
  label: string;
  value: string | null | undefined;
  /** Optional explorer link shown beside the value when expanded. */
  href?: string;
  testId?: string;
}) {
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(t);
  }, [copied]);

  const copy = useCallback(() => {
    if (!value) return;
    void navigator.clipboard?.writeText(value).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }, [value]);

  if (!value) return <KV label={label} value="--" testId={testId} />;

  return (
    <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] items-baseline gap-3">
      <span className="min-w-0 truncate text-[12px] text-muted-foreground md:text-[11px]" title={label}>
        {label}
      </span>
      <span className="flex min-w-0 items-baseline justify-end gap-1.5">
        <button
          type="button"
          onClick={() => setFull((v) => !v)}
          aria-expanded={full}
          data-testid={testId}
          title={full ? 'Hide full value' : 'Show full value'}
          className={cn(
            'hover-elevate min-w-0 rounded-sm px-0.5 text-right font-mono text-[13px] md:text-xs',
            full ? 'break-all' : 'truncate',
          )}
        >
          {full ? value : middleEllipsis(value)}
        </button>
        <button
          type="button"
          onClick={copy}
          title={`Copy ${label}`}
          aria-label={`Copy ${label}`}
          className="hover-elevate shrink-0 rounded-sm p-0.5 text-muted-foreground"
        >
          {copied ? (
            <Check className="size-3 text-long" aria-hidden />
          ) : (
            <Copy className="size-3" aria-hidden />
          )}
        </button>
      </span>
      {full && href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="col-span-2 truncate text-right text-[11px] text-muted-foreground underline underline-offset-2"
        >
          View on explorer
        </a>
      ) : null}
    </div>
  );
}

/**
 * Progressive disclosure control (§32, §33, §35): `SOURCE DETAILS >`,
 * `ORDER FACTS >`, `View proof >`. One shape for every "there is more, but
 * you do not need it yet" moment, so the Inspector never opens onto a data
 * dump.
 */
export function Disclosure({
  label,
  open,
  onToggle,
  testId,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        data-testid={testId}
        // No negative inline margin: `-mx-1` with `w-[calc(100%+0.5rem)]`
        // made this control 8px wider than its parent's content box, and
        // every container holding a Disclosure reported exactly 4px of
        // right-edge overflow because of it. The hover surface sits inside
        // the column now; a 4px wider highlight is not worth an overflowing
        // panel.
        //
        // It is drawn as a control rather than as a line of uppercase text
        // with a chevron after it: unstyled, "SOURCE DETAILS >" read as a
        // heading that happened to have an arrow, and it was the one thing on
        // the panel that had to look pressable.
        className="hover-elevate flex w-full items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-left font-sans text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground md:text-[10px]"
      >
        <span className="min-w-0 truncate">{label}</span>
        <ChevronRight
          className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')}
          aria-hidden
        />
      </button>
      {open ? children : null}
    </>
  );
}

/** Deterministic risk flags as quiet mono chips. */
export function FlagChips({ flags }: { flags: string[] }) {
  if (flags.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <span
          key={f}
          className="rounded border border-border/60 bg-surface/60 px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.06em] text-muted-foreground md:text-[10px]"
        >
          {f.replaceAll('_', ' ')}
        </span>
      ))}
    </div>
  );
}

/** Local HH:MM:SS for immutable answer stamps (V3 §30). */
export function hms(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function sentinelCls(s: string | undefined): string {
  if (s === 'ALERT') return 'text-short';
  if (s === 'WATCH') return 'text-warn';
  return 'text-long';
}

export function refStateCls(s: string | undefined): string {
  if (s === 'CURRENT') return 'text-long';
  if (s === 'STALE' || s === 'UNAVAILABLE') return 'text-short';
  return 'text-warn';
}

export function qualityCls(q: string | undefined): string {
  if (q === 'HIGH') return 'text-long';
  if (q === 'LOW') return 'text-short';
  return 'text-warn';
}

/** "PYTH_HERMES" -> "Pyth Core", "MIDNAT_SIM" -> "MIDNAT Sim" (server naming law). */
export function providerLabel(provider: string | undefined): string {
  if (provider === 'PYTH_HERMES') return 'Pyth Core';
  if (provider === 'MIDNAT_SIM') return 'MIDNAT Sim';
  return provider ?? '--';
}

/** Humanize a feed kind the way the reference layer describes itself (§21). */
export function feedKindLabel(kind: string | undefined, symbol: string): string {
  if (kind === 'TOKENIZED_24_7') return `24/7 tokenized ${symbol} reference`;
  if (kind === 'EQUITY_SESSION') return `US listed session ${symbol} reference`;
  if (kind === 'SIM') return `Simulated ${symbol} reference`;
  return '--';
}

/** "WEEKEND_REFERENCE" -> "Weekend reference" for compact-card copy. */
export function sentenceCase(label: string): string {
  const s = label.replaceAll('_', ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
