/**
 * Proof popover. The trust story made checkable, living in the footer's
 * X LAYER chrome instead of stealing order rail space: anchor contract,
 * the signer read from the chain, the last anchor tx, and a button that
 * makes THIS browser recover the EIP-712 signatures from the live signed
 * price reports and compare them against the on-chain signer. Nothing
 * here asks for trust; everything links out or verifies locally.
 */
import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { recoverTypedDataAddress, type Hex } from 'viem';
import {
  getGetAnchorStatusQueryKey,
  getOraclePrices,
  useGetAnchorStatus,
} from '@midnat/api-client-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { cn } from '@/lib/utils';

const REPORT_TYPES = {
  PriceReport: [
    { name: 'symbol', type: 'string' },
    { name: 'price', type: 'uint256' },
    { name: 'confidenceBps', type: 'uint256' },
    { name: 'timestamp', type: 'uint256' },
  ],
} as const;

interface VerifyRow {
  symbol: string;
  ok: boolean;
  recovered: string;
}

function shortAddr(a: string): string {
  return `${a.slice(0, 6)}\u2026${a.slice(-4)}`;
}

function agoLabel(unixSec: number): string {
  const mins = Math.max(0, Math.round((Date.now() / 1000 - unixSec) / 60));
  return mins < 1 ? 'just now' : `${mins}m ago`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <span className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

export function ProofContent() {
  const status = useGetAnchorStatus({
    query: { queryKey: getGetAnchorStatusQueryKey(), refetchInterval: 30_000 },
  });
  const [rows, setRows] = useState<VerifyRow[] | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const s = status.data;

  async function verify() {
    if (!s || verifying) return;
    setVerifying(true);
    setVerifyError(null);
    if (s.oracleVersion === '2') {
      setVerifying(false);
      setVerifyError(
        'This anchor uses a signer quorum. Verify the signer set and accepted transaction on chain; the legacy single-signer check does not apply.',
      );
      return;
    }
    // The comparison target is the signer read from the contract on chain,
    // never the server's own claimed wallet. Without it there is no proof.
    if (!s.onChainSigner) {
      setVerifying(false);
      setVerifyError('On chain signer not readable right now, so no claim can be verified.');
      return;
    }
    if (!s.domainName || !s.domainVersion) {
      setVerifying(false);
      setVerifyError('The oracle signature domain is unresolved, so no signature claim can be verified.');
      return;
    }
    const trustRoot = s.onChainSigner.toLowerCase();
    try {
      const reports = await getOraclePrices();
      const next: VerifyRow[] = [];
      for (const r of reports) {
        const recovered = await recoverTypedDataAddress({
          domain: {
            name: s.domainName,
            version: s.domainVersion,
            chainId: s.chainId,
          },
          types: REPORT_TYPES,
          primaryType: 'PriceReport',
          message: {
            symbol: r.symbol,
            price: BigInt(r.priceE8),
            confidenceBps: BigInt(r.confidenceBps),
            timestamp: BigInt(r.timestamp),
          },
          signature: r.signature as Hex,
        });
        next.push({
          symbol: r.symbol,
          ok: recovered.toLowerCase() === trustRoot,
          recovered,
        });
      }
      setRows(next);
    } catch {
      setVerifyError('Verification failed to run. Refresh and try again.');
    } finally {
      setVerifying(false);
    }
  }

  /*
    Whatever is not live still owes the reader the reason it is not. Three
    different silences hide behind one dark dot: never configured, configured
    but never landed a post, and landed posts that have since stopped. An
    operator needs to tell those apart at a glance, and so does anyone judging
    whether the number above is worth trusting right now.
  */
  const offLabel = !s
    ? 'loading'
    : !s.enabled
      ? (s.reason ?? 'anchoring off')
      : s.lastAnchoredAt
        ? 'anchoring stalled'
        : 'awaiting first post';

  return (
    <div data-testid="panel-proof">
      <div className="flex items-center justify-between px-3 py-2">
        <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Proof {'\u00b7'} X Layer
        </p>
        {/*
          "anchoring live" is spoken from `live`, never from `enabled`.

          Those two are not the same claim and the difference is the whole
          point of the panel: `enabled` only means a key is configured and a
          timer is running, so a poster with an empty gas tank, a rotated
          signer, or an unreachable RPC would keep this dot lit through an
          outage of any length. `live` expires on the age of the last accepted
          transaction, so when posting stops the panel says so on its own.
        */}
        {s?.live ? (
          <span className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-wide text-primary dark:text-accent-bright">
            <span className="size-1.5 rounded-full bg-primary dark:bg-accent-bright" aria-hidden />
            anchoring live
          </span>
        ) : (
          <span className="font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
            {offLabel}
          </span>
        )}
      </div>

      {s ? (
        <>
          <div className="divide-y divide-border/40 border-t border-border/50">
            {s.contract && s.explorerContractUrl ? (
              <Row label="Contract">
                <a
                  data-testid="link-proof-contract"
                  href={s.explorerContractUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="hover-elevate flex items-center gap-1 rounded px-1 font-mono text-[11px] tabular-nums"
                >
                  {shortAddr(s.contract)}
                  <ExternalLink className="size-3 text-muted-foreground" aria-hidden />
                </a>
              </Row>
            ) : null}
            <Row label={s.oracleVersion === '2' ? 'Signer set' : 'Signer'}>
              {s.oracleVersion === '2' && s.signerSetHash ? (
                <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                  {shortAddr(s.signerSetHash)}
                  {s.threshold && s.signerCount ? (
                    <span className="rounded border border-border/80 px-1 py-px font-mono text-[8px] uppercase text-muted-foreground">
                      {s.threshold} of {s.signerCount}
                    </span>
                  ) : null}
                </span>
              ) : s.oracleVersion === '2' ? (
                <span className="font-mono text-[11px] text-warn">unreadable</span>
              ) : s.onChainSigner ? (
                <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                  {shortAddr(s.onChainSigner)}
                  {s.signer &&
                  s.onChainSigner.toLowerCase() === s.signer.toLowerCase() ? (
                    <span className="rounded border border-border/80 px-1 py-px font-mono text-[8px] uppercase text-muted-foreground">
                      on chain
                    </span>
                  ) : s.signer ? (
                    <span className="rounded border border-short/50 px-1 py-px font-mono text-[8px] uppercase text-short">
                      server differs
                    </span>
                  ) : (
                    <span className="rounded border border-warn/50 px-1 py-px font-mono text-[8px] uppercase text-warn">
                      local unreadable
                    </span>
                  )}
                </span>
              ) : (
                <span className="font-mono text-[11px] text-warn">unreadable</span>
              )}
            </Row>
            {s.lastTxHash && s.lastTxExplorerUrl && s.lastAnchoredAt ? (
              <Row label="Last anchor">
                <a
                  data-testid="link-proof-lasttx"
                  href={s.lastTxExplorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="hover-elevate flex items-center gap-1 rounded px-1 font-mono text-[11px] tabular-nums"
                >
                  {agoLabel(s.lastAnchoredAt)}
                  <ExternalLink className="size-3 text-muted-foreground" aria-hidden />
                </a>
              </Row>
            ) : null}
          </div>

          <div className="border-t border-border/50 px-3 py-2.5">
            {s.oracleVersion === '2' ? (
              <>
                {s.lastTxExplorerUrl || s.explorerContractUrl ? (
                  <a
                    data-testid="link-proof-v2"
                    href={s.lastTxExplorerUrl ?? s.explorerContractUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="hover-elevate flex h-8 w-full items-center justify-center gap-1.5 rounded border border-border/80 text-xs font-medium text-foreground"
                  >
                    <ShieldCheck className="size-3.5" aria-hidden />
                    Inspect quorum proof on chain
                    <ExternalLink className="size-3" aria-hidden />
                  </a>
                ) : null}
                <p className="mt-2 text-[10px] leading-snug text-muted-foreground">
                  The V2 contract verifies the signer set, threshold and every accepted quorum.
                  The legacy single-signature browser check does not apply.
                </p>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="button-proof-verify"
                  disabled={verifying}
                  onClick={() => void verify()}
                  className="hover-elevate flex h-8 w-full items-center justify-center gap-1.5 rounded border border-border/80 text-xs font-medium text-foreground disabled:opacity-50"
                >
                  {verifying ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <ShieldCheck className="size-3.5" aria-hidden />
                  )}
                  Verify signatures in this browser
                </button>

                {verifyError ? (
                  <p role="alert" className="mt-2 text-[11px] leading-snug text-short">
                    {verifyError}
                  </p>
                ) : rows ? (
                  <ul className="mt-2 space-y-1" data-testid="list-proof-results">
                    {rows.map((r) => (
                      <li
                        key={r.symbol}
                        className="flex items-center justify-between font-mono text-[11px] tabular-nums"
                      >
                        <span>{r.symbol}</span>
                        <span className={cn(r.ok ? 'text-long' : 'text-short')}>
                          {r.ok
                            ? `signer match ${shortAddr(r.recovered)}`
                            : 'SIGNATURE MISMATCH'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-[10px] leading-snug text-muted-foreground">
                    Recovers each price signature locally and compares it to the signer
                    read from the anchor contract on chain.
                  </p>
                )}
              </>
            )}
          </div>
        </>
      ) : (
        <p className="border-t border-border/50 px-3 py-2.5 text-[11px] text-muted-foreground">
          {'Loading anchor status\u2026'}
        </p>
      )}
    </div>
  );
}

/** Wraps any trigger (footer X LAYER chip) with the proof popover. */
export function ProofPopover({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  /**
   * Back is a dismiss gesture before it is navigation (DESIGN-MOBILE.md V2),
   * and every other overlay in this app obeys that. This one did not: with the
   * proof panel open, hardware back left the page entirely, so the same
   * gesture had two different outcomes depending on which overlay happened to
   * be open. On a phone that reads as the app losing your place.
   */
  useSheetBackClose(open, () => setOpen(false));
  /**
   * This trigger lives in the persistent shell, so a route change does not
   * unmount it and the hook's unmount cleanup never runs. Left open across a
   * navigation, its history entry would end up buried under the new route:
   * the next Back would move the reader without closing the panel, and the
   * one after that would close it AND navigate again. Closing on the route
   * change hands the entry back to the hook while it can still be reasoned
   * about.
   */
  const [location] = useLocation();
  useEffect(() => {
    setOpen(false);
  }, [location]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={10} className="w-[320px] p-0">
        <ProofContent />
      </PopoverContent>
    </Popover>
  );
}
