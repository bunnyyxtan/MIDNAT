/**
 * The legal hub (directive sections 39, 40, 71).
 *
 * One place that lists every document with its version, plus the two controls
 * that belong next to them: the privacy settings and the acknowledgement
 * record. A visitor should never have to hunt for what they agreed to.
 */
import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LEGAL_DOCUMENTS, legalRoute } from '@/lib/legal/documents';
import { useAcknowledgement } from '@/lib/legal/use-acknowledgement';
import { useConsent } from '@/lib/privacy/use-consent';
import { NETWORK } from '@/lib/wallet/chain';

export default function Legal() {
  const { openSettings, evaluation } = useConsent();
  const { review, status } = useAcknowledgement();

  return (
    <div
      data-testid="view-legal-index"
      className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6 lg:px-6 lg:pt-10"
    >
      <h1 className="font-sans text-[26px] font-bold leading-tight tracking-tight lg:text-[32px]">
        Legal
      </h1>
      <p className="mt-2 font-sans text-[14px] leading-relaxed text-muted-foreground">
        MIDNAT is an interface to smart contracts on {NETWORK.label}. It holds
        no funds and no accounts. These documents say what that means for you,
        in plain language and without boilerplate.
      </p>

      <ul className="mt-6 divide-y overflow-hidden rounded-lg border bg-card">
        {LEGAL_DOCUMENTS.map((doc) => (
          <li key={doc.slug}>
            <Link
              href={legalRoute(doc.slug)}
              data-testid={`link-legal-hub-${doc.slug}`}
              className="hover-elevate flex min-h-14 items-center gap-3 px-4 py-3"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-sans text-[14px] font-medium">
                  {doc.title}
                </span>
                <span className="mt-0.5 block font-sans text-[13px] leading-snug text-muted-foreground">
                  {doc.summary}
                </span>
                <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.08em] tabular-nums text-muted-foreground">
                  Version {doc.version}
                </span>
              </span>
              <ChevronRight
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
            </Link>
          </li>
        ))}
      </ul>

      <section className="mt-6 rounded-lg border bg-card p-4">
        <h2 className="font-sans text-[14px] font-semibold">Your choices</h2>
        <p className="mt-1 font-sans text-[13px] leading-relaxed text-muted-foreground">
          Optional storage is currently{' '}
          <span className="font-mono text-[12px] uppercase tracking-[0.08em] text-foreground">
            {evaluation.choices.preferences ? 'on' : 'off'}
          </span>
          . The risk acknowledgement for this browser is{' '}
          <span className="font-mono text-[12px] uppercase tracking-[0.08em] text-foreground">
            {status === 'ACCEPTED' ? 'recorded' : 'not recorded'}
          </span>
          .
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="button-legal-privacy-settings"
            onClick={openSettings}
          >
            Privacy settings
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="button-legal-review-ack"
            onClick={review}
          >
            {status === 'ACCEPTED'
              ? 'View acknowledgement'
              : 'Read the acknowledgement'}
          </Button>
        </div>
      </section>
    </div>
  );
}
