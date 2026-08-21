import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useLocation } from 'wouter';
import type { Market } from '@midnat/api-client-react';
import { Button } from '@/components/ui/button';
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import { Input } from '@/components/ui/input';
import { fmtPct, fmtPrice, signCls } from '@/lib/format';
import { marketChip, tradableMarkets } from '@/lib/market-listing';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { cn } from '@/lib/utils';

function MarketRow({
  market: m,
  current,
  onSelect,
}: {
  market: Market;
  current: boolean;
  onSelect: (symbol: string) => void;
}) {
  const chip = marketChip(m);
  return (
    <button
      type="button"
      data-testid={`button-market-${m.symbol}`}
      onClick={() => onSelect(m.symbol)}
      className={cn(
        'hover-elevate flex min-h-14 w-full items-center justify-between gap-3 border-b border-border/60 px-4 text-left',
        current && 'toggle-elevate toggle-elevated',
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className="font-sans text-sm font-semibold">{m.symbol}</span>
          {chip === 'HALTED' ? (
            <span className="inline-flex h-5 items-center rounded bg-short/12 px-1.5 font-mono text-[10px] font-semibold tracking-wide text-short">
              HALTED
            </span>
          ) : chip === 'PAUSED' ? (
            <span className="inline-flex h-5 items-center rounded bg-warn/12 px-1.5 font-mono text-[10px] font-semibold tracking-wide text-warn">
              PAUSED
            </span>
          ) : null}
        </span>
        <span className="truncate font-sans text-[11px] text-muted-foreground">
          {m.name}
          {m.referenceState !== 'CURRENT' ? (
            <span className="font-mono">
              {' \u00b7 '}ref {m.referenceState.toLowerCase()}
            </span>
          ) : null}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5 font-mono tabular-nums">
        <span className="text-sm font-semibold">{fmtPrice(m.markPrice)}</span>
        <span className={cn('text-xs', signCls(m.change24h))}>{fmtPct(m.change24h)}</span>
      </span>
    </button>
  );
}

interface MarketPickerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  markets: Market[];
  currentSymbol: string;
}

/**
 * Market picker (DESIGN-MOBILE.md V2 §13): Trade is home, so the market
 * list is a sheet inside it, not a separate tab. Quality is shown honestly
 * per row -- HALTED / PAUSED chips and a non-current reference state are
 * facts the trader needs BEFORE entering, not surprises after.
 */
export function MarketPickerSheet({
  open,
  onOpenChange,
  markets,
  currentSymbol,
}: MarketPickerSheetProps) {
  const [, navigate] = useLocation();
  const [query, setQuery] = useState('');
  const closeThen = useSheetBackClose(open, () => onOpenChange(false));

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  // The picker offers exactly what the clearing house lists. The engine prices
  // more symbols than that, but a symbol no position can be opened against is
  // not a market this sheet has any business offering: choosing one only ever
  // led to a dead end. Those prices live on the Markets page instead.
  const tradable = tradableMarkets(markets);
  const q = query.trim().toLowerCase();
  const listed = q
    ? tradable.filter(
        (m) =>
          m.symbol.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
      )
    : tradable;
  const listedTotal = tradable.length;

  const select = (symbol: string) => {
    if (symbol === currentSymbol) {
      closeThen();
      return;
    }
    // Navigation happens AFTER the sheet's history entry is consumed, so
    // the back button from the new market never resurrects the picker.
    closeThen(() => navigate(`/trade/${symbol}`));
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange} shouldScaleBackground={false}>
      <DrawerContent data-testid="sheet-market-picker" className="mt-0 h-[85dvh]">
        <DrawerHeader className="border-b border-border/60 pb-3 text-left">
          <div className="flex items-center justify-between gap-3">
            <DrawerTitle className="font-sans text-base">Markets</DrawerTitle>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close market picker"
              data-testid="button-picker-dismiss"
              onClick={() => closeThen()}
              className="-mr-1.5 size-11 shrink-0 text-muted-foreground"
            >
              <X className="size-5" />
            </Button>
          </div>
          <div className="relative mt-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search symbol or name"
              aria-label="Search markets"
              data-testid="input-market-search"
              className="h-11 pl-9 text-[15px]"
            />
          </div>
        </DrawerHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
          {listed.map((m) => (
            <MarketRow
              key={m.symbol}
              market={m}
              current={m.symbol === currentSymbol}
              onSelect={select}
            />
          ))}
          {listed.length === 0 ? (
            <p
              data-testid="text-picker-empty"
              className="px-4 py-10 text-center font-sans text-sm text-muted-foreground"
            >
              No market matches {'\u201c'}
              {query}
              {'\u201d'}. MIDNAT lists {listedTotal} stock perpetuals right now.
            </p>
          ) : null}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
