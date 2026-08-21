import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { InfoDot, type InfoCopy } from '@/components/info-dot';
import { TradeDetailSheet } from '@/components/trade-detail-sheet';
import { liqDistancePct } from '@/components/position-card';
import { SideChip } from '@/components/side-chip';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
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
import { cn } from '@/lib/utils';

function CloseButton({ position }: { position: ChainPositionView }) {
  const [open, setOpen] = useState(false);

  // Shared close flow: the same chain write path and copy as the mobile
  // position sheet (DESIGN-MOBILE.md §8), so surfaces never drift.
  const close = useChainClose(position);
  const disabled = close.running || !close.ready || !close.canClose;

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (close.running) return;
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          data-testid={`button-close-${position.id}`}
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs"
        >
          Close
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 space-y-3 p-3">
        <div className="space-y-1">
          <p className="text-sm font-medium">
            Close {position.side} {position.symbol} {fmtUsd(position.sizeUsd)}?
          </p>
          <p className="text-xs leading-snug text-muted-foreground">
            Closes on chain at the contract quote plus a slippage guard. This cannot be undone.
          </p>
          {close.disabledReason && !close.running ? (
            <p
              data-testid={`text-close-blocked-${position.id}`}
              className="text-xs leading-snug text-warn"
            >
              {close.disabledReason}
            </p>
          ) : null}
          {close.unknown ? (
            <p
              data-testid={`text-close-unknown-${position.id}`}
              className="text-xs leading-snug text-warn"
            >
              The transaction was submitted but the chain has not reported its outcome yet.
            </p>
          ) : close.error ? (
            <p
              data-testid={`text-close-error-${position.id}`}
              className="text-xs leading-snug text-short"
            >
              {close.error.title}. {close.error.message}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button
            data-testid={`button-close-cancel-${position.id}`}
            variant="ghost"
            size="sm"
            className="h-8 text-xs"
            onClick={() => setOpen(false)}
            disabled={close.running}
          >
            Keep open
          </Button>
          <Button
            data-testid={`button-close-confirm-${position.id}`}
            variant="destructive"
            size="sm"
            className="h-8 text-xs"
            disabled={disabled}
            onClick={() => {
              void close.close().then((ok) => {
                if (ok) setOpen(false);
              });
            }}
          >
            {close.running ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {close.stepText ?? 'Closing'}
              </>
            ) : (
              'Close position'
            )}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const HEAD_CLS =
  'h-8 font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground';
const CELL_CLS = 'py-1.5 font-mono text-[13px] tabular-nums';

/**
 * The column that gets read as broken. On a 1x position the threshold sits a
 * couple of dollars under a two hundred dollar entry, which looks like a bug
 * until you know the contract charges maintenance against the notional you
 * opened, and that at 1x your margin absorbs almost the entire fall.
 */
const LIQ_INFO: InfoCopy = {
  title: 'Liquidation price',
  body: 'The anchored mark at which your equity, meaning collateral plus PnL less funding, reaches the maintenance requirement the contract holds against the notional you opened. Leverage decides how far away that lands: at 10x it sits close to entry, and at 1x almost your whole margin absorbs the move, so the threshold can be a small fraction of entry. It is measured against the anchored mark, not the live price on the chart.',
  formula: 'liquidates when collateral + PnL less funding reaches maintenance',
  source: 'MidnatClearingHouse.liquidationPrice',
};

interface PositionsTableProps {
  positions: ChainPositionView[];
  /**
   * Only open positions live on chain, so this table renders them alone.
   * History is served from an explorer link elsewhere (position history from
   * the chain is not available yet), never from engine records.
   */
  variant: 'open';
  emptyText: ReactNode;
  /**
   * Opens the shared Intelligence Inspector on this position (V3 §49).
   * Desktop's entry point into POSITION mode -- there is no position sheet
   * here, so the row carries the door. Absent on hosts with no Inspector.
   */
  onAsk?: (position: ChainPositionView) => void;
}

/**
 * The authoritative record (DESIGN.md law 2). Dense, mono, decimal-honest.
 */
export function PositionsTable({
  positions,
  variant,
  emptyText,
  onAsk,
}: PositionsTableProps) {
  const { address } = useSession();
  // The position the trader opened the full on-chain record for. A row is a
  // summary; the record behind it carries the fill, the fees and the block.
  const [recordId, setRecordId] = useState<number | null>(null);
  const recordFor = positions.find((p) => p.id === recordId) ?? null;

  if (positions.length === 0) {
    return (
      <div
        data-testid={`empty-positions-${variant}`}
        className="flex flex-1 items-center justify-center py-8 text-sm text-muted-foreground"
      >
        {emptyText}
      </div>
    );
  }

  return (
    <>
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={HEAD_CLS}>Market</TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>Size</TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>Lev</TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>Entry</TableHead>
          <TableHead
            className={cn(HEAD_CLS, 'text-right')}
            title="The last signed price anchored on chain. Your PnL, liquidation price and fills are all computed from it, so it can sit a little away from the live price at the top of the page, which keeps moving between posts."
          >
            Anchor mark
          </TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>
            <span className="inline-flex items-center gap-0.5">
              Liq. price
              <InfoDot {...LIQ_INFO} align="end" testId="info-liq-price" />
            </span>
          </TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>Liq. dist</TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>PnL</TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')}>Funding</TableHead>
          <TableHead className={cn(HEAD_CLS, 'text-right')} aria-label="Actions" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {positions.map((p) => {
            const pnlPct =
              p.unrealizedPnl !== null && p.collateralUsd > 0
                ? (p.unrealizedPnl / p.collateralUsd) * 100
                : null;
            // Distance to liquidation as a pct of mark: the risk number the
            // liquidation ladder uses, amber inside 10% (DESIGN.md §12). One
            // shared helper, signed by side, so this column cannot drift from
            // the card, the sheet and the risk ladder.
            const liq = liqReadout(p);
            const liqDist = liqDistancePct(p);
            const tone = liqTone(liqDist, p.liquidationState);
            return (
              // Clicking the row opens the record for a mouse, but the row is
              // not itself a control: it already contains Ask and Close, and a
              // <tr role="button"> would swallow their keyboard activation and
              // nest one button inside another. The market cell carries the
              // real button.
              <TableRow
                key={p.id}
                data-testid={`row-position-${p.id}`}
                onClick={() => setRecordId(p.id)}
                className="group cursor-pointer"
              >
                <TableCell className={cn(CELL_CLS, 'font-sans')}>
                  <span className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid={`button-record-${p.id}`}
                      aria-label={`Open the full record of the ${p.symbol} position`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setRecordId(p.id);
                      }}
                      className="flex items-center gap-1.5 rounded-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <ChevronRight
                        className="size-3.5 shrink-0 text-muted-foreground/40 transition-colors group-hover:text-foreground"
                        aria-hidden
                      />
                      <span className="text-[13px] font-semibold">{p.symbol}</span>
                    </button>
                    <SideChip side={p.side} />
                  </span>
                </TableCell>
                <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtUsd(p.sizeUsd)}</TableCell>
                <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtLeverage(p.leverage)}</TableCell>
                <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtPrice(p.entryPrice)}</TableCell>
                <TableCell className={cn(CELL_CLS, 'text-right')}>
                  {p.markPrice !== null ? fmtPrice(p.markPrice) : '--'}
                </TableCell>
                <TableCell
                  data-testid={`text-liq-price-${p.id}`}
                  className={cn(CELL_CLS, 'text-right', liqPriceToneClass(tone))}
                  title={liq.hint ?? liqFallSentence(p, liqDist) ?? undefined}
                >
                  {liq.label}
                </TableCell>
                <TableCell
                  data-testid={`text-liq-dist-${p.id}`}
                  className={cn(CELL_CLS, 'text-right', liqDistToneClass(tone))}
                >
                  {fmtLiqDistance(liqDist, { digits: 1 })}
                </TableCell>
                <TableCell
                  data-testid={`text-pnl-${p.id}`}
                  className={cn(CELL_CLS, 'text-right', signCls(p.unrealizedPnl))}
                >
                  {p.unrealizedPnl !== null ? fmtPnl(p.unrealizedPnl) : '--'}
                  {pnlPct !== null ? (
                    <span className="ml-1 text-[11px] opacity-80">({fmtPct(pnlPct)})</span>
                  ) : null}
                </TableCell>
                <TableCell
                  className={cn(
                    CELL_CLS,
                    'text-right',
                    signCls(p.fundingPaid === null ? null : -p.fundingPaid),
                  )}
                >
                  {p.fundingPaid !== null ? fmtPnl(-p.fundingPaid) : '--'}
                </TableCell>
                {/* The actions are their own targets. A click here must not
                    also open the record behind them, and a popover that opens
                    inside a row must not close it either. */}
                <TableCell
                  className={cn(CELL_CLS, 'text-right')}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <span className="flex items-center justify-end gap-1">
                    {onAsk ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid={`button-row-ask-${p.id}`}
                        aria-label={`Ask MIDNAT about the ${p.symbol} position`}
                        onClick={() => onAsk(p)}
                        className="h-7 px-2 font-sans text-[11px] text-muted-foreground"
                      >
                        Ask
                      </Button>
                    ) : null}
                    <CloseButton position={p} />
                  </span>
                </TableCell>
              </TableRow>
            );
        })}
      </TableBody>
    </Table>
    <TradeDetailSheet
      address={address}
      positionId={recordId}
      live={recordFor}
      onClose={() => setRecordId(null)}
    />
    </>
  );
}
