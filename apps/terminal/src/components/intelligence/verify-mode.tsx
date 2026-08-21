/**
 * VERIFY mode body (V3 closure §22-§23, V3 UX Repair §33-§34).
 *
 * A calm trust surface by default -- three rows and one honest sentence --
 * with the deep proof layer behind "View proof". Raw hashes never show by
 * default; the X Layer claim is never simplified into something it does not
 * prove.
 *
 * §34: when the proof layer does open, it is grouped rather than dumped.
 * PROTOCOL STATUS is the chain claim, SOURCE is where the price came from,
 * PROVENANCE is what the model saw and produced. Every opaque value renders
 * through Hash, so a 64-character digest can no longer force the whole
 * Inspector into horizontal scroll (§29-§31).
 */
import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  useGetAnchorStatus,
  getGetAnchorStatusQueryKey,
  type AiAssessment,
  type AiDeskState,
  type Market,
} from '@midnat/api-client-react';
import {
  FactGroup,
  Hash,
  Note,
  KV,
  SectionLabel,
  feedKindLabel,
  providerLabel,
} from '@/components/intelligence/bits';
import {
  severityCls,
  useAssetIntegrity,
  verdictFor,
  verifyVerdicts,
} from '@/components/intelligence/integrity';
import { ProofContent } from '@/components/proof-panel';
import { timeAgo } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

/**
 * One stage of the provenance chain: what the stage is, what it contributes to
 * the proof, and its current state. Rows, not cards -- three bordered boxes
 * here would be card soup for what is really a three-line list. The rail is
 * decorative and stays out of the accessibility tree; screen readers get the
 * sequence from source order and the caption text.
 */
function ChainRow({
  label,
  proves,
  value,
  testId,
  last = false,
}: {
  label: string;
  proves: string;
  value: ReactNode;
  testId: string;
  last?: boolean;
}) {
  return (
    <div className="relative grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 pl-4">
      <span
        aria-hidden
        className="absolute left-0 top-[6px] size-[7px] rounded-full border border-muted-foreground/50"
      />
      {!last ? (
        <span aria-hidden className="absolute bottom-[-8px] left-[3px] top-[15px] w-px bg-border/70" />
      ) : null}
      <span className="min-w-0">
        <span className="block break-words text-xs">{label}</span>
        <span className="block break-words text-[11px] leading-tight text-muted-foreground md:text-[10px] md:text-muted-foreground/70">
          {proves}
        </span>
      </span>
      <span
        className="min-w-0 break-words text-right font-mono text-xs tabular-nums"
        data-testid={testId}
      >
        {value}
      </span>
    </div>
  );
}

/** §23 verbatim semantics; UI copy must never overclaim. */
export const X_LAYER_CLAIM =
  "X Layer confirms MIDNAT's registered oracle signer committed the canonical report. It does not independently prove Pyth authored the upstream source data.";

export function VerifyMode({
  open,
  market,
  assessment,
  desk,
}: {
  open: boolean;
  market: Market | undefined;
  assessment: AiAssessment | undefined;
  /** Model identity lives in the deep layer only (design law D7). */
  desk?: AiDeskState | undefined;
}) {
  const now = useNow(30_000);
  const [proofOpen, setProofOpen] = useState(false);
  const [integrityRows, setIntegrityRows] = useState<
    { symbol: string; ok: boolean; recovered: string }[] | null
  >(null);
  const [verifying, setVerifying] = useState(false);
  const [integrityError, setIntegrityError] = useState<string | null>(null);
  const integrity = useAssetIntegrity(open);
  const verdict = verdictFor(integrity.data, market?.symbol);
  const anchor = useGetAnchorStatus({
    query: {
      queryKey: getGetAnchorStatusQueryKey(),
      enabled: open,
      refetchInterval: open ? 30_000 : false,
    },
  });
  const s = anchor.data;

  /**
   * The comparison target is the signer read from the contract, never the
   * server's claimed wallet: a server that signs verdicts cannot also be the
   * authority on whether those signatures are trustworthy.
   */
  async function verifyIntegrity() {
    const state = integrity.data;
    if (!state || verifying) return;
    const trustRoot = anchor.data?.onChainSigner;
    setIntegrityError(null);
    if (!trustRoot) {
      setIntegrityError(
        'On chain signer not readable right now, so no verdict can be verified against it.',
      );
      return;
    }
    setVerifying(true);
    try {
      setIntegrityRows(await verifyVerdicts(state, trustRoot));
    } catch {
      setIntegrityError('Verification failed to run. Refresh and try again.');
    } finally {
      setVerifying(false);
    }
  }

  /*
    UNREADABLE is a claim about the chain, so it may only be said when the read
    was actually attempted and failed. A stood-down poster never queries
    `signer()` at all, and reporting that silence as UNREADABLE puts an amber
    warning about the trust root on a surface whose whole job is to be precise
    about what is proven. NOT CHECKED is the honest word, and the reason line
    underneath already names why.
  */
  const oracle: { label: string; cls: string } = !s
    ? { label: '--', cls: 'text-muted-foreground' }
    : s.oracleVersion === '2'
      ? s.signerSetHash && s.threshold && s.signerCount
        ? { label: `V2 · ${s.threshold} OF ${s.signerCount}`, cls: 'text-long' }
        : s.enabled
          ? { label: 'QUORUM UNREADABLE', cls: 'text-warn' }
          : { label: 'NOT CHECKED', cls: 'text-muted-foreground' }
      : s.onChainSigner &&
          s.signer &&
          s.onChainSigner.toLowerCase() === s.signer.toLowerCase()
        ? { label: 'VERIFIED', cls: 'text-long' }
        : s.onChainSigner && s.signer
          ? { label: 'SERVER DIFFERS', cls: 'text-short' }
          : s.enabled
            ? { label: 'UNREADABLE', cls: 'text-warn' }
            : { label: 'NOT CHECKED', cls: 'text-muted-foreground' };

  /*
    CONFIRMED is spoken from `live`, not from `enabled`.

    `enabled` survives an outage: the key is still configured and the timer is
    still scheduled while every post reverts. Reading CONFIRMED off it would
    keep showing the last transaction hash as if anchoring were still
    happening, which is the one thing a verification surface must never do.
    STALLED keeps the hash visible -- it is still the last thing that really
    landed -- while saying plainly that nothing has landed since.
  */
  const anchorRow: { label: string; cls: string } = !s
    ? { label: '--', cls: 'text-muted-foreground' }
    : s.live && s.lastTxHash
      ? { label: `CONFIRMED · ${timeAgo((s.lastAnchoredAt ?? 0), now)} ago`, cls: 'text-long' }
      : s.enabled && s.lastTxHash
        ? { label: `STALLED · last ${timeAgo((s.lastAnchoredAt ?? 0), now)} ago`, cls: 'text-short' }
        : s.enabled
          ? { label: 'PENDING', cls: 'text-warn' }
          : { label: 'OFF', cls: 'text-muted-foreground' };

  return (
    <div className="space-y-5" data-testid="section-verify">
      <section className="space-y-2">
        <SectionLabel>Verify</SectionLabel>
        {anchor.isError ? (
          <Note>Anchor status unavailable. The engine did not answer.</Note>
        ) : (
          /*
            The same three facts, ordered as the chain that actually produced
            the number and rendered as a connected sequence (§16-§18).

            Before, these were three sibling rows in arbitrary order, which
            invited the reading that they were three independent verdicts. They
            are one path: Pyth published a price, MIDNAT's registered signer
            committed a report over it, X Layer recorded that commitment. The
            rail and the micro-captions make the direction of proof legible
            without collapsing the stages into a single "verified" badge --
            which is precisely what X_LAYER_CLAIM below exists to prevent.
          */
          <div className="intel-pane space-y-2">
            <ChainRow
              label="Reference source"
              proves="published the price"
              value={market ? providerLabel(market.referenceSource.provider) : '--'}
              testId="text-verify-source"
            />
            <ChainRow
              label="MIDNAT Oracle"
              proves="signed the report"
              value={<span className={oracle.cls}>{oracle.label}</span>}
              testId="text-verify-oracle"
            />
            <ChainRow
              label="X Layer Anchor"
              proves="recorded the commitment"
              value={<span className={anchorRow.cls}>{anchorRow.label}</span>}
              testId="text-verify-anchor"
              last
            />
            {!s?.enabled && s?.reason ? (
              <p className="intel-prose-sm pl-4 text-muted-foreground">{s.reason}</p>
            ) : null}
          </div>
        )}
        <p className="intel-prose-sm text-muted-foreground/80">{X_LAYER_CLAIM}</p>
      </section>

      <section className="space-y-2">
        <button
          type="button"
          data-testid="button-view-proof"
          onClick={() => setProofOpen((v) => !v)}
          aria-expanded={proofOpen}
          className="hover-elevate flex items-center gap-1.5 rounded-md border border-border/70 px-2.5 py-1.5 text-xs font-medium"
        >
          View proof
          <ChevronDown
            className={cn('size-3.5 transition-transform', proofOpen && 'rotate-180')}
            aria-hidden
          />
        </button>

        {proofOpen ? (
          <div className="space-y-4">
            {/* GROUP 1 -- PROTOCOL STATUS: the chain claim and the local check. */}
            <div className="space-y-2" data-testid="group-protocol-status">
              <SectionLabel>Protocol status</SectionLabel>
              <div className="overflow-hidden rounded-md border border-border/60">
                <ProofContent />
              </div>
              {s ? (
                <FactGroup>
                  <KV label="Chain" value={`X Layer · ${s.chainId}`} />
                  <Hash
                     label={s.oracleVersion === '2' ? 'Signer set' : 'Signer'}
                     value={
                       s.oracleVersion === '2'
                         ? s.signerSetHash
                         : (s.onChainSigner ?? s.signer)
                     }
                     href={s.oracleVersion === '2' ? undefined : s.explorerContractUrl}
                    testId="text-proof-signer"
                  />
                  <Hash
                    label="Anchor tx"
                    value={s.lastTxHash ?? null}
                    href={s.lastTxExplorerUrl}
                    testId="text-proof-tx"
                  />
                   <KV
                     label="Domain"
                     value={
                       s.domainName && s.domainVersion
                         ? `${s.domainName} v${s.domainVersion}`
                         : 'Unresolved'
                     }
                   />
                </FactGroup>
              ) : null}
            </div>

            {/* GROUP 1b -- AI VERDICT: the officer's claim, made checkable.
                Price signatures and verdict signatures share one trust root,
                so a reader who has verified one already understands this. */}
            {verdict ? (
              <div className="space-y-2" data-testid="group-integrity-proof">
                <SectionLabel>Asset integrity verdict</SectionLabel>
                <FactGroup>
                  <KV
                    label="Verdict"
                    value={
                      <span className={severityCls(verdict.severity)}>{verdict.severity}</span>
                    }
                    testId="text-proof-integrity-severity"
                  />
                  <KV
                    label="Engine floor"
                    value={verdict.escalated ? `${verdict.floor} · officer raised` : verdict.floor}
                    testId="text-proof-integrity-floor"
                  />
                  <Hash
                    label="Evidence hash"
                    value={verdict.evidenceHash}
                    testId="text-proof-integrity-evidence-hash"
                  />
                  <Hash
                    label="Signature"
                    value={verdict.signature}
                    testId="text-proof-integrity-signature"
                  />
                  {integrity.data ? (
                    <KV label="Signed type" value={integrity.data.verdictType} />
                  ) : null}
                </FactGroup>
                <button
                  type="button"
                  data-testid="button-verify-integrity"
                  disabled={verifying || !integrity.data}
                  onClick={() => void verifyIntegrity()}
                  className="hover-elevate flex h-8 w-full items-center justify-center rounded border border-border/80 text-xs font-medium disabled:opacity-50"
                >
                  {verifying ? 'Recovering signatures…' : 'Verify verdict signatures here'}
                </button>
                {integrityError ? (
                  <p role="alert" className="intel-prose-sm text-short">
                    {integrityError}
                  </p>
                ) : integrityRows ? (
                  <ul className="intel-facts" data-testid="list-integrity-verify">
                    {integrityRows.map((r) => (
                      <li
                        key={r.symbol}
                        className="flex items-center justify-between font-mono text-[11px] tabular-nums"
                      >
                        <span>{r.symbol}</span>
                        <span className={cn(r.ok ? 'text-long' : 'text-short')}>
                          {r.ok ? 'signer match' : 'SIGNATURE MISMATCH'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="intel-prose-sm text-muted-foreground/80">
                    Recovers every verdict signature in this browser and compares it
                    to the signer read from the anchor contract on chain.
                  </p>
                )}
              </div>
            ) : null}

            {/* GROUP 2 -- SOURCE: where the number came from. */}
            {market ? (
              <div className="space-y-2" data-testid="group-source">
                <SectionLabel>Source</SectionLabel>
                <FactGroup>
                  <KV label="Provider" value={providerLabel(market.referenceSource.provider)} />
                  <KV
                    label="Feed"
                    value={market.referenceSource.feedSymbol}
                    testId="text-proof-feed"
                  />
                  <KV
                    label="Kind"
                    value={feedKindLabel(market.referenceSource.feedKind, market.symbol)}
                  />
                </FactGroup>
              </div>
            ) : null}

            {/* GROUP 3 -- PROVENANCE: what the model saw, and what it wrote. */}
            {assessment || desk ? (
              <div className="space-y-2" data-testid="group-provenance">
                <SectionLabel>Provenance</SectionLabel>
                <FactGroup>
                  {desk ? (
                    <>
                      <KV
                        label="Model"
                        value={desk.model}
                        testId="text-inspector-model"
                      />
                      <KV
                        label="Last pass"
                        value={
                          desk.updatedAt !== 0 ? `${timeAgo(desk.updatedAt, now)} ago` : 'pending'
                        }
                      />
                    </>
                  ) : null}
                  {assessment ? (
                    <>
                      <KV
                        label="Read source"
                        value={
                          assessment.source === 'MODEL'
                            ? 'Model, language-validated'
                            : 'Deterministic copy'
                        }
                      />
                      <Hash
                        label="Inputs hash"
                        value={assessment.inputsHash}
                        testId="text-proof-inputs-hash"
                      />
                      <Hash
                        label="Output hash"
                        value={assessment.outputHash || null}
                        testId="text-proof-output-hash"
                      />
                    </>
                  ) : null}
                </FactGroup>
              </div>
            ) : null}

            {desk?.lastError ? (
              <p className="intel-prose-sm text-warn">
                Last model pass failed. Deterministic reads were published instead;
                the desk retries every {desk.intervalSec}s.
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
