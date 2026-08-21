/**
 * The single global wallet connect surface (V2 directive sections 2-24, 33-48,
 * 73-100). Desktop: centered dialog. Mobile: bottom sheet. Both render the
 * same flow, driven entirely by the session machine phase -- there is no
 * local "connecting" boolean to drift out of sync.
 *
 * Motion law (sections 3, 49-51, 63): backdrop fade; the dialog settles INTO
 * dead center from just below it -- fade + 24px rise + scale from 0.975,
 * ease-out, no bounce, no trigger-origin morph, no staggered row theater.
 * Close is faster and exits downward the way it came. The dialog owns its
 * centering transform entirely in CSS (.connect-dialog): Tailwind v4
 * translate utilities live on the standalone `translate` property, which
 * composes with keyframe transforms and double-shifted the panel to the top
 * of the screen during the old animation. Reduced motion: fades only
 * (handled in index.css).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowUpRight, Lock, Wallet as WalletIcon, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';
import { useSession, type WalletProviderId } from '@/lib/session';
import { NETWORK } from '@/lib/wallet/chain';
import { WALLET_INSTALL_URLS, walletDisplayName, type DetectedWallet } from '@/lib/wallet/providers';
import { detectEnvironment, markHandoff, walletHandoffLink } from '@/lib/wallet/mobile-links';
import okxIcon from '@/assets/wallets/okx.svg';
import metamaskIcon from '@/assets/wallets/metamask.svg';
import rabbyIcon from '@/assets/wallets/rabby.svg';
import coinbaseIcon from '@/assets/wallets/coinbase.svg';

type FlowView =
  | 'select'
  | 'waiting'
  | 'checking'
  | 'switch'
  | 'switching'
  | 'rejected'
  | 'failed'
  | 'success';

function shortAddr(address: string): string {
  return `${address.slice(0, 6)}\u2026${address.slice(-4)}`;
}

function WalletGlyph({ wallet, size = 'md' }: { wallet: DetectedWallet | { id: WalletProviderId; icon: string | null; name: string }; size?: 'md' | 'lg' }) {
  const dim = size === 'lg' ? 'size-12 rounded-xl' : 'size-9 rounded-lg';
  const img = size === 'lg' ? 'size-7' : 'size-5';
  if (wallet.icon) {
    return (
      <span className={cn(dim, 'grid shrink-0 place-items-center overflow-hidden border border-border/60 bg-card')}>
        <img src={wallet.icon} alt="" className={img} draggable={false} />
      </span>
    );
  }
  if (wallet.id === 'okx') {
    return (
      <span className={cn(dim, 'grid shrink-0 place-items-center bg-white')}>
        <img src={okxIcon} alt="" className={cn(img, 'invert-0')} draggable={false} />
      </span>
    );
  }
  if (wallet.id === 'metamask') {
    return (
      <span className={cn(dim, 'grid shrink-0 place-items-center border border-border/60 bg-white')}>
        <img src={metamaskIcon} alt="" className={img} draggable={false} />
      </span>
    );
  }
  if (wallet.id === 'rabby') {
    return (
      <span className={cn(dim, 'grid shrink-0 place-items-center border border-border/60 bg-white')}>
        <img src={rabbyIcon} alt="" className={img} draggable={false} />
      </span>
    );
  }
  if (wallet.id === 'coinbase') {
    return (
      <span className={cn(dim, 'shrink-0 overflow-hidden border border-border/60')}>
        <img src={coinbaseIcon} alt="" className="size-full" draggable={false} />
      </span>
    );
  }
  return (
    <span className={cn(dim, 'grid shrink-0 place-items-center border border-border/60 bg-card text-muted-foreground')}>
      <WalletIcon className={img} aria-hidden />
    </span>
  );
}

/**
 * The confirmation mark. A stroke that draws once, in the panel's own accent,
 * so success reads as something that just happened rather than as a status
 * light the surface is holding on.
 */
function ConnectedMark() {
  return (
    <svg
      viewBox="0 0 40 40"
      className="size-10"
      role="img"
      aria-label="Connected"
      data-testid="mark-connect-success"
    >
      <circle
        className="connect-check-ring"
        cx="20"
        cy="20"
        r="18"
        fill="none"
        stroke="hsl(var(--primary) / 0.35)"
        strokeWidth="1.5"
        style={{ transformOrigin: 'center' }}
      />
      <path
        className="connect-check-path"
        d="M13 20.5 18 25.5 27.5 15"
        fill="none"
        stroke="hsl(var(--primary))"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ConnectFlow({ onRequestClose }: { onRequestClose: () => void }) {
  const {
    phase,
    failure,
    attemptWalletId,
    wallets,
    connectIntent,
    preselectedWallet,
    handoffExpired,
    connect,
    cancelAttempt,
    clearFailure,
    switchNetwork,
    deferSwitch,
    closeConnect,
    address,
    providerId,
    connectOpen,
  } = useSession();

  const [lastTried, setLastTried] = useState<WalletProviderId | null>(null);
  const sawAttemptRef = useRef(false);
  const env = useMemo(() => detectEnvironment(), []);

  // What the session looked like when this surface opened. An attempt that
  // ends on the same wallet AND the same account changed nothing; reporting a
  // flat "Connected" there is how a switch that never moved used to look
  // exactly like one that did.
  const openedWithRef = useRef<{ address: string | null; walletId: WalletProviderId | null }>({
    address: null,
    walletId: null,
  });
  useEffect(() => {
    if (connectOpen) openedWithRef.current = { address, walletId: providerId };
    // Captured once per opening, deliberately not on every address change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectOpen]);
  const sameAccount =
    openedWithRef.current.address !== null &&
    address !== null &&
    providerId === openedWithRef.current.walletId &&
    address.toLowerCase() === openedWithRef.current.address.toLowerCase();

  useEffect(() => {
    if (!connectOpen) {
      sawAttemptRef.current = false;
      return;
    }
    if (
      phase === 'REQUESTING' ||
      phase === 'NETWORK_CHECK' ||
      phase === 'SWITCH_PROMPT' ||
      phase === 'SWITCHING'
    ) {
      sawAttemptRef.current = true;
    }
  }, [connectOpen, phase]);

  const view: FlowView = (() => {
    if (failure) return failure.code === 'REJECTED' ? 'rejected' : 'failed';
    if (phase === 'REQUESTING') return 'waiting';
    if (phase === 'NETWORK_CHECK') return 'checking';
    if (phase === 'SWITCH_PROMPT') return 'switch';
    if (phase === 'SWITCHING') return 'switching';
    if (phase === 'READY' && sawAttemptRef.current) return 'success';
    return 'select';
  })();

  // Restrained success beat, then dismiss (section 21). No confetti.
  useEffect(() => {
    if (view !== 'success') return;
    // A switch that changed nothing needs long enough to be read, not the
    // 850ms congratulation beat.
    const t = window.setTimeout(() => closeConnect(), sameAccount ? 2600 : 850);
    return () => window.clearTimeout(t);
  }, [view, sameAccount, closeConnect]);

  const startConnect = (id: WalletProviderId) => {
    setLastTried(id);
    void connect(id).catch(() => {
      // The machine already carries the failure; the promise is advisory.
    });
  };

  const intentLine =
    connectIntent?.kind === 'OPEN_ORDER'
      ? 'Connect to continue -- your order draft stays on the ticket.'
      : connectIntent?.kind === 'VIEW_ACCOUNT'
        ? 'Connect to see your positions, orders, and history.'
        : 'Pick the wallet that holds your trading account.';

  const attemptName = walletDisplayName(attemptWalletId ?? lastTried ?? 'injected');
  const walletForGlyph =
    wallets.find((w) => w.id === (attemptWalletId ?? lastTried)) ?? null;

  return (
    <div className="flex flex-col">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div>
          <h2 className="font-sans text-base font-bold leading-tight">
            {view === 'select' && 'Connect wallet'}
            {view === 'waiting' && `Waiting for ${attemptName}`}
            {view === 'checking' && 'Checking network'}
            {(view === 'switch' || view === 'switching') && 'Switch network'}
            {view === 'rejected' && 'Connection cancelled'}
            {view === 'failed' && 'Could not connect'}
            {view === 'success' && (sameAccount ? 'Still connected' : 'Connected')}
          </h2>
          {view === 'select' ? (
            <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{intentLine}</p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onRequestClose}
          data-testid="button-connect-close"
          className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Close"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      {/* Body */}
      <div className="px-5 pb-5 pt-4">
        {view === 'select' ? (
          <div className="connect-view" data-testid="view-connect-select">
            {handoffExpired ? (
              <p className="mb-3 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-[13px] leading-snug text-warn-foreground">
                That connection request expired. Start again below.
              </p>
            ) : null}
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Recommended
            </p>
            <div className="mt-2 flex flex-col gap-2">
              {wallets
                .filter((w) => w.tier === 'recommended')
                .map((w) => (
                  <WalletRow
                    key={w.id}
                    wallet={w}
                    highlighted={preselectedWallet === w.id}
                    connectedId={providerId}
                    connectedAddress={address}
                    env={env}
                    onConnect={startConnect}
                  />
                ))}
            </div>
            {wallets.some((w) => w.tier === 'more') ? (
              <>
                <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  More options
                </p>
                <div className="mt-2 flex flex-col gap-2">
                  {wallets
                    .filter((w) => w.tier === 'more')
                    .map((w) => (
                      <WalletRow
                        key={w.id}
                        wallet={w}
                        highlighted={preselectedWallet === w.id}
                        connectedId={providerId}
                        connectedAddress={address}
                        env={env}
                        onConnect={startConnect}
                      />
                    ))}
                </div>
              </>
            ) : null}
          </div>
        ) : null}

        {view === 'waiting' ? (
          <div
            className="connect-view flex flex-col items-center py-6 text-center"
            data-testid="view-connect-waiting"
          >
            {/* The wallet mark, breathing. The trader has just been sent to
                another window; the halo is this surface saying it is still
                here and still waiting, which a 16px spinner never did. */}
            <span className="connect-halo" aria-hidden>
              {walletForGlyph ? (
                <WalletGlyph wallet={walletForGlyph} size="lg" />
              ) : (
                <span className="grid size-12 place-items-center rounded-xl border border-border/60 bg-card text-muted-foreground">
                  <WalletIcon className="size-7" aria-hidden />
                </span>
              )}
            </span>
            <p className="mt-5 max-w-[19rem] text-sm leading-relaxed text-muted-foreground">
              Approve the connection request in {attemptName}. MIDNAT never asks for your keys
              or a signature to connect.
            </p>
            <span
              className="connect-sweep mt-5 h-0.5 w-32"
              role="progressbar"
              aria-label={`Waiting for ${attemptName}`}
            />
            <Button
              variant="outline"
              className="mt-5 h-9 px-4 text-sm"
              onClick={cancelAttempt}
              data-testid="button-wallet-cancel"
            >
              Cancel
            </Button>
          </div>
        ) : null}

        {view === 'checking' ? (
          <div
            className="connect-view flex flex-col items-center gap-3 py-10"
            data-testid="view-connect-checking"
          >
            <span className="text-sm text-muted-foreground">Checking {NETWORK.label}</span>
            <span
              className="connect-sweep h-0.5 w-32"
              role="progressbar"
              aria-label={`Checking ${NETWORK.label}`}
            />
          </div>
        ) : null}

        {view === 'switch' ? (
          <div className="connect-view py-2" data-testid="view-connect-switch">
            <p className="text-sm leading-relaxed text-muted-foreground">
              Your wallet is connected, but it is on a different network. MIDNAT trades on{' '}
              <span className="font-semibold text-foreground">{NETWORK.label}</span>.
            </p>
            <div className="mt-4 flex gap-2">
              <Button
                className="h-10 flex-1 text-sm font-semibold"
                onClick={() => void switchNetwork()}
                data-testid="button-switch-network"
              >
                Switch network
              </Button>
              <Button
                variant="outline"
                className="h-10 px-4 text-sm"
                onClick={() => {
                  deferSwitch();
                  closeConnect();
                }}
                data-testid="button-switch-defer"
              >
                Not now
              </Button>
            </div>
          </div>
        ) : null}

        {view === 'switching' ? (
          <div
            className="connect-view flex flex-col items-center gap-3 py-10 text-center"
            data-testid="view-connect-switching"
          >
            <span className="max-w-[19rem] text-sm text-muted-foreground">
              Approve the switch to {NETWORK.label} in {attemptName}
            </span>
            <span
              className="connect-sweep h-0.5 w-32"
              role="progressbar"
              aria-label={`Switching to ${NETWORK.label}`}
            />
          </div>
        ) : null}

        {view === 'rejected' ? (
          <div className="connect-view py-2" data-testid="view-connect-rejected">
            <p className="text-sm leading-relaxed text-muted-foreground">
              No wallet was connected and nothing changed.
              {address && providerId ? (
                <> You are still connected with {walletDisplayName(providerId)}.</>
              ) : null}
            </p>
            <div className="mt-4 flex gap-2">
              <Button
                className="h-10 flex-1 text-sm font-semibold"
                onClick={() => {
                  clearFailure();
                  if (lastTried) startConnect(lastTried);
                }}
                data-testid="button-wallet-retry"
              >
                Try again
              </Button>
              <Button
                variant="outline"
                className="h-10 px-4 text-sm"
                onClick={clearFailure}
                data-testid="button-wallet-back"
              >
                Pick another wallet
              </Button>
            </div>
          </div>
        ) : null}

        {view === 'failed' ? (
          <div className="connect-view py-2" data-testid="view-connect-failed">
            <p className="text-sm leading-relaxed text-muted-foreground">
              {failure?.message ?? 'The wallet could not complete the connection.'}
            </p>
            <div className="mt-4 flex gap-2">
              {failure?.code === 'SWITCH_REJECTED' || failure?.code === 'SWITCH_FAILED' ? (
                <Button
                  className="h-10 flex-1 text-sm font-semibold"
                  onClick={() => {
                    clearFailure();
                    void switchNetwork();
                  }}
                  data-testid="button-wallet-retry"
                >
                  Try switch again
                </Button>
              ) : (
                <Button
                  className="h-10 flex-1 text-sm font-semibold"
                  onClick={() => {
                    clearFailure();
                    if (lastTried) startConnect(lastTried);
                  }}
                  data-testid="button-wallet-retry"
                >
                  Try again
                </Button>
              )}
              <Button
                variant="outline"
                className="h-10 px-4 text-sm"
                onClick={clearFailure}
                data-testid="button-wallet-back"
              >
                Pick another wallet
              </Button>
            </div>
          </div>
        ) : null}

        {view === 'success' ? (
          <div
            className="connect-view flex flex-col items-center py-8 text-center"
            data-testid="view-connect-success"
          >
            {/* A mark that draws itself, not a status dot. The old green pip
                was the same shape the product uses for live/stale telemetry,
                which made a one-off confirmation look like a standing state. */}
            <ConnectedMark />
            {address ? (
              <p className="mt-3 font-mono text-sm font-semibold tabular-nums">{shortAddr(address)}</p>
            ) : null}
            <p className="mt-1 text-xs text-muted-foreground">
              {walletDisplayName(providerId ?? lastTried ?? 'injected')} &middot; {NETWORK.label}
            </p>
            {sameAccount ? (
              <p
                className="mt-2 max-w-[17rem] text-[12.5px] leading-snug text-muted-foreground"
                data-testid="text-same-account"
              >
                Same account as before. To use another one, choose it in{' '}
                {walletDisplayName(providerId ?? lastTried ?? 'injected')} when it asks.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Footer: scope truth, one quiet line (sections 23-24, 70). The amber
          pip that used to lead it was a warning tone spent on a sentence that
          is not a warning -- the line says the connection CANNOT move money.
          A lock states the scope without borrowing the risk palette. */}
      <div className="border-t border-border/60 px-5 py-3">
        <p className="flex items-start gap-2 text-[11.5px] leading-snug text-muted-foreground">
          <Lock className="mt-px size-3 shrink-0 text-muted-foreground/70" aria-hidden />
          <span>
            {NETWORK.label} -- connecting identifies your trading account. It never moves funds
            or places a trade.
          </span>
        </p>
      </div>
    </div>
  );
}

function WalletRow({
  wallet,
  highlighted,
  connectedId,
  connectedAddress,
  env,
  onConnect,
}: {
  wallet: DetectedWallet;
  highlighted: boolean;
  /** The wallet this session is currently connected through, if any. */
  connectedId: WalletProviderId | null;
  connectedAddress: string | null;
  env: ReturnType<typeof detectEnvironment>;
  onConnect: (id: WalletProviderId) => void;
}) {
  const { connectIntent } = useSession();
  const rowClass = cn(
    'flex h-13 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors',
    // Rows read against the dialog's own glass body, never against the page:
    // the parent has already occluded the terminal, so this layer only owes
    // hierarchy. Both tokens live with the rest of the glass system in index.css.
    'glass-row',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    highlighted && '[--glass-row-line-color:hsl(var(--primary)/0.6)] ring-1 ring-primary/40',
  );

  if (wallet.installed) {
    // The row you are already on is the one people click when they want a
    // different account, so it says what it will actually do rather than
    // pretending to be a fresh connection.
    const isCurrent = wallet.id === connectedId && connectedAddress !== null;
    return (
      <button
        type="button"
        className={cn(rowClass, 'glass-row-interactive hover:border-border')}
        onClick={() => onConnect(wallet.id)}
        data-testid={`button-wallet-${wallet.id}`}
      >
        <WalletGlyph wallet={wallet} />
        <span className="min-w-0 flex-1">
          {/* The row you are already connected through says so in words. A
              coloured pip here read as a health light, and it was the same
              shape the terminal uses for feed state two panels away. */}
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold">{wallet.name}</span>
            {isCurrent ? (
              <span className="shrink-0 rounded-full border border-border/70 px-1.5 py-px font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                In use
              </span>
            ) : null}
          </span>
          {isCurrent ? (
            <span className="block truncate font-mono text-[11px] tabular-nums text-muted-foreground">
              {shortAddr(connectedAddress)}
            </span>
          ) : highlighted ? (
            <span className="block text-xs text-primary">Continue in this wallet</span>
          ) : null}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {isCurrent ? 'Switch account' : 'Ready'}
        </span>
      </button>
    );
  }

  // Not installed. Mobile browsers hand off to the wallet app via its official
  // universal link (sections 76-78, 90-92); desktop shows the install page.
  if (
    env.isMobileUa &&
    (wallet.id === 'okx' || wallet.id === 'metamask' || wallet.id === 'coinbase')
  ) {
    const handoffId = wallet.id; // const capture keeps the narrowed type inside the closure
    return (
      <a
        href={walletHandoffLink(handoffId)}
        className={cn(rowClass, 'glass-row-interactive hover:border-border')}
        onClick={() => markHandoff(handoffId, connectIntent)}
        data-testid={`button-wallet-${handoffId}`}
      >
        <WalletGlyph wallet={wallet} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{wallet.name}</span>
          <span className="block text-xs text-muted-foreground">Opens the app</span>
        </span>
        <ArrowUpRight className="size-4 text-muted-foreground" aria-hidden />
      </a>
    );
  }

  if (wallet.id !== 'injected') {
    return (
      <div className={cn(rowClass, 'cursor-default')}>
        <WalletGlyph wallet={wallet} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{wallet.name}</span>
          <span className="block text-xs text-muted-foreground">Not installed</span>
        </span>
        <a
          href={WALLET_INSTALL_URLS[wallet.id]}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-accent"
          data-testid={`link-wallet-install-${wallet.id}`}
        >
          Install
          <ArrowUpRight className="size-3" aria-hidden />
        </a>
      </div>
    );
  }

  return null;
}

export function ConnectSurface() {
  const { connectOpen, closeConnect, phase } = useSession();
  const isMobile = useIsMobile();

  const busy = phase === 'REQUESTING' || phase === 'NETWORK_CHECK' || phase === 'SWITCHING';

  // Every dismissal path (X button, Escape, scrim tap, swipe) funnels through
  // session.closeConnect, which owns the honest-teardown semantics: it cancels
  // a pending attempt (or defers a parked switch prompt to WRONG_NETWORK) and
  // clears any failure before closing (sections 41-44). The surface never
  // duplicates that logic.
  const requestClose = closeConnect;

  if (isMobile) {
    return (
      <Drawer
        open={connectOpen}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DrawerContent data-testid="sheet-connect-wallet" className="px-0 pb-[env(safe-area-inset-bottom)]">
          <DrawerTitle className="sr-only">Connect wallet</DrawerTitle>
          <ConnectFlow onRequestClose={requestClose} />
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <DialogPrimitive.Root
      open={connectOpen}
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="connect-overlay fixed inset-0 z-50" />
        <DialogPrimitive.Content
          data-testid="dialog-connect-wallet"
          className={cn(
            'connect-dialog glass-modal fixed z-50 w-[calc(100vw-2rem)] max-w-[440px]',
            'rounded-2xl border focus:outline-none',
          )}
          onInteractOutside={(event) => {
            // Keep the dialog anchored while a wallet prompt is out (section 41).
            // Escape still dismisses via Radix default -> onOpenChange -> requestClose,
            // which cancels the attempt first.
            if (busy) event.preventDefault();
          }}
        >
          <DialogPrimitive.Title className="sr-only">Connect wallet</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Choose a wallet to connect to MIDNAT on {NETWORK.label}.
          </DialogPrimitive.Description>
          <ConnectFlow onRequestClose={closeConnect} />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
