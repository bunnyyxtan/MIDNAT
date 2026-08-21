import type { Dispatch, SetStateAction } from 'react';
import { X } from 'lucide-react';
import type { Market } from '@midnat/api-client-react';
import { OrderTicket } from '@/components/order-ticket';
import { Button } from '@/components/ui/button';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import { fmtPct, fmtPrice, signCls } from '@/lib/format';
import type { TicketDraft } from '@/lib/ticket-draft';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { cn } from '@/lib/utils';

interface TradeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  market: Market;
  capReason?: string;
  draft: TicketDraft;
  setDraft: Dispatch<SetStateAction<TicketDraft>>;
}

/**
 * Full screen order entry (DESIGN-MOBILE.md §7). The same ticket brain as
 * the desktop aside; draft state lives above, so dismissing the sheet
 * preserves the draft. The CTA footer never scrolls away.
 */
export function TradeSheet({
  open,
  onOpenChange,
  market,
  capReason,
  draft,
  setDraft,
}: TradeSheetProps) {
  // Hardware back dismisses the sheet before it leaves the page; the
  // returned closeThen lets the ticket navigate AFTER the sheet's history
  // entry is consumed (View position from the success state).
  const closeThen = useSheetBackClose(open, () => onOpenChange(false));
  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={() => onOpenChange(false)}
      shouldScaleBackground={false}
    >
      <DrawerContent data-testid="sheet-trade" className="mt-0 h-[92dvh]">
        <DrawerHeader className="border-b border-border/60 pb-3 text-left">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1.5">
              <DrawerTitle className="font-sans text-base">
                Trade {market.symbol}
              </DrawerTitle>
              <DrawerDescription className="font-mono text-xs tabular-nums">
                mark {fmtPrice(market.markPrice)}{' '}
                <span className={cn(signCls(market.change24h))}>
                  {fmtPct(market.change24h)}
                </span>{' '}
                24h
              </DrawerDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close trade sheet"
              data-testid="button-sheet-dismiss"
              onClick={() => closeThen()}
              className="-mr-1.5 -mt-1 size-11 shrink-0 text-muted-foreground"
            >
              <X className="size-5" />
            </Button>
          </div>
        </DrawerHeader>
        <OrderTicket
          market={market}
          capReason={capReason}
          draft={draft}
          setDraft={setDraft}
          layout="sheet"
          flow="review"
          onSubmitSuccess={() => onOpenChange(false)}
          onRequestClose={closeThen}
        />
      </DrawerContent>
    </Drawer>
  );
}
