/**
 * The acknowledgement screen (directive sections 25-38, 41, 42, 58, 72).
 *
 * It appears once, before a first economic action, and never again until a
 * document version or the network moves. What it is careful never to be:
 *
 *  - It is not an authorization. The line above the buttons says so, because a
 *    screen that appears immediately before a wallet prompt can otherwise be
 *    read as part of the signing flow.
 *  - It is not pre-agreed. Nothing is ticked on arrival, Continue is dead
 *    until all four boxes are ticked by hand, and there is no "accept all".
 *  - It is not a wall. The four points are the four things that actually
 *    decide whether a person should press the button, and the documents are
 *    one tap away in a new tab so a reader keeps their place.
 *  - It does not resume anything. Accepting closes it. The reader presses the
 *    action again themselves.
 */
import { useEffect, useState } from 'react';
import { ResponsivePanel } from '@/components/responsive-panel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  ACKNOWLEDGEMENT_POINTS,
  type AcknowledgementReason,
} from '@/lib/legal/acknowledgement';
import {
  legalHref,
  LEGAL_DOCUMENTS,
  RISK_VERSION,
  TERMS_VERSION,
  TESTNET_VERSION,
  type LegalSlug,
} from '@/lib/legal/documents';
import { RISK_KEY_POINTS } from '@/lib/legal/risk-points';
import { useAcknowledgement } from '@/lib/legal/use-acknowledgement';
import { NETWORK } from '@/lib/wallet/chain';

const DATE = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const DOCUMENT_LINKS: readonly LegalSlug[] = ['terms', 'risk', 'testnet'];

function changeNotice(reason: AcknowledgementReason | null): string | null {
  switch (reason) {
    case 'terms-updated':
      return `The Terms of Use have changed since you last acknowledged them. Current version ${TERMS_VERSION}.`;
    case 'risk-updated':
      return `The Risk Disclosure has changed since you last acknowledged it. Current version ${RISK_VERSION}.`;
    case 'testnet-updated':
      return `The Testnet Disclosure has changed since you last acknowledged it. Current version ${TESTNET_VERSION}.`;
    case 'network-changed':
      return `MIDNAT is pointing at a different network than the one you acknowledged. An acknowledgement made on another deployment does not carry over to ${NETWORK.label}.`;
    default:
      return null;
  }
}

function DocumentLinks() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {DOCUMENT_LINKS.map((slug) => {
        const meta = LEGAL_DOCUMENTS.find((doc) => doc.slug === slug);
        if (!meta) return null;
        return (
          <li key={slug}>
            <a
              href={legalHref(slug)}
              target="_blank"
              rel="noreferrer"
              data-testid={`link-ack-${slug}`}
              className="rounded font-sans text-[13px] text-foreground underline underline-offset-4 hover:text-primary"
            >
              {meta.title}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function RiskAcknowledgement() {
  const {
    status,
    reason,
    open,
    actionLabel,
    acceptedAt,
    persisted,
    accept,
    dismiss,
  } = useAcknowledgement();
  const [ticked, setTicked] = useState<Record<string, boolean>>({});

  // Nothing carries over between openings: a reader who closed the screen
  // half way through starts from four empty boxes, not from three ticked ones.
  useEffect(() => {
    if (open) setTicked({});
  }, [open]);

  const reviewing = status === 'ACCEPTED';
  const allTicked = ACKNOWLEDGEMENT_POINTS.every((point) => ticked[point.id]);
  const notice = reviewing ? null : changeNotice(reason);

  return (
    <ResponsivePanel
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
      title={reviewing ? 'Risk acknowledgement' : 'Before your first action'}
      description={
        reviewing
          ? 'What this browser has acknowledged, and when.'
          : 'Four things to understand before you trade on MIDNAT.'
      }
      testId="panel-risk-acknowledgement"
      variant="dialog"
      elevated
      footer={
        reviewing ? (
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="button-ack-close"
              onClick={dismiss}
            >
              Close
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="font-sans text-[12px] leading-relaxed text-muted-foreground">
              Continuing records this acknowledgement. It does not authorize any
              transaction: your wallet signature is the only thing that ever
              moves funds.
              {actionLabel
                ? ` After you continue, press ${actionLabel} again to review and sign.`
                : ''}
            </p>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="ghost"
                data-testid="button-ack-cancel"
                className="min-h-11 sm:min-h-9"
                onClick={dismiss}
              >
                Not now
              </Button>
              <Button
                type="button"
                data-testid="button-ack-continue"
                className="min-h-11 sm:min-h-9"
                disabled={!allTicked}
                onClick={accept}
              >
                Continue
              </Button>
            </div>
          </div>
        )
      }
    >
      {reviewing ? (
        <div className="space-y-4">
          <p className="font-sans text-[13px] leading-relaxed text-muted-foreground">
            {acceptedAt === null
              ? 'This browser has an acknowledgement on record.'
              : `Acknowledged in this browser on ${DATE.format(new Date(acceptedAt))}.`}
          </p>
          <dl className="rounded-lg border bg-card px-4 py-1 font-mono text-[11px]">
            {[
              ['Terms of Use', TERMS_VERSION],
              ['Risk Disclosure', RISK_VERSION],
              ['Testnet Disclosure', TESTNET_VERSION],
              ['Network', NETWORK.label],
              ['Scope', 'This browser'],
            ].map(([label, value]) => (
              <div
                key={label}
                className="flex items-center justify-between gap-4 border-t border-border/50 py-2.5 first:border-t-0"
              >
                <dt className="uppercase tracking-[0.08em] text-muted-foreground">
                  {label}
                </dt>
                <dd className="tabular-nums text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="font-sans text-[13px] leading-relaxed text-muted-foreground">
            The record lives in this browser and is not tied to your wallet.
            MIDNAT did not ask your wallet to sign it, and clearing site data
            removes it, in which case you will be asked once more.
          </p>
          <DocumentLinks />
        </div>
      ) : (
        <div className="space-y-5">
          {notice ? (
            <p
              data-testid="text-ack-change-notice"
              className="rounded-lg border border-border/60 bg-muted/40 p-3 font-sans text-[13px] leading-relaxed text-foreground"
            >
              {notice}
            </p>
          ) : null}

          <ul className="space-y-3">
            {RISK_KEY_POINTS.map((point) => (
              <li key={point.id} className="rounded-lg border bg-card p-3.5">
                <h3 className="font-sans text-[13px] font-semibold">
                  {point.title}
                </h3>
                <p className="mt-1 font-sans text-[13px] leading-relaxed text-muted-foreground">
                  {point.body}
                </p>
              </li>
            ))}
          </ul>

          <div className="space-y-1.5">
            <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
              The documents
            </h3>
            <DocumentLinks />
            <p className="font-sans text-[12px] leading-relaxed text-muted-foreground">
              They open in a new tab, so you keep your place here.
            </p>
          </div>

          <fieldset className="space-y-1">
            <legend className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
              Please confirm
            </legend>
            {ACKNOWLEDGEMENT_POINTS.map((point) => (
              <label
                key={point.id}
                data-testid={`label-ack-${point.id}`}
                className="hover-elevate flex min-h-11 cursor-pointer items-start gap-3 rounded-lg px-2 py-2.5"
              >
                <Checkbox
                  className="mt-0.5 size-[18px]"
                  data-testid={`checkbox-ack-${point.id}`}
                  checked={ticked[point.id] === true}
                  onCheckedChange={(next) =>
                    setTicked((prev) => ({ ...prev, [point.id]: next === true }))
                  }
                />
                <span className="font-sans text-[13px] leading-relaxed">
                  {point.text}
                </span>
              </label>
            ))}
          </fieldset>

          <p className="font-sans text-[12px] leading-relaxed text-muted-foreground">
            This acknowledgement is recorded in this browser. It is not sent to
            a MIDNAT server, it is not linked to your wallet address, and your
            wallet is never asked to sign it.
            {persisted
              ? ''
              : ' Storage appears to be blocked here, so it may be asked again next visit.'}
          </p>
        </div>
      )}
    </ResponsivePanel>
  );
}
