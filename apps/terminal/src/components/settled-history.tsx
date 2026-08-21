import { useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { fmtPnl, fmtStamp, fmtUsd, signCls, timeAgo } from '@/lib/format';
import type { SettledHistory, SettledTrade } from '@/lib/settled-history';
import { TradeDetailSheet } from '@/components/trade-detail-sheet';
import { explorerAddressUrl } from '@/lib/wallet/chain';
import { cn } from '@/lib/utils';
import { ORDER_RESTING } from '@midnat/protocol-client';
import { useChainOrders } from '@/lib/chain/queries';
import { OrderHistoryView } from '@/components/orders-view';

/**
 * THE SETTLED HISTORY SURFACE. One renderer for every screen that shows a
 * trader their closed and liquidated positions.
 *
 * Trade History and Portfolio History once disagreed about whether a wallet had
 * any history at all, because each screen wrote its own empty state. The fix is
 * not that both call the same endpoint -- it is that both render the same
 * component, so an empty state, an unavailable state and a row can only ever be
 * written once. A surface chooses a layout here. It does not choose a story.
 *
 * LAYOUTS. `table` is the dense record used wherever there is width (Portfolio,
 * and the desktop terminal's Trade History tab). `cards` is the same data in
 * the phone's stacked idiom, matching the position cards it sits beside. They
 * render identical values from identical state; only the geometry differs.
 */

interface SettledHistoryViewProps {
  history: SettledHistory;
  /** The connected wallet, for the explorer fallback link. */
  address: string | null;
  layout: 'table' | 'cards';
  /** Fills its parent instead of standing as a block. Desktop panel geometry. */
  fill?: boolean;
}

/** Kept from the pre-fix markup: existing tests and probes address these. */
const EMPTY_TESTID = 'empty-positions-history';

/**
 * WHEN A TRADE HAPPENED, both ways round.
 *
 * "4h 21m" answers how recent a settlement is and nothing else. A trader
 * reconciling a fill against the chart, the explorer or their own notes needs
 * the stamp itself. The relative age stays because it is what the eye reads
 * first when scanning a column; the absolute time sits under it because it is
 * what the block actually carries.
 */
function When({ atSec }: { atSec: number }) {
  return (
    <span className="flex flex-col items-end leading-tight">
      <span className="font-mono text-xs tabular-nums text-muted-foreground">
        {timeAgo(atSec)}
      </span>
      <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
        {fmtStamp(atSec)}
      </span>
    </span>
  );
}


function Outcome({ kind }: { kind: SettledTrade['kind'] }) {
  return (
    <span
      className={cn(
        'font-sans text-[11px] font-semibold uppercase tracking-wide',
        // liq-tone-exempt: a settled outcome, not a live distance
        kind === 'LIQUIDATED' ? 'text-short' : 'text-muted-foreground',
      )}
    >
      {kind === 'LIQUIDATED' ? 'Liquidated' : 'Closed'}
    </span>
  );
}

function Shell({
  children,
  fill,
  testId,
}: {
  children: React.ReactNode;
  fill?: boolean;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'flex flex-col items-center gap-3 px-4 text-center text-sm text-muted-foreground',
        fill
          ? 'h-full justify-center py-8'
          : 'rounded-lg border bg-card py-12',
      )}
    >
      {children}
    </div>
  );
}

export function SettledHistoryView({
  history,
  address,
  layout,
  fill,
}: SettledHistoryViewProps) {
  const [mode, setMode] = useState<'trades' | 'orders'>('trades');
  const ordersMeta = useChainOrders(address);
  // Retired only. A resting order is not history: it is money still committed,
  // and it lives on the Orders surface where it can be cancelled.
  const retiredOrders = (ordersMeta.data ?? []).filter(
    (o) => o.status !== ORDER_RESTING,
  );

  const toggle = (
    <div className={cn("flex gap-4 border-b border-border/40 px-4", fill ? "" : "bg-card rounded-t-lg")}>
      <button
        type="button"
        onClick={() => setMode('trades')}
        className={cn(
          "h-10 text-[13px] font-medium transition-colors border-b-2",
          mode === 'trades' ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground/80"
        )}
      >
        Trades
      </button>
      <button
        type="button"
        onClick={() => setMode('orders')}
        className={cn(
          "h-10 text-[13px] font-medium transition-colors border-b-2",
          mode === 'orders' ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground/80"
        )}
      >
        Orders
      </button>
    </div>
  );

  if (history.state === 'DISCONNECTED') {
    return (
      <div className={cn(fill ? "h-full flex flex-col" : "rounded-lg border bg-card")}>
        {toggle}
        <Shell fill={fill} testId={EMPTY_TESTID}>
          <span>Connect a wallet to trade and track history.</span>
        </Shell>
      </div>
    );
  }

  if (mode === 'orders') {
    return (
      <div className={cn(fill ? "h-full flex flex-col" : "rounded-lg border bg-card")}>
        {toggle}
        <div className={cn(fill ? "min-h-0 flex-1 overflow-auto" : "p-0")}>
          <OrderHistoryView orders={retiredOrders} layout={layout} fill={fill} />
        </div>
      </div>
    );
  }

  if (history.state === 'LOADING') {
    return (
      <div className={cn(fill ? "h-full flex flex-col" : "rounded-lg border bg-card")}>
        {toggle}
        <div
          data-testid="loading-positions-history"
          className={cn('grid place-items-center', fill ? 'flex-1 min-h-0' : 'h-40')}
        >
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        </div>
      </div>
    );
  }

  if (history.state === 'UNAVAILABLE') {
    return (
      <div className={cn(fill ? "h-full flex flex-col" : "rounded-lg border bg-card")}>
        {toggle}
        <Shell fill={fill} testId={EMPTY_TESTID}>
          {/* The server's own wording is carried as the title so the short line
              on screen can never drift from the reason the API gave. */}
          <span title={history.detail ?? undefined}>{history.reason}</span>
          {address ? <ExplorerLink address={address} /> : null}
        </Shell>
      </div>
    );
  }

  if (history.trades.length === 0) {
    return (
      <div className={cn(fill ? "h-full flex flex-col" : "rounded-lg border bg-card")}>
        {toggle}
        <Shell fill={fill} testId={EMPTY_TESTID}>
          <span>
            No settled positions yet. Closed and liquidated positions appear here
            with the realized PnL the contract settled.
          </span>
          {address ? <ExplorerLink address={address} /> : null}
        </Shell>
      </div>
    );
  }

  return (
    <div className={cn(fill ? "h-full flex flex-col" : "rounded-lg border bg-card")}>
      {toggle}
      <div className={cn(fill ? "min-h-0 flex-1 overflow-auto" : "p-0")}>
        <SettledRows trades={history.trades} layout={layout} fill={fill} address={address} />
      </div>
    </div>
  );
}

/**
 * The rows plus the door they open. The sheet lives here, not in the three
 * pages that render this view, so a trade opens the same record with the same
 * numbers whether it was clicked on Portfolio, Positions or the terminal's
 * Trade History tab.
 */
function SettledRows({
  trades,
  layout,
  fill,
  address,
}: {
  trades: readonly SettledTrade[];
  layout: 'table' | 'cards';
  fill?: boolean;
  address: string | null;
}) {
  const [openId, setOpenId] = useState<number | null>(null);
  return (
    <>
      {layout === 'cards' ? (
        <SettledCards trades={trades} onOpen={setOpenId} />
      ) : (
        <SettledTable trades={trades} fill={fill} onOpen={setOpenId} />
      )}
      <TradeDetailSheet
        address={address}
        positionId={openId}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}

function ExplorerLink({ address }: { address: string }) {
  return (
    <a
      href={explorerAddressUrl(address)}
      target="_blank"
      rel="noreferrer"
      data-testid="link-history-explorer"
      className="hover-elevate inline-flex h-9 items-center rounded-md border px-4 text-xs font-semibold"
    >
      View on the explorer
    </a>
  );
}

function SettledTable({
  trades,
  fill,
  onOpen,
}: {
  trades: readonly SettledTrade[];
  fill?: boolean;
  onOpen: (positionId: number) => void;
}) {
  return (
    <div
      className={cn(
        'overflow-x-auto',
        fill ? '' : 'panel-card rounded-lg border',
      )}
    >
      <table className="w-full min-w-[560px] text-sm">
        <thead>
          <tr className="border-b border-border/60 text-left font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            <th className="px-4 py-2.5">Market</th>
            <th className="px-4 py-2.5">Outcome</th>
            <th className="px-4 py-2.5 text-right">Notional</th>
            <th className="px-4 py-2.5 text-right">Realized PnL</th>
            <th className="px-4 py-2.5 text-right">When</th>
            <th className="w-8 px-2 py-2.5" aria-label="Open trade detail" />
          </tr>
        </thead>
        <tbody data-testid="table-settled-history">
          {trades.map((t) => (
            // The row is a mouse convenience, not a control: the keyboard
            // path is the real button in the last cell. A <tr role="button">
            // would trade the table's own semantics for a click target.
            <tr
              key={t.txHash + t.positionId}
              data-testid={`row-settled-${t.positionId}`}
              onClick={() => onOpen(t.positionId)}
              className="group cursor-pointer border-b border-border/40 transition-colors last:border-0 hover:bg-accent/40"
            >
              <td className="px-4 py-2.5 font-mono font-semibold tabular-nums">
                {t.symbol}
              </td>
              <td className="px-4 py-2.5">
                <Outcome kind={t.kind} />
              </td>
              <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                {fmtUsd(t.notionalUsd)}
              </td>
              <td
                className={cn(
                  'px-4 py-2.5 text-right font-mono tabular-nums',
                  signCls(t.realizedPnl),
                )}
              >
                {t.realizedPnl !== null ? fmtPnl(t.realizedPnl) : '--'}
              </td>
              <td className="px-4 py-2.5 text-right">
                <When atSec={t.atSec} />
              </td>
              <td className="px-2 py-2.5 text-right">
                <button
                  type="button"
                  data-testid={`button-record-settled-${t.positionId}`}
                  aria-label={`Open the full record of ${t.symbol} position ${t.positionId}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(t.positionId);
                  }}
                  className="grid size-7 place-items-center rounded-md text-muted-foreground/50 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-hover:text-foreground"
                >
                  <ChevronRight className="size-4" aria-hidden />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SettledCards({
  trades,
  onOpen,
}: {
  trades: readonly SettledTrade[];
  onOpen: (positionId: number) => void;
}) {
  return (
    <div className="space-y-2.5" data-testid="table-settled-history">
      {trades.map((t) => (
        <button
          key={t.txHash + t.positionId}
          type="button"
          data-testid={`row-settled-${t.positionId}`}
          onClick={() => onOpen(t.positionId)}
          aria-label={`Open the full record of ${t.symbol} position ${t.positionId}`}
          className="panel-card block w-full rounded-lg border px-4 py-3 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="flex items-center gap-1.5 font-mono text-sm font-semibold tabular-nums">
              {t.symbol}
              <ChevronRight className="size-3.5 text-muted-foreground/50" aria-hidden />
            </span>
            <span
              className={cn(
                'font-mono text-sm tabular-nums',
                signCls(t.realizedPnl),
              )}
            >
              {t.realizedPnl !== null ? fmtPnl(t.realizedPnl) : '--'}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
            <Outcome kind={t.kind} />
            <span className="font-mono tabular-nums">
              {fmtUsd(t.notionalUsd)} &middot; {timeAgo(t.atSec)}
            </span>
          </div>
          <div className="mt-1 text-right font-mono text-[10px] tabular-nums text-muted-foreground/70">
            {fmtStamp(t.atSec)}
          </div>
        </button>
      ))}
    </div>
  );
}
