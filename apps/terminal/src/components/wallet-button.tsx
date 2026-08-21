/**
 * Navbar wallet control (V2 directive sections 21, 33-36, 59, 69).
 *
 * Disconnected: a single quiet CTA that opens the global connect surface.
 * Resuming: a placeholder chip so the UI never flashes "Connect" and then
 * swaps to a connected chip (section 30).
 * Connected: compact chip (status dot + short address). Desktop opens an
 * account popover; mobile opens an account bottom sheet. Wrong network shows
 * a persistent, calm alert state -- never the raw numeric chain id.
 */

import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { ArrowLeftRight, Copy, ExternalLink, LogOut, PieChart, RefreshCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';
import { useSession } from '@/lib/session';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { NETWORK, explorerAddressUrl } from '@/lib/wallet/chain';
import { walletDisplayName } from '@/lib/wallet/providers';

function shortAddr(address: string): string {
  return `${address.slice(0, 6)}\u2026${address.slice(-4)}`;
}

/** Tighter truncation for the compact header chip (below sm). */
function shortAddrTight(address: string): string {
  return `${address.slice(0, 4)}\u2026${address.slice(-4)}`;
}

export function WalletButton() {
  const {
    address,
    providerId,
    resuming,
    wrongNetwork,
    requestConnect,
    switchNetwork,
    disconnect,
  } = useSession();
  const isMobile = useIsMobile();
  const [, navigate] = useLocation();
  const [sheetOpen, setSheetOpen] = useState(false);
  // The account sheet rides the same ownership-safe hardware-back rail as
  // every other mobile sheet (Mobile V2 closure item 4): back dismisses the
  // sheet, never the page; menu actions that navigate or open other
  // surfaces run through closeThen AFTER our history entry is consumed.
  const closeThen = useSheetBackClose(sheetOpen, () => setSheetOpen(false));
  // Crossing to desktop while the sheet is open: the drawer unmounts and
  // the dropdown takes over, so consume our history entry immediately.
  useEffect(() => {
    if (!isMobile && sheetOpen) closeThen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMobile, sheetOpen]);

  if (resuming) {
    return (
      <div
        data-testid="chip-wallet-resuming"
        className="h-9 w-32 animate-pulse rounded-md border border-border/60 bg-card/50"
        aria-hidden
      />
    );
  }

  if (!address) {
    return (
      <Button
        data-testid="button-connect-wallet"
        className="h-9 px-3.5 text-[13px] font-semibold sm:px-4 sm:text-sm"
        onClick={() => requestConnect()}
      >
        {/* Header compression (closure item 1): the full label overflows a
            320px header once the theme toggle is back; "Connect" below sm. */}
        <span className="sm:hidden">Connect</span>
        <span className="hidden sm:inline">Connect wallet</span>
      </Button>
    );
  }

  const chip = (
    <Button
      variant="outline"
      data-testid="button-wallet-chip"
      className="h-9 gap-1.5 px-2.5 font-mono text-[13px] font-semibold tabular-nums sm:gap-2 sm:px-3"
      onClick={isMobile ? () => setSheetOpen(true) : undefined}
    >
      <span
        className={cn('size-1.5 rounded-full', wrongNetwork ? 'bg-warn animate-pulse' : 'bg-long')}
        aria-hidden
      />
      {/* Header compression (closure item 1): 6+4 address from sm up, 4+4
          below. In the wrong-network state the compact chip gives its row
          to the alert -- the full address is one tap away in the sheet. */}
      <span className="hidden sm:inline">{shortAddr(address)}</span>
      {!wrongNetwork ? <span className="sm:hidden">{shortAddrTight(address)}</span> : null}
      {wrongNetwork ? (
        <span
          data-testid="text-wrong-network"
          className="rounded-sm bg-warn/15 px-1.5 py-0.5 font-sans text-[10px] font-bold uppercase tracking-wide text-warn"
        >
          Wrong network
        </span>
      ) : null}
    </Button>
  );

  const copyAddress = () => {
    void navigator.clipboard
      .writeText(address)
      .then(() => toast.success('Address copied'))
      .catch(() => toast.error('Could not copy the address'));
  };

  const accountHeader = (
    <div className="px-2 py-1.5">
      <p className="text-xs font-semibold text-muted-foreground">
        {walletDisplayName(providerId ?? 'injected')}
      </p>
      <p className="mt-0.5 break-all font-mono text-xs font-semibold tabular-nums text-foreground">
        {address}
      </p>
      <p className="mt-1.5 flex items-center gap-1.5 text-xs">
        <span
          className={cn('size-1.5 rounded-full', wrongNetwork ? 'bg-warn' : 'bg-long')}
          aria-hidden
        />
        <span className={wrongNetwork ? 'font-semibold text-warn' : 'text-muted-foreground'}>
          {wrongNetwork ? 'Wrong network' : NETWORK.label}
        </span>
      </p>
    </div>
  );

  if (isMobile) {
    return (
      <>
        {chip}
        <Drawer open={sheetOpen} onOpenChange={setSheetOpen}>
          <DrawerContent data-testid="sheet-account" className="pb-[env(safe-area-inset-bottom)]">
            <DrawerTitle className="sr-only">Account</DrawerTitle>
            <div className="flex items-start justify-between px-4 pt-4">
              <div className="min-w-0">{accountHeader}</div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => closeThen()}
                className="grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                data-testid="button-account-close"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>
            <div className="flex flex-col gap-1 px-4 pb-5 pt-2">
              {wrongNetwork ? (
                <Button
                  className="h-11 justify-start gap-2 text-sm font-semibold"
                  onClick={() => closeThen(() => void switchNetwork())}
                  data-testid="menu-switch-network"
                >
                  <RefreshCcw className="size-4" aria-hidden />
                  Switch to {NETWORK.label}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2 text-sm"
                onClick={copyAddress}
                data-testid="menu-copy-address"
              >
                <Copy className="size-4" aria-hidden />
                Copy address
              </Button>
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2 text-sm"
                asChild
                data-testid="menu-explorer"
              >
                <a href={explorerAddressUrl(address)} target="_blank" rel="noreferrer">
                  <ExternalLink className="size-4" aria-hidden />
                  View on explorer
                </a>
              </Button>
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2 text-sm"
                onClick={() => closeThen(() => navigate('/portfolio'))}
                data-testid="menu-portfolio"
              >
                <PieChart className="size-4" aria-hidden />
                Portfolio
              </Button>
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2 text-sm"
                onClick={() => closeThen(() => requestConnect())}
                data-testid="menu-switch-wallet"
              >
                <ArrowLeftRight className="size-4" aria-hidden />
                Switch wallet
              </Button>
              <Button
                variant="ghost"
                className="h-11 justify-start gap-2 text-sm text-short hover:text-short"
                onClick={() => closeThen(() => disconnect())}
                data-testid="menu-disconnect"
              >
                <LogOut className="size-4" aria-hidden />
                Disconnect
              </Button>
            </div>
          </DrawerContent>
        </Drawer>
      </>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{chip}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        {accountHeader}
        <DropdownMenuSeparator />
        {wrongNetwork ? (
          <DropdownMenuItem
            onClick={() => void switchNetwork()}
            data-testid="menu-switch-network"
            className="gap-2 font-semibold"
          >
            <RefreshCcw className="size-4" aria-hidden />
            Switch to {NETWORK.label}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={copyAddress} data-testid="menu-copy-address" className="gap-2">
          <Copy className="size-4" aria-hidden />
          Copy address
        </DropdownMenuItem>
        <DropdownMenuItem asChild data-testid="menu-explorer" className="gap-2">
          <a href={explorerAddressUrl(address)} target="_blank" rel="noreferrer">
            <ExternalLink className="size-4" aria-hidden />
            View on explorer
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => navigate('/portfolio')}
          data-testid="menu-portfolio"
          className="gap-2"
        >
          <PieChart className="size-4" aria-hidden />
          Portfolio
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => requestConnect()}
          data-testid="menu-switch-wallet"
          className="gap-2"
        >
          <ArrowLeftRight className="size-4" aria-hidden />
          Switch wallet
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={disconnect}
          data-testid="menu-disconnect"
          className="gap-2 text-short focus:text-short"
        >
          <LogOut className="size-4" aria-hidden />
          Disconnect
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
