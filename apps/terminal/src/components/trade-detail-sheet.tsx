/**
 * ONE TRADE, IN FULL.
 *
 * WHY THIS SURFACE EXISTS. History showed a row -- NVDA, CLOSED, $1.00,
 * -$0.03, 4h 21m -- and stopped there. That is a receipt stub: it does not say
 * which side the trader took, what leverage they used, what price they were
 * actually filled at, what entry and exit cost them, what funding they carried
 * or what the contract paid back. All of it is on chain. A trader who cannot
 * see it cannot review their own trading, which is the whole point of history.
 *
 * WHAT IT IS NOT. It is not a second book. Every figure is read from the
 * events the clearing house emitted (/wallet/trade-detail), and the live
 * figures for a position that is still open come from the same chain position
 * view the table behind this sheet renders. Two surfaces, one source.
 *
 * HONESTY. A leg the index cannot speak for is stated as unavailable with the
 * server's reason, never as a row of dashes that reads like a zero fill. The
 * settled/live split is explicit: what the chain settled is separated from
 * what a still-open position is currently worth, because only one of them is
 * final.
 */
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowUpRight, Loader2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  fmtHeld,
  fmtLeverage,
  fmtPct,
  fmtPnl,
  fmtPrice,
  fmtStamp,
  fmtUsd,
  shortAddr,
  signCls,
  timeAgo,
} from '@/lib/format';
import type { ChainPositionView } from '@/lib/chain/positions';
import { useTradeDetail, type TradeRecord } from '@/lib/trade-detail';
import { explorerTxUrl } from '@/lib/wallet/chain';
import { cn } from '@/lib/utils';

interface TradeDetailSheetProps {
  address: string | null;
  /** The position to show. Null closes the sheet and cancels its read. */
  positionId: number | null;
  onClose: () => void;
  /**
   * The live chain view of this position when it is still open. The settled
   * record cannot carry a current mark or unrealised PnL -- those are not
   * settled figures -- so they come from the table's own subscription.
   */
  live?: ChainPositionView | null;
}

/** One fact line. Label left, value right, both allowed to wrap at 320px. */
function Row({
  label,
  value,
  valueCls,
  testId,
}: {
  label: string;
  value: ReactNode;
  valueCls?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5"
    >
      <span className="font-sans text-[12px] text-muted-foreground">{label}</span>
      <span
        className={cn(
          'break-words text-right font-mono text-[13px] tabular-nums',
          valueCls,
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** A qualifying line that belongs to the row above it. */
function Note({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p
      data-testid={testId}
      className="intel-note text-[12px] leading-snug text-muted-foreground"
    >
      {children}
    </p>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <p className="intel-rule flex items-center gap-2.5 font-sans text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
        <span className="shrink-0">{label}</span>
      </p>
      <div className="intel-facts">{children}</div>
    </section>
  );
}

function TxRow({ label, hash }: { label: string; hash: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-baseline gap-x-3">
      <span className="font-sans text-[12px] text-muted-foreground">{label}</span>
      <a
        href={explorerTxUrl(hash)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center justify-end gap-1 break-all text-right font-mono text-[12px] text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
      >
        {shortAddr(hash)}
        <ArrowUpRight className="size-3 shrink-0" aria-hidden />
      </a>
    </div>
  );
}

function StateChip({ state }: { state: TradeRecord['state'] }) {
  return (
    <span
      className={cn(
        'rounded-full border px-2 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-[0.1em]',
        state === 'LIQUIDATED'
          ? // liq-tone-exempt: a settled outcome, not a live distance
            'border-short/40 text-short'
          : state === 'OPEN'
            ? 'border-border text-foreground'
            : 'border-border text-muted-foreground',
      )}
    >
      {state === 'LIQUIDATED' ? 'Liquidated' : state === 'OPEN' ? 'Open' : 'Closed'}
    </span>
  );
}

function SideChip({ side }: { side: 'LONG' | 'SHORT' }) {
  return (
    <span
      className={cn(
        'rounded-full border px-2 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-[0.1em]',
        side === 'LONG' ? 'border-long/40 text-long' : 'border-short/40 text-short',
      )}
    >
      {side}
    </span>
  );
}

function DetailBody({ trade, live }: { trade: TradeRecord; live?: ChainPositionView | null }) {
  const { open, settle } = trade;
  return (
    <div className="space-y-4" data-testid="trade-detail-body">
      <Section label="Position">
        <Row
          label="Side"
          value={
            trade.side ?? 'Unavailable'
          }
          valueCls={
            trade.side === 'LONG'
              ? 'text-long'
              : trade.side === 'SHORT'
                ? 'text-short'
                : 'text-muted-foreground'
          }
          testId="detail-side"
        />
        {open ? (
          <>
            <Row
              label="Leverage"
              value={open.leverage !== null ? fmtLeverage(open.leverage) : '--'}
              testId="detail-leverage"
            />
            <Row label="Notional" value={fmtUsd(open.notionalUsd)} testId="detail-notional" />
            <Row
              label="Collateral"
              value={fmtUsd(open.collateralUsd)}
              testId="detail-collateral"
            />
            <Row label="Units" value={open.units.toFixed(6)} testId="detail-units" />
          </>
        ) : (
          <Note testId="detail-open-reason">{trade.openReason}</Note>
        )}
      </Section>

      {open ? (
        <Section label="Entry">
          <Row label="Filled at" value={fmtPrice(open.execPrice)} testId="detail-entry-exec" />
          <Row
            label="Anchor mark"
            value={fmtPrice(open.markPrice)}
            testId="detail-entry-mark"
          />
          <Note>
            The fill sits away from the mark by the spread the book charged on entry.
            Both are the contract's own numbers for this transaction.
          </Note>
          <Row label="Opening fee" value={fmtUsd(open.feeUsd)} testId="detail-entry-fee" />
          <Row label="Opened" value={fmtStamp(open.atSec)} testId="detail-opened-at" />
          <Note>{timeAgo(open.atSec)} ago</Note>
          <TxRow label="Transaction" hash={open.txHash} />
        </Section>
      ) : null}

      {settle ? (
        <Section label={trade.state === 'LIQUIDATED' ? 'Liquidation' : 'Exit'}>
          <Row
            label={settle.execPrice !== null ? 'Filled at' : 'Executed at'}
            value={fmtPrice(settle.execPrice ?? settle.markPrice)}
            testId="detail-exit-exec"
          />
          {settle.execPrice !== null ? (
            <Row
              label="Anchor mark"
              value={fmtPrice(settle.markPrice)}
              testId="detail-exit-mark"
            />
          ) : (
            <Note>
              A liquidation is executed by the keeper at the anchored mark, so the
              contract records no separate fill price for it.
            </Note>
          )}
          <Row
            label="Realized PnL"
            value={fmtPnl(settle.realizedPnl)}
            valueCls={signCls(settle.realizedPnl)}
            testId="detail-realized"
          />
          <Row
            label="Funding"
            value={settle.fundingUsd === 0 ? fmtUsd(0) : fmtPnl(-settle.fundingUsd)}
            valueCls={signCls(-settle.fundingUsd)}
            testId="detail-funding"
          />
          <Note>
            {settle.fundingUsd > 0
              ? 'This position paid funding while it was open.'
              : settle.fundingUsd < 0
                ? 'This position was paid funding while it was open.'
                : 'No funding changed hands over this position.'}
          </Note>
          <Row
            label={trade.state === 'LIQUIDATED' ? 'Liquidation fee' : 'Closing fee'}
            value={fmtUsd(settle.feeUsd)}
            testId="detail-exit-fee"
          />
          {/* PAID IS NOT OWED. When the vault was short of cash, the contract
              credits what it can and records the rest as a senior claim. A
              record that printed the owed figure alone would tell a trader
              money had arrived that has not. */}
          {settle.deferredUsd > 0 ? (
            <>
              <Row
                label="Settlement value"
                value={fmtUsd(settle.payoutUsd)}
                testId="detail-payout"
              />
              <Row
                label="Paid out"
                value={fmtUsd(settle.creditedUsd)}
                testId="detail-credited"
              />
              <Row
                label="Deferred claim"
                value={fmtUsd(settle.deferredUsd)}
                testId="detail-deferred"
              />
              <Note>
                The vault could not fund the whole settlement at that moment. The
                remainder is recorded on chain as a senior claim you collect later
                -- it is deferred, not written down.
              </Note>
            </>
          ) : (
            <>
              <Row
                label="Paid out"
                value={fmtUsd(settle.creditedUsd)}
                testId="detail-payout"
              />
              <Note>What the contract returned to your balance on settlement.</Note>
            </>
          )}
          <Row
            label={trade.state === 'LIQUIDATED' ? 'Liquidated' : 'Closed'}
            value={fmtStamp(settle.atSec)}
            testId="detail-closed-at"
          />
          <Note>{timeAgo(settle.atSec)} ago</Note>
          {settle.liquidator ? (
            <Row
              label="Keeper"
              value={shortAddr(settle.liquidator)}
              testId="detail-keeper"
            />
          ) : null}
          <TxRow label="Transaction" hash={settle.txHash} />
        </Section>
      ) : trade.settleReason ? (
        <Section label="Exit">
          <Note testId="detail-settle-reason">{trade.settleReason}</Note>
        </Section>
      ) : null}

      {settle ? (
        <Section label="Result">
          <Row
            label="Held for"
            value={fmtHeld(trade.holdingSec)}
            testId="detail-held"
          />
          <Row
            label="Return on collateral"
            value={
              trade.returnOnCollateralPct !== null
                ? fmtPct(trade.returnOnCollateralPct, { signed: true })
                : '--'
            }
            valueCls={signCls(trade.returnOnCollateralPct)}
            testId="detail-return"
          />
          <Row
            label="Fees paid"
            value={trade.feesTotalUsd !== null ? fmtUsd(trade.feesTotalUsd) : '--'}
            testId="detail-fees"
          />
          <Note>Opening and closing fees the contract charged, funding excluded.</Note>
        </Section>
      ) : null}

      {trade.state === 'OPEN' && live ? (
        <Section label="Live">
          <Row
            label="Anchor mark"
            value={live.markPrice !== null ? fmtPrice(live.markPrice) : 'Unavailable'}
            testId="detail-live-mark"
          />
          <Row
            label="Unrealized PnL"
            value={live.unrealizedPnl !== null ? fmtPnl(live.unrealizedPnl) : '--'}
            valueCls={signCls(live.unrealizedPnl)}
            testId="detail-live-pnl"
          />
          <Row
            label="Funding so far"
            value={live.fundingPaid !== null ? fmtPnl(-live.fundingPaid) : '--'}
            valueCls={signCls(live.fundingPaid === null ? null : -live.fundingPaid)}
            testId="detail-live-funding"
          />
          <Note>
            Nothing here is settled. These are the contract's figures at the last
            anchored mark, and they move until the position closes.
          </Note>
        </Section>
      ) : null}

      {trade.state === 'OPEN' && open ? (
        <Section label="Held">
          <Row
            label="Open for"
            value={fmtHeld(Math.floor(Date.now() / 1000) - open.atSec)}
            testId="detail-open-for"
          />
        </Section>
      ) : null}
    </div>
  );
}

/**
 * The record on its own, with no chrome around it.
 *
 * Exported because the phone's position sheet is already a drawer: opening a
 * second drawer on top of it to show the same rows would stack two dismissal
 * gestures on one surface. It renders this inline instead, so both idioms show
 * one implementation of the record.
 */
export function TradeRecordPanel({
  address,
  positionId,
  live,
}: {
  address: string | null;
  positionId: number | null;
  live?: ChainPositionView | null;
}) {
  const detail = useTradeDetail(address, positionId);
  if (detail.state === 'LOADING') {
    return (
      <div data-testid="loading-trade-detail" className="grid h-24 place-items-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
      </div>
    );
  }
  if (detail.state === 'UNAVAILABLE') {
    return (
      <p
        data-testid="unavailable-trade-detail"
        className="rounded-lg border bg-card/40 px-4 py-4 text-center text-[13px] leading-snug text-muted-foreground"
      >
        {detail.reason}
      </p>
    );
  }
  return <DetailBody trade={detail.trade} live={live} />;
}

function DetailContent({
  address,
  positionId,
  live,
  onClose,
}: {
  address: string | null;
  positionId: number | null;
  live?: ChainPositionView | null;
  onClose: () => void;
}) {
  const detail = useTradeDetail(address, positionId);
  const trade = detail.state === 'REAL' ? detail.trade : null;

  return (
    <div className="flex max-h-[80vh] flex-col">
      <div className="flex items-start justify-between gap-3 px-5 pt-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-base font-semibold">
              {trade?.symbol ?? 'Trade'}
            </span>
            {trade?.side ? <SideChip side={trade.side} /> : null}
            {trade ? <StateChip state={trade.state} /> : null}
          </div>
          <p className="mt-1 font-sans text-[12px] text-muted-foreground">
            {positionId !== null ? `Position #${positionId} -- ` : ''}
            every figure below is read from the chain
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          data-testid="button-trade-detail-close"
          className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Close"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-4">
        {detail.state === 'LOADING' ? (
          <div
            data-testid="loading-trade-detail"
            className="grid h-40 place-items-center"
          >
            <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : detail.state === 'UNAVAILABLE' ? (
          <p
            data-testid="unavailable-trade-detail"
            className="rounded-lg border bg-card/40 px-4 py-6 text-center text-[13px] leading-snug text-muted-foreground"
          >
            {detail.reason}
          </p>
        ) : (
          <DetailBody trade={detail.trade} live={live} />
        )}
      </div>
    </div>
  );
}

export function TradeDetailSheet({
  address,
  positionId,
  onClose,
  live,
}: TradeDetailSheetProps) {
  const isMobile = useIsMobile();
  const open = positionId !== null;

  if (isMobile) {
    return (
      <Drawer
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <DrawerContent
          data-testid="sheet-trade-detail"
          className="glass-sheet max-h-[88vh]"
        >
          <DrawerTitle className="sr-only">Trade detail</DrawerTitle>
          <DetailContent
            address={address}
            positionId={positionId}
            live={live}
            onClose={onClose}
          />
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="glass-scrim fixed inset-0 z-50" />
        <DialogPrimitive.Content
          data-testid="dialog-trade-detail"
          className="connect-dialog glass-modal fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-[440px] overflow-hidden rounded-xl border shadow-2xl focus:outline-none"
        >
          <DialogPrimitive.Title className="sr-only">Trade detail</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            The full on-chain record of this position.
          </DialogPrimitive.Description>
          <DetailContent
            address={address}
            positionId={positionId}
            live={live}
            onClose={onClose}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
