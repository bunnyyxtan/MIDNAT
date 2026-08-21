import { useEffect, useState } from 'react';
import { ChevronDown, Loader2, X } from 'lucide-react';
import { AnchorAge } from '@/components/anchor-stat';
import { TradeRecordPanel } from '@/components/trade-detail-sheet';
import { InfoDot, type InfoCopy } from '@/components/info-dot';
import { liqDistancePct } from '@/components/position-card';
import { SideChip } from '@/components/side-chip';
import { Button } from '@/components/ui/button';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import type { ChainPositionView } from '@/lib/chain/positions';
import {
  fmtLeverage,
  fmtLiqDistance,
  fmtPct,
  fmtPnl,
  fmtPrice,
  fmtUsd,
  liqDistToneClass,
  liqFallSentence,
  liqPriceToneClass,
  liqReadout,
  liqTone,
  signCls,
} from '@/lib/format';
import { useSession } from '@/lib/session';
import { useChainClose } from '@/lib/use-chain-close';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { cn } from '@/lib/utils';

/**
 * Same copy the desktop table's column carries, because the question ("why is
 * my 1x liquidation price a couple of dollars?") is asked on whichever surface
 * the trader happens to be on.
 */
const LIQ_INFO: InfoCopy = {
  title: 'Liquidation price',
  body: 'The anchored mark at which your equity, meaning collateral plus PnL less funding, reaches the maintenance requirement the contract holds against the notional you opened. Leverage decides how far away that lands: at 10x it sits close to entry, and at 1x almost your whole margin absorbs the move, so the threshold can be a small fraction of entry.',
  formula: 'liquidates when collateral + PnL less funding reaches maintenance',
  source: 'MidnatClearingHouse.liquidationPrice',
};

interface PositionSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  positions: ChainPositionView[];
  title: string;
  /**
   * Opens the shared Intelligence Inspector in POSITION mode (V3 §49).
   * The sheet dismisses ITSELF through history first and hands over after
   * -- two stacked drawers would fight over the same back entry.
   */
  onAskPosition?: (position: ChainPositionView) => void;
}

function Row({
  label,
  children,
  testId,
  info,
}: {
  label: string;
  children: React.ReactNode;
  testId?: string;
  info?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between py-1">
      <dt className="flex items-center gap-0.5 font-sans text-xs text-muted-foreground">
        {label}
        {info}
      </dt>
      <dd data-testid={testId} className="font-mono text-[13px] tabular-nums">
        {children}
      </dd>
    </div>
  );
}

/**
 * One position card inside the sheet. Owns its own chain close so hooks are
 * never called in a loop: each card holds its own quote and write state.
 * Two step close: the button morphs into Keep/Confirm and reverts after 5s.
 * No optimistic UI -- the row leaves only on the next chain refetch.
 */
function SheetCard({
  position: p,
  onAskPosition,
  closeThen,
  onClosed,
}: {
  position: ChainPositionView;
  onAskPosition?: (position: ChainPositionView) => void;
  closeThen: (after: () => void) => void;
  onClosed: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const { address } = useSession();
  const close = useChainClose(p);

  // Two step confirm reverts on its own after 5 seconds of inaction.
  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), 5000);
    return () => clearTimeout(t);
  }, [confirming]);

  const dist = liqDistancePct(p);
  const liq = liqReadout(p);
  const tone = liqTone(dist, p.liquidationState);
  const fall = liqFallSentence(p, dist);
  const pnlPct =
    p.unrealizedPnl !== null && p.collateralUsd > 0
      ? (p.unrealizedPnl / p.collateralUsd) * 100
      : null;
  const pending = close.running;
  const confirmDisabled = pending || !close.ready || !close.canClose;

  return (
    <div
      key={p.id}
      data-testid={`sheet-position-${p.id}`}
      className="rounded-lg border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2">
          <span className="font-sans text-sm font-semibold">{p.symbol}</span>
          <SideChip side={p.side} />
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {fmtLeverage(p.leverage)}
          </span>
        </span>
        <span className="text-right">
          <span
            data-testid={`text-sheet-pnl-${p.id}`}
            className={cn(
              'block font-mono text-lg font-semibold tabular-nums',
              signCls(p.unrealizedPnl),
            )}
          >
            {p.unrealizedPnl !== null ? fmtPnl(p.unrealizedPnl) : '--'}
          </span>
          <span
            className={cn(
              'block font-mono text-[11px] tabular-nums opacity-80',
              signCls(p.unrealizedPnl),
            )}
          >
            {fmtPct(pnlPct)}
          </span>
        </span>
      </div>

      <dl className="mt-3 border-t border-border/60 pt-2">
        <Row label="Size">{fmtUsd(p.sizeUsd)}</Row>
        <Row label="Collateral">{fmtUsd(p.collateralUsd)}</Row>
        <Row label="Entry">{fmtPrice(p.entryPrice)}</Row>
        <Row label="Anchor mark">
          {p.markPrice !== null ? fmtPrice(p.markPrice) : '--'}
          <AnchorAge
            anchoredAt={p.markAnchoredAt}
            maxAgeSec={p.markMaxAgeSec}
            className="ml-1.5 text-[10px]"
          />
        </Row>
        <Row
          label="Liquidation"
          testId={`text-sheet-liq-${p.id}`}
          info={<InfoDot {...LIQ_INFO} align="end" testId={`info-sheet-liq-${p.id}`} />}
        >
          <span className={liqPriceToneClass(tone)} title={liq.hint ?? undefined}>
            {liq.label}
          </span>
          {dist !== null ? (
            <span className={cn('ml-1', liqDistToneClass(tone))}>
              ({fmtLiqDistance(dist, { suffix: ' away' })})
            </span>
          ) : null}
        </Row>
        <Row label="Funding paid">
          <span className={signCls(p.fundingPaid === null ? null : -p.fundingPaid)}>
            {p.fundingPaid !== null ? fmtPnl(-p.fundingPaid) : '--'}
          </span>
        </Row>
      </dl>

      {/* Says out loud which of the terminal's two prices this position is
          settled against, so the gap to the chart is never read as an error,
          and spells the threshold out as the move it actually requires. */}
      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">
        {fall ? `${fall} ` : ''}PnL, liquidation and funding price against that anchored report. The
        live price on the chart moves between posts.
      </p>

      {/* THE OPENING RECORD. Everything above is what the position is worth
          now; this is what the trader actually did -- the fill they got, the
          fee they paid, the block it happened in. It is folded away because a
          management sheet's first job is the close button, and opened inline
          rather than in a second drawer stacked on this one. */}
      <div className="mt-3">
        <button
          type="button"
          data-testid={`button-sheet-record-${p.id}`}
          aria-expanded={recordOpen}
          onClick={() => setRecordOpen((v) => !v)}
          className="flex w-full items-center justify-between rounded-md border px-3 py-2 text-left font-sans text-[11px] font-medium uppercase tracking-[0.1em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <span>Trade record</span>
          <ChevronDown
            className={cn('size-3.5 transition-transform', recordOpen && 'rotate-180')}
            aria-hidden
          />
        </button>
        {recordOpen ? (
          <div className="mt-2">
            <TradeRecordPanel address={address} positionId={p.id} live={p} />
          </div>
        ) : null}
      </div>

      <div className="mt-3">
        {confirming || pending ? (
          <div className="flex gap-2">
            <Button
              data-testid={`button-sheet-close-keep-${p.id}`}
              variant="ghost"
              className="h-11 flex-1 text-sm"
              disabled={pending}
              onClick={() => setConfirming(false)}
            >
              Keep open
            </Button>
            <Button
              data-testid={`button-sheet-close-confirm-${p.id}`}
              variant="destructive"
              className="h-11 flex-1 text-sm font-semibold"
              disabled={confirmDisabled}
              onClick={() => {
                void close.close().then((ok) => {
                  setConfirming(false);
                  if (ok) onClosed();
                });
              }}
            >
              {pending ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {close.stepText ?? 'Closing'}
                </>
              ) : (
                'Confirm close'
              )}
            </Button>
          </div>
        ) : (
          <div className="flex gap-2">
            {onAskPosition ? (
              <Button
                data-testid={`button-sheet-ask-${p.id}`}
                variant="outline"
                className="h-11 flex-1 text-sm"
                onClick={() => closeThen(() => onAskPosition(p))}
              >
                Ask MIDNAT
              </Button>
            ) : null}
            <Button
              data-testid={`button-sheet-close-${p.id}`}
              variant="outline"
              className="h-11 flex-1 text-sm"
              onClick={() => setConfirming(true)}
            >
              Close position
            </Button>
          </div>
        )}
        {confirming && !pending ? (
          <p className="mt-1.5 text-center font-sans text-[11px] leading-snug text-muted-foreground">
            {close.disabledReason
              ? close.disabledReason
              : 'Closes on chain at the contract quote. Reverts in 5s.'}
          </p>
        ) : null}
        {close.unknown ? (
          <p
            data-testid={`text-sheet-close-unknown-${p.id}`}
            className="mt-1.5 text-center font-sans text-[11px] leading-snug text-warn"
          >
            The transaction was submitted but the chain has not reported its outcome yet.
          </p>
        ) : close.error ? (
          <p
            data-testid={`text-sheet-close-error-${p.id}`}
            className="mt-1.5 text-center font-sans text-[11px] leading-snug text-short"
          >
            {close.error.title}. {close.error.message}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Position management sheet (DESIGN-MOBILE.md §8). Full detail rows plus a
 * two step close per card. Uses the same chain close path as the desktop
 * table, so copy and behavior never drift. No optimistic UI.
 */
export function PositionSheet({
  open,
  onOpenChange,
  positions,
  title,
  onAskPosition,
}: PositionSheetProps) {
  // Hardware back dismisses the sheet before it leaves the page.
  const closeThen = useSheetBackClose(open, () => onOpenChange(false));

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      onClose={() => onOpenChange(false)}
      shouldScaleBackground={false}
    >
      <DrawerContent
        data-testid="sheet-position"
        className="mt-0 max-h-[88dvh]"
      >
        <DrawerHeader className="border-b border-border/60 pb-3 text-left">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1.5">
              <DrawerTitle className="font-sans text-base">{title}</DrawerTitle>
              <DrawerDescription className="font-sans text-xs">
                {positions.length === 1
                  ? 'Open position'
                  : `${positions.length} open positions`}
              </DrawerDescription>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close position sheet"
              data-testid="button-position-sheet-dismiss"
              onClick={() => onOpenChange(false)}
              className="-mr-1.5 -mt-1 size-11 shrink-0 text-muted-foreground"
            >
              <X className="size-5" />
            </Button>
          </div>
        </DrawerHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {positions.map((p) => (
            <SheetCard
              key={p.id}
              position={p}
              onAskPosition={onAskPosition}
              closeThen={closeThen}
              onClosed={() => {
                if (positions.length <= 1) onOpenChange(false);
              }}
            />
          ))}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
