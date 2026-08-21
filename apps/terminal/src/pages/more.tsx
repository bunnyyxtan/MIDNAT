import { useEffect, useState } from 'react';
import {
  ChevronRight,
  Code2,
  ExternalLink,
  FileCheck,
  Layers,
  LineChart,
  Moon,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useTheme } from '@/lib/theme';
import { Link } from 'wouter';
import { ProofPopover } from '@/components/proof-panel';
import { WalletButton } from '@/components/wallet-button';
import { useAcknowledgement } from '@/lib/legal/use-acknowledgement';
import { useConsent } from '@/lib/privacy/use-consent';
import { NETWORK } from '@/lib/wallet/chain';

/**
 * More (DESIGN-MOBILE.md V2 §12): the fourth dock door. Wallet, network
 * truth, trust surfaces and secondary destinations -- honest rows only,
 * nothing here pretends to be a feature it is not.
 */

function ThemeRow() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      data-testid="button-more-theme"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      className="hover-elevate flex min-h-12 w-full items-center justify-between px-4 text-left"
    >
      <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
        {mounted && isDark ? (
          <Sun className="size-4 text-muted-foreground" aria-hidden />
        ) : (
          <Moon className="size-4 text-muted-foreground" aria-hidden />
        )}
        Appearance
      </span>
      <span className="font-mono text-xs text-muted-foreground">
        {mounted ? (isDark ? 'Dark' : 'Light') : ''}
      </span>
    </button>
  );
}

function PrivacyRow() {
  const { openSettings, evaluation } = useConsent();
  return (
    <button
      type="button"
      data-testid="button-more-privacy"
      onClick={openSettings}
      className="hover-elevate flex min-h-12 w-full items-center justify-between px-4 text-left"
    >
      <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
        <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden />
        Privacy settings
      </span>
      <span className="font-mono text-xs uppercase text-muted-foreground">
        {evaluation.choices.preferences ? 'Optional on' : 'Optional off'}
      </span>
    </button>
  );
}

function AcknowledgementRow() {
  const { review, status } = useAcknowledgement();
  return (
    <button
      type="button"
      data-testid="button-more-acknowledgement"
      onClick={review}
      className="hover-elevate flex min-h-12 w-full items-center justify-between px-4 text-left"
    >
      <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
        <FileCheck className="size-4 text-muted-foreground" aria-hidden />
        Risk acknowledgement
      </span>
      <span className="font-mono text-xs uppercase text-muted-foreground">
        {status === 'ACCEPTED' ? 'Recorded' : 'Not recorded'}
      </span>
    </button>
  );
}

export default function More() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col" data-testid="view-more">
      <div className="px-4 pb-3 pt-5">
        <h1 className="font-sans text-[22px] font-bold leading-none tracking-tight">More</h1>
      </div>

      {/* Wallet: connect state, balance and disconnect live in the button
          and its account sheet -- one wallet brain for the whole app. */}
      <section
        data-testid="section-more-wallet"
        aria-labelledby="heading-more-wallet"
        className="mx-4 flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3"
      >
        <span className="flex min-w-0 flex-col">
          <h2 id="heading-more-wallet" className="font-sans text-[13px] font-medium">
            Wallet
          </h2>
          <span className="truncate font-sans text-[11px] text-muted-foreground">
            Session, balance and disconnect
          </span>
        </span>
        <WalletButton />
      </section>

      <section
        data-testid="section-more-network"
        aria-labelledby="heading-more-network"
        className="mx-4 mt-3 divide-y divide-border/50 rounded-lg border bg-card"
      >
        <div className="flex min-h-12 items-center justify-between px-4">
          <h2 id="heading-more-network" className="font-sans text-[13px] font-medium">
            Network
          </h2>
          <span className="flex items-center gap-2 font-mono text-xs tabular-nums text-muted-foreground">
            {NETWORK.label}
            <span className="inline-flex h-5 items-center rounded bg-muted px-1.5 font-mono text-[10px] font-semibold tracking-wide">
              TESTNET
            </span>
          </span>
        </div>
        <ProofPopover>
          <button
            type="button"
            data-testid="button-more-proof"
            className="hover-elevate flex min-h-12 w-full items-center justify-between px-4 text-left"
          >
            <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
              <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
              On-chain proof
            </span>
            <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
          </button>
        </ProofPopover>
        <ThemeRow />
      </section>

      <section
        data-testid="section-more-links"
        aria-labelledby="heading-more-links"
        className="mx-4 mt-3 divide-y divide-border/50 rounded-lg border bg-card"
      >
        <h2 id="heading-more-links" className="sr-only">
          Links
        </h2>
        <Link
          href="/markets"
          data-testid="link-more-markets"
          className="hover-elevate flex min-h-12 items-center justify-between px-4"
        >
          <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
            <LineChart className="size-4 text-muted-foreground" aria-hidden />
            All markets
          </span>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
        </Link>
        <Link
          href="/positions"
          data-testid="link-more-positions"
          className="hover-elevate flex min-h-12 items-center justify-between px-4"
        >
          <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
            <Layers className="size-4 text-muted-foreground" aria-hidden />
            Positions and orders
          </span>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
        </Link>
      </section>

      {/* Legal and privacy are rows like any other: no modal hunt, no footer
          in six point type. */}
      <section
        data-testid="section-more-legal"
        aria-labelledby="heading-more-legal"
        className="mx-4 mt-3 divide-y divide-border/50 rounded-lg border bg-card"
      >
        <h2 id="heading-more-legal" className="sr-only">
          Legal and privacy
        </h2>
        <Link
          href="/legal"
          data-testid="link-more-legal"
          className="hover-elevate flex min-h-12 items-center justify-between px-4"
        >
          <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
            <Scale className="size-4 text-muted-foreground" aria-hidden />
            Terms, risk and policies
          </span>
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
        </Link>
        <PrivacyRow />
        <AcknowledgementRow />
      </section>

      <section
        data-testid="section-more-about"
        aria-labelledby="heading-more-about"
        className="mx-4 mt-3 rounded-lg border bg-card px-4 py-3"
      >
        <h2 id="heading-more-about" className="font-sans text-[13px] font-medium">
          About MIDNAT
        </h2>
        <p className="mt-1.5 font-sans text-xs leading-relaxed text-muted-foreground">
          A production-grade perpetuals protocol deployed on {NETWORK.label}.
          Trade execution, oracle verification, risk controls, vault liquidity
          and settlement run against on-chain contracts. Test collateral has no
          monetary value; mainnet is an institutional scale program.
        </p>
        <a
          href="https://github.com/bunnyyxtan/MIDNAT"
          target="_blank"
          rel="noreferrer"
          data-testid="link-more-source"
          className="hover-elevate -mx-1.5 mt-2.5 flex items-center justify-between rounded-md px-1.5 py-1.5"
        >
          <span className="flex items-center gap-2.5 font-sans text-[13px] font-medium">
            <Code2 className="size-4 text-muted-foreground" aria-hidden />
            Source code
          </span>
          <ExternalLink className="size-4 text-muted-foreground" aria-hidden />
        </a>
      </section>
    </div>
  );
}
