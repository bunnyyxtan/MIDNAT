/**
 * Asset integrity: the shared client surface for the officer's verdicts.
 *
 * MIDNAT's AI does not comment on price here. It reviews the truth layer that
 * makes an RWA perpetual honest at all -- the reference print, its quality,
 * source transitions, the issuer redemption feed, the watchdog, the risk
 * policy and the publication path to X Layer -- and publishes CLEAR, WATCH or
 * IMPAIRED per market.
 *
 * Two properties govern everything rendered from here and must never be
 * softened in the UI:
 *
 *  1. The severity has a deterministic floor. The engine computes the floor
 *     from evidence; the officer may RAISE severity above it and must say why,
 *     and can never publish below it. So a WATCH chip is never "the AI is
 *     nervous" -- either the engine already required it, or the officer
 *     escalated on evidence the reader can see.
 *  2. Every verdict is EIP-712 signed by the same oracle key the deployed
 *     anchor contract registers on chain. The browser can recover it without
 *     trusting this server, which is why `verifyVerdicts` exists and why the
 *     Verify surface uses the on-chain signer as the comparison target.
 */
import {
  getGetAssetIntegrityQueryKey,
  useGetAssetIntegrity,
  type AssetIntegrityState,
  type IntegrityEvidence,
  type IntegrityVerdict,
} from '@midnat/api-client-react';
import { recoverTypedDataAddress, type Hex } from 'viem';
import { FactGroup } from '@/components/intelligence/bits';
import { cn } from '@/lib/utils';

export type IntegritySeverity = 'CLEAR' | 'WATCH' | 'IMPAIRED';

/**
 * The typed-data shape the server signs. Kept as a literal rather than parsed
 * out of `verdictType` on purpose: a verifier that derives its own expectation
 * from the thing it is verifying proves nothing. `verdictType` is published so
 * a reader can see the two agree.
 */
export const VERDICT_TYPES = {
  IntegrityVerdict: [
    { name: 'symbol', type: 'string' },
    { name: 'severity', type: 'string' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'findingHash', type: 'bytes32' },
    { name: 'timestamp', type: 'uint256' },
  ],
} as const;

/** Ambient state: one shared query key, so every surface reads one verdict. */
export function useAssetIntegrity(enabled = true) {
  return useGetAssetIntegrity({
    query: {
      queryKey: getGetAssetIntegrityQueryKey(),
      enabled,
      refetchInterval: enabled ? 30_000 : false,
    },
  });
}

export function verdictFor(
  state: AssetIntegrityState | undefined,
  symbol: string | undefined,
): IntegrityVerdict | undefined {
  if (!state || !symbol) return undefined;
  return state.verdicts.find((v) => v.symbol === symbol);
}

/**
 * Colour follows the severity, never the field it came from: an impaired
 * market must read the same wherever it appears.
 */
export function severityCls(severity: string | undefined): string {
  switch (severity) {
    case 'CLEAR':
      return 'text-long';
    case 'WATCH':
      return 'text-warn';
    case 'IMPAIRED':
      return 'text-short';
    default:
      return 'text-muted-foreground';
  }
}

function severityDotCls(severity: string | undefined): string {
  switch (severity) {
    case 'CLEAR':
      return 'bg-long';
    case 'WATCH':
      return 'bg-warn';
    case 'IMPAIRED':
      return 'bg-short';
    default:
      return 'bg-muted-foreground';
  }
}

/** One-line plain reading of a driver code, for chips and tooltips. */
export function reasonLabel(code: string): string {
  const known: Record<string, string> = {
    REFERENCE_UNAVAILABLE: 'no reference price',
    REFERENCE_STALE: 'stale reference',
    REFERENCE_AGING: 'aging reference',
    REFERENCE_TRANSITION: 'source transition',
    REFERENCE_SIMULATED: 'simulated reference',
    REFERENCE_WIDE_CONFIDENCE: 'wide source confidence',
    QUALITY_UNAVAILABLE: 'reference quality unavailable',
    QUALITY_LOW: 'low reference quality',
    QUALITY_MODERATE: 'moderate reference quality',
    DIVERGENCE_EXTREME: 'mark far from reference',
    DIVERGENCE_WIDE: 'mark away from reference',
    REDEMPTION_DEVIATION: 'issuer redemption deviation',
    REDEMPTION_STALE: 'stale redemption feed',
    NEW_EXPOSURE_BLOCKED: 'new exposure blocked',
    LEVERAGE_RESTRICTED: 'leverage restricted',
    ANCHOR_NOT_LIVE: 'anchoring not live',
    ANCHOR_STALE: 'anchoring stalled',
    SIGNER_UNAUTHORIZED: 'signer not authorized on chain',
    CHAIN_READ_STALE: 'stale chain read',
  };
  const hit = known[code];
  if (hit) return hit;
  if (code.startsWith('SENTINEL_')) {
    return `watchdog ${code.slice('SENTINEL_'.length).toLowerCase().replace(/_/g, ' ')}`;
  }
  return code.toLowerCase().replace(/_/g, ' ');
}

/**
 * The compact severity marker used on dense surfaces (instrument strip,
 * market rows). CLEAR is deliberately quiet: a trust layer that shouts when
 * nothing is wrong teaches people to ignore it when something is.
 */
export function IntegrityChip({
  verdict,
  testId,
  showClear = false,
  className,
}: {
  verdict: IntegrityVerdict | undefined;
  testId?: string;
  /** Render CLEAR too, for surfaces where the absence of a chip is ambiguous. */
  showClear?: boolean;
  className?: string;
}) {
  if (!verdict) return null;
  if (verdict.severity === 'CLEAR' && !showClear) return null;
  const label = verdict.severity === 'CLEAR' ? 'integrity clear' : `integrity ${verdict.severity.toLowerCase()}`;
  return (
    <span
      data-testid={testId}
      data-severity={verdict.severity}
      title={verdict.finding}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap font-mono text-[9px] uppercase tracking-wide',
        severityCls(verdict.severity),
        className,
      )}
    >
      <span className={cn('size-1.5 shrink-0 rounded-full', severityDotCls(verdict.severity))} aria-hidden />
      {label}
    </span>
  );
}

/**
 * Recovers verdict signatures in this browser and compares each against a
 * trust root the caller read from the chain. Returns one row per verdict so a
 * single bad signature is visible rather than averaged away.
 */
export async function verifyVerdicts(
  state: AssetIntegrityState,
  trustRoot: string,
): Promise<{ symbol: string; ok: boolean; recovered: string }[]> {
  const root = trustRoot.toLowerCase();
  const rows: { symbol: string; ok: boolean; recovered: string }[] = [];
  for (const v of state.verdicts) {
    const recovered = await recoverTypedDataAddress({
      domain: {
        name: state.domain.name,
        version: state.domain.version,
        chainId: state.domain.chainId,
      },
      types: VERDICT_TYPES,
      primaryType: 'IntegrityVerdict',
      message: {
        symbol: v.symbol,
        severity: v.severity,
        evidenceHash: v.evidenceHash as Hex,
        findingHash: v.findingHash as Hex,
        timestamp: BigInt(v.timestamp),
      },
      signature: v.signature as Hex,
    });
    rows.push({ symbol: v.symbol, ok: recovered.toLowerCase() === root, recovered });
  }
  return rows;
}

/** Null means unread, and unread is not zero. Never coerce it into one. */
function num(value: number | null, suffix = ''): string {
  return value === null ? '--' : `${value}${suffix}`;
}

/**
 * The evidence the verdict was signed over, rendered exactly as published.
 * This is what makes the signature worth anything: a reader can see the same
 * fields the hash commits to.
 */
export function IntegrityEvidenceRows({ evidence }: { evidence: IntegrityEvidence }) {
  const rows: { label: string; value: string }[] = [
    { label: 'Reference', value: `${evidence.referenceState} · ${num(evidence.referenceAgeSec, 's')}` },
    { label: 'Quality', value: evidence.quality },
    { label: 'Confidence', value: num(evidence.referenceConfBps, ' bps') },
    { label: 'Mark vs reference', value: num(evidence.divergenceBps, ' bps') },
    { label: 'Redemption', value: num(evidence.rrDeviationBps, ' bps') },
    { label: 'Regime', value: `${evidence.regime} · underlying ${evidence.underlyingSession.toLowerCase()}` },
    { label: 'Watchdog', value: evidence.sentinel },
    {
      label: 'Policy',
      value: evidence.canOpen
        ? `open allowed · ${evidence.effectiveMaxLeverage}x cap`
        : `open blocked · ${evidence.blockCode}`,
    },
    {
      label: 'Publication',
      value: !evidence.anchorEnabled
        ? 'anchoring off'
        : evidence.anchorLive
          ? `live · ${num(evidence.anchorStalenessSec, 's')} since post`
          : 'not live',
    },
  ];
  return (
    <FactGroup testId="list-integrity-evidence">
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-3">
          <span className="shrink-0 text-[11px] text-muted-foreground">{r.label}</span>
          <span className="min-w-0 break-words text-right font-mono text-[11px] tabular-nums">
            {r.value}
          </span>
        </div>
      ))}
    </FactGroup>
  );
}
