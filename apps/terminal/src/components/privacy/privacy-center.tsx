/**
 * The Privacy Center (directive sections 14-21, 45, 48, 53, 71).
 *
 * It is a control surface, not a brochure. Everything it lists is read from
 * the storage inventory, so a key cannot exist in the product and be missing
 * here. Everything it offers actually moves storage: turning the optional
 * category off deletes those keys in the same action, and the panel then names
 * what it removed rather than asserting that something happened.
 *
 * There is no analytics toggle and no marketing toggle. MIDNAT has neither, and
 * a switch that governs nothing is a lie with a nice animation.
 */
import { ResponsivePanel } from '@/components/responsive-panel';
import { Switch } from '@/components/ui/switch';
import { legalRoute } from '@/lib/legal/documents';
import {
  CONSENT_LIFETIME_DAYS,
  NO_OPTIONAL_CONSENT,
  ALL_OPTIONAL_CONSENT,
} from '@/lib/privacy/consent';
import { STORAGE_INVENTORY } from '@/lib/privacy/inventory';
import { useConsent } from '@/lib/privacy/use-consent';
import { Link } from 'wouter';

const DATE = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

function formatDate(ms: number): string {
  return DATE.format(new Date(ms));
}

const NECESSARY = STORAGE_INVENTORY.filter(
  (entry) => entry.category === 'necessary',
);
const OPTIONAL = STORAGE_INVENTORY.filter(
  (entry) => entry.category === 'preferences',
);
const HOSTING = STORAGE_INVENTORY.filter(
  (entry) => entry.category === 'hosting',
);

function KeyRow({
  storageKey,
  purpose,
  duration,
}: {
  storageKey: string;
  purpose: string;
  duration: string;
}) {
  return (
    <li className="border-t border-border/50 py-2.5 first:border-t-0">
      <p className="break-all font-mono text-[11px] text-muted-foreground">
        {storageKey}
      </p>
      <p className="mt-0.5 font-sans text-[13px] leading-snug text-foreground">
        {purpose}
      </p>
      <p className="mt-0.5 font-sans text-[12px] leading-snug text-muted-foreground">
        {duration}
      </p>
    </li>
  );
}

export function PrivacyCenter() {
  const {
    evaluation,
    settingsOpen,
    closeSettings,
    save,
    persisted,
    lastCleared,
    lastRetained,
  } = useConsent();

  const allowed = evaluation.choices.preferences;
  const decidedAt = evaluation.record?.decidedAt ?? null;

  return (
    <ResponsivePanel
      open={settingsOpen}
      onOpenChange={(next) => {
        if (!next) closeSettings();
      }}
      title="Privacy settings"
      description="What MIDNAT keeps in this browser, and what you allow."
      testId="panel-privacy-center"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
            {allowed ? 'Optional storage on' : 'Optional storage off'}
          </span>
          <div className="flex items-center gap-4">
            <Link
              href={legalRoute('cookies')}
              data-testid="link-privacy-center-cookies"
              onClick={closeSettings}
              className="font-sans text-[12px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              Storage policy
            </Link>
            <Link
              href={legalRoute('privacy')}
              data-testid="link-privacy-center-privacy"
              onClick={closeSettings}
              className="font-sans text-[12px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              Privacy policy
            </Link>
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        <p className="font-sans text-[13px] leading-relaxed text-muted-foreground">
          MIDNAT&rsquo;s own code sets no cookies. It has no analytics, no
          advertising technology and no third party trackers, so there is
          nothing of that kind to switch off here. The hosting platform that
          serves this deployment sets one routing cookie that MIDNAT does not
          control and cannot delete from here. What MIDNAT keeps, and that one
          hosting cookie, are listed below, key by key.
        </p>

        {evaluation.signalApplied ? (
          <p
            data-testid="text-privacy-signal"
            className="rounded-lg border border-border/60 bg-muted/40 p-3 font-sans text-[12px] leading-relaxed text-muted-foreground"
          >
            Your browser sends a privacy signal
            {evaluation.record === null ? '' : ' as well as your saved choice'}.
            MIDNAT reads it as a request to keep optional storage off, so
            anything you have not deliberately allowed here is off instead of
            on, which is where it would otherwise start. You can still turn it
            on below if you want it.
          </p>
        ) : null}

        {/* The default has to be stated where it can be acted on, not only in
            the policy: a visitor who never chose anything is entitled to know
            that something is on, and to turn it off in the same glance. */}
        {evaluation.record === null && !evaluation.signalApplied ? (
          <p
            data-testid="text-privacy-default"
            className="rounded-lg border border-border/60 bg-muted/40 p-3 font-sans text-[12px] leading-relaxed text-muted-foreground"
          >
            You have not set a preference here, so MIDNAT is using its default:
            interface memory is on. It stays on this device, it is never sent
            anywhere, and turning it off below deletes it immediately and is
            remembered for good.
          </p>
        ) : null}

        {evaluation.signalOverridden ? (
          <p
            data-testid="text-privacy-signal-override"
            className="rounded-lg border border-border/60 bg-muted/40 p-3 font-sans text-[12px] leading-relaxed text-muted-foreground"
          >
            Your browser sends a privacy signal, and you allowed optional
            storage here anyway. Your choice is being honoured over the signal.
            Turn the switch off to follow the signal again.
          </p>
        ) : null}

        {/* Optional, first: it is the only thing on this panel a visitor can
            actually decide, so it does not sit below a wall of reading. */}
        <section
          data-testid="section-privacy-optional"
          className="rounded-lg border bg-card p-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h3 className="font-sans text-[14px] font-semibold">
                Interface preferences
              </h3>
              <p className="mt-1 font-sans text-[13px] leading-relaxed text-muted-foreground">
                Remember your theme, chart workspace and chart drawings on this
                device. Optional. The terminal works exactly the same without
                it, it simply starts fresh each visit.
              </p>
            </div>
            <Switch
              checked={allowed}
              data-testid="switch-consent-preferences"
              aria-label="Allow interface preference storage"
              onCheckedChange={(next) =>
                save(
                  next ? ALL_OPTIONAL_CONSENT : NO_OPTIONAL_CONSENT,
                  'privacy-center',
                )
              }
            />
          </div>
          <ul className="mt-3">
            {OPTIONAL.map((entry) => (
              <KeyRow
                key={entry.key}
                storageKey={entry.key}
                purpose={entry.purpose}
                duration={entry.duration}
              />
            ))}
          </ul>
          <p className="mt-3 font-sans text-[12px] leading-relaxed text-muted-foreground">
            Changes apply immediately. Turning this off deletes those keys from
            this device straight away.
          </p>
          {lastCleared.length > 0 && !allowed ? (
            <p
              data-testid="text-privacy-cleared"
              className="mt-2 font-mono text-[11px] leading-relaxed text-muted-foreground"
            >
              Removed: {lastCleared.join(', ')}
            </p>
          ) : null}
          {lastRetained.length > 0 && !allowed ? (
            <p
              data-testid="text-privacy-retained"
              className="mt-2 font-mono text-[11px] leading-relaxed text-destructive"
            >
              Still on this device: {lastRetained.join(', ')}. This browser
              refused to delete them. Clear site data in your browser settings
              to remove them by hand.
            </p>
          ) : null}
        </section>

        <section data-testid="section-privacy-necessary">
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
            Strictly necessary
          </h3>
          <p className="mt-1.5 font-sans text-[13px] leading-relaxed text-muted-foreground">
            These run the terminal itself: your wallet session, the record of
            your choices, and the fair use identity that keeps one visitor from
            exhausting shared Intelligence capacity. They cannot be switched
            off while you use MIDNAT, and clearing site data in your browser
            removes them.
          </p>
          <ul className="mt-3 rounded-lg border bg-card px-4 py-1">
            {NECESSARY.map((entry) => (
              <KeyRow
                key={entry.key}
                storageKey={entry.key}
                purpose={entry.purpose}
                duration={entry.duration}
              />
            ))}
          </ul>
        </section>

        {HOSTING.length > 0 ? (
          <section data-testid="section-privacy-hosting">
            <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
              Set by the hosting platform
            </h3>
            <p className="mt-1.5 font-sans text-[13px] leading-relaxed text-muted-foreground">
              The hosting platform that serves this deployment sets this cookie
              for request routing. MIDNAT does not set it, does not read it, and
              cannot delete it from here. It carries no MIDNAT data and is not
              used for analytics, advertising or profiling. Clearing site data
              in your browser removes it.
            </p>
            <ul className="mt-3 rounded-lg border bg-card px-4 py-1">
              {HOSTING.map((entry) => (
                <KeyRow
                  key={entry.key}
                  storageKey={entry.key}
                  purpose={entry.purpose}
                  duration={entry.duration}
                />
              ))}
            </ul>
          </section>
        ) : null}

        <section className="space-y-1.5">
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
            Your record
          </h3>
          <p className="font-sans text-[13px] leading-relaxed text-muted-foreground">
            {decidedAt === null
              ? 'No choice has been recorded in this browser yet.'
              : allowed
                ? `Recorded on ${formatDate(decidedAt)}. It stands for ${CONSENT_LIFETIME_DAYS} days and then returns to the default, which allows the same thing. Nothing will interrupt you to ask.`
                : `Recorded on ${formatDate(decidedAt)}. Turning it off is kept until you change it here: it does not lapse after ${CONSENT_LIFETIME_DAYS} days the way an acceptance does.`}
          </p>
          {!persisted ? (
            <p
              data-testid="text-privacy-not-persisted"
              className="font-sans text-[13px] leading-relaxed text-warning"
            >
              This choice could not be saved in this browser, so it applies to
              this visit only. Storage may be blocked by your browser settings.
            </p>
          ) : null}
          <p className="font-sans text-[13px] leading-relaxed text-muted-foreground">
            This panel governs storage in this browser only. It is not a
            trading setting: your privacy choice never affects whether you can
            trade, and it is never sent to a MIDNAT server.
          </p>
        </section>
      </div>
    </ResponsivePanel>
  );
}
