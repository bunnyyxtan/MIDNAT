import { useEffect, useState, type ReactNode } from 'react';
import { SeamMark } from '@/components/seam-mark';
import {
  Briefcase,
  CandlestickChart,
  Menu,
  Moon,
  Sun,
  Vault as VaultIcon,
} from 'lucide-react';
import { useTheme } from '@/lib/theme';
import { Link, useLocation } from 'wouter';
import {
  useGetMarketState,
  getGetMarketStateQueryKey,
} from '@midnat/api-client-react';
import { FreshnessDot, freshnessOf } from '@/components/freshness-dot';
import { IntelligenceOrb } from '@/components/intelligence-orb';
import { RegimeChip, type Regime } from '@/components/regime-chip';
import { WalletButton } from '@/components/wallet-button';
import { ProofPopover } from '@/components/proof-panel';
import { ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useConsent } from '@/lib/privacy/use-consent';
import { useNow } from '@/lib/use-now';
import { useWindowClass } from '@/lib/use-window-class';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { path: '/trade', label: 'Trade', icon: CandlestickChart },
  { path: '/vault', label: 'Vault', icon: VaultIcon },
  { path: '/portfolio', label: 'Portfolio', icon: Briefcase },
] as const;

/**
 * Compact and medium dock (DESIGN-MOBILE.md V2 §12): Trade IS the home
 * tab -- the market picker lives inside it, so Markets is not a door.
 * Positions sits one doorway behind Trade and Portfolio, and everything
 * secondary gathers under More.
 */
const DOCK_ITEMS = [
  { path: '/trade', label: 'Trade', icon: CandlestickChart },
  { path: '/portfolio', label: 'Portfolio', icon: Briefcase },
  { path: '/vault', label: 'Vault', icon: VaultIcon },
  { path: '/more', label: 'More', icon: Menu },
] as const;

/**
 * The status bar carries the legal doors on desktop. Two words, at the end of
 * the bar the trader already reads for engine truth, because a policy nobody
 * can find is a policy nobody has.
 */
function StatusLegalLinks() {
  const { openSettings } = useConsent();
  return (
    <>
      <span aria-hidden className="text-border">|</span>
      <Link
        href="/legal"
        data-testid="link-status-legal"
        className="hover-elevate rounded px-1.5 py-0.5 uppercase tracking-[0.08em]"
      >
        Legal
      </Link>
      <button
        type="button"
        data-testid="button-status-privacy"
        onClick={openSettings}
        className="hover-elevate rounded px-1.5 py-0.5 uppercase tracking-[0.08em]"
      >
        Privacy
      </button>
    </>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Permanently visible at every width (Mobile V2 closure item 1): theme is
  // a top-level control; More > Appearance stays as the secondary door.
  // Header room comes from compression (px-3 header, tighter chip, 4+4
  // address below sm), never from dropping theme access. after:-inset-1
  // pads the touch target to ~44px around the 36px visual.
  if (!mounted) return <div className="size-9" aria-hidden />;

  const isDark = theme === 'dark';
  return (
    <Button
      data-testid="button-theme-toggle"
      variant="ghost"
      size="icon"
      className="relative size-9 after:absolute after:-inset-1 after:content-['']"
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
    >
      {isDark ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
    </Button>
  );
}

/**
 * App shell (DESIGN.md §3): slim glass top bar, desktop status bar,
 * floating glass dock on mobile. Data surfaces below stay solid.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const now = useNow(1000);
  const wc = useWindowClass();
  // True app shell below lg (DESIGN-MOBILE.md V2 §10): the shell is exactly
  // one viewport tall, <main> owns the scroll, the dock never moves. The
  // desktop terminal keeps document flow with its sticky status bar.
  const isDesktop = wc === 'expanded';

  const marketState = useGetMarketState({
    query: {
      queryKey: getGetMarketStateQueryKey(),
      refetchInterval: 5000,
    },
  });
  const report = marketState.data;

  const isActive = (path: string) =>
    location === path || location.startsWith(`${path}/`);

  const feedState = freshnessOf(marketState.dataUpdatedAt, marketState.isError, now);
  const stalledSecs = Math.max(0, Math.floor((now - marketState.dataUpdatedAt) / 1000));

  return (
    <div
      className={cn(
        'flex flex-col',
        isDesktop ? 'min-h-viewport' : 'h-viewport overflow-hidden',
      )}
    >
      {/* h-14 sits on the header itself so the 1px border-b stays inside the
          border box. The terminal grid math (5.5rem chrome) depends on it. */}
      <header className="glass-float sticky top-0 z-50 h-14 border-b">
        <div className="flex h-full items-center gap-3 px-3 sm:px-4 lg:gap-5 lg:px-6">
          <Link
            href="/trade"
            data-testid="link-wordmark"
            className="flex select-none items-center gap-[7px] font-sans text-[15px] font-bold tracking-[0.22em] text-foreground"
          >
            <SeamMark size={18} />
            {/* Below 360px the header carries the orb, the theme toggle and
                the wallet CTA; the wordmark letters are the one thing the
                seam mark can say on its own, so they go first. */}
            <span className="hidden min-[360px]:inline">MIDNAT</span>
            <span className="sr-only min-[360px]:hidden">MIDNAT</span>
          </Link>

          <nav className="hidden h-full items-center gap-1 lg:flex" aria-label="Primary">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.path}
                href={item.path}
                data-testid={`link-nav-${item.label.toLowerCase()}`}
                // Where you are is stated, not just coloured: colour alone
                // leaves a screen reader with four identical links.
                aria-current={isActive(item.path) ? 'page' : undefined}
                className={cn(
                  'relative flex h-full items-center px-3 text-sm font-medium transition-colors',
                  isActive(item.path)
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
                {isActive(item.path) ? (
                  <span
                    aria-hidden
                    className="absolute inset-x-3 bottom-0 h-[2px] rounded-t bg-primary dark:bg-accent-bright"
                  />
                ) : null}
              </Link>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            {report ? (
              <RegimeChip
                mobileDotOnly
                regime={report.regime as Regime}
                headline={report.headline}
                nextTransition={{
                  regime: report.nextTransition.regime as Regime,
                  at: report.nextTransition.at,
                }}
              />
            ) : null}
            {/* The door into the Inspector (§45-§47), at every width: the
                sticky header is the only region that covers none of the
                terminal's protected surfaces and no live number. */}
            <IntelligenceOrb />
            <ThemeToggle />
            <WalletButton />
          </div>
        </div>
      </header>

      <main
        className={cn(
          'flex flex-1 flex-col',
          // Screen-owned scroll: padding clears the floating dock, and
          // overscroll containment stops rubber-banding from leaking into
          // the (non-scrolling) shell.
          !isDesktop && 'min-h-0 overflow-y-auto overscroll-contain pb-24',
        )}
      >
        {children}
      </main>

      {/* Desktop status bar: the trust surface, and the top bar's sibling.
          Same chrome material, same rim, same drop, inverted. The pair used
          to disagree (a lit pane on top, the page colour underneath), which
          made the header read as a slab dropped onto the app. */}
      <footer
        data-testid="status-bar"
        className="glass-chrome glass-chrome-bottom sticky bottom-0 z-40 hidden h-8 items-center gap-4 overflow-hidden whitespace-nowrap border-t px-6 font-mono text-[11px] text-muted-foreground lg:flex"
      >
        <span className="flex items-center gap-1.5">
          <FreshnessDot
            dataUpdatedAt={marketState.dataUpdatedAt}
            isError={marketState.isError}
            withLabel={false}
          />
          <span className="uppercase tracking-[0.08em]">
            {marketState.isError ? 'Engine unreachable' : 'Engine live'}
          </span>
        </span>
        {report ? (
          <>
            <span aria-hidden className="text-border">|</span>
            <span data-testid="text-status-regime" className="uppercase tracking-[0.08em]">
              {report.regime.replace('_', ' ')}
            </span>
            <span aria-hidden className="text-border">|</span>
            <span data-testid="text-status-headline" className="min-w-0 flex-1 truncate">
              {report.headline}
            </span>
            <span className="ml-auto flex items-center gap-4">
              {feedState !== 'LIVE' ? (
                <>
                  <span
                    data-testid="text-status-stalled"
                    className="tabular-nums uppercase tracking-[0.08em] text-warn"
                  >
                    {marketState.isError
                      ? 'Reconnecting'
                      : `Feed stalled ${stalledSecs}s`}
                  </span>
                  <span aria-hidden className="text-border">|</span>
                </>
              ) : null}
              <ProofPopover>
                <button
                  type="button"
                  data-testid="button-proof-footer"
                  className="hover-elevate flex items-center gap-1.5 rounded px-1.5 py-0.5 tracking-[0.08em]"
                >
                  <ShieldCheck className="size-3" aria-hidden />
                  X LAYER
                </button>
              </ProofPopover>
              <span aria-hidden className="text-border">|</span>
              <span className="tracking-[0.08em]">TESTNET</span>
              <StatusLegalLinks />
            </span>
          </>
        ) : (
          <span className="ml-auto flex items-center gap-4 tracking-[0.08em]">
            <ProofPopover>
              <button
                type="button"
                data-testid="button-proof-footer-idle"
                className="hover-elevate flex items-center gap-1.5 rounded px-1.5 py-0.5"
              >
                <ShieldCheck className="size-3" aria-hidden />
                X LAYER
              </button>
            </ProofPopover>
            <span aria-hidden className="text-border">|</span>
            <span>TESTNET</span>
            <StatusLegalLinks />
          </span>
        )}
      </footer>

      {/* Mobile: floating glass dock, persistent (never hover-gated). */}
      <nav
        data-testid="nav-mobile-dock"
        aria-label="Primary mobile"
        className={cn(
          'glass-float fixed inset-x-3 z-50 grid h-14 grid-cols-4 overflow-hidden rounded-2xl border lg:hidden',
          'bottom-[max(0.75rem,env(safe-area-inset-bottom))]',
        )}
      >
        {DOCK_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.path);
          return (
            <Link
              key={item.path}
              href={item.path}
              data-testid={`link-dock-${item.label.toLowerCase()}`}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex flex-col items-center justify-center gap-0.5 transition-colors',
                active
                  ? 'text-primary dark:text-accent-bright'
                  : 'text-muted-foreground',
              )}
            >
              <Icon className="size-[18px]" aria-hidden />
              <span className="text-[10px] font-medium">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
