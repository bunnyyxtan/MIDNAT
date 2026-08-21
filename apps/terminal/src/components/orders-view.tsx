import { useState } from 'react';
import { ChevronRight, Loader2, Play, X } from 'lucide-react';
import { Link } from 'wouter';
import { SideChip } from '@/components/side-chip';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { fmtUsd, fmtPrice, timeAgo, fmtStamp } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ChainLimitOrder } from '@midnat/protocol-client';
import { useSession } from '@/lib/session';
import { useProtocolWrite } from '@/lib/chain/write';
import { cancelOrderIntent, executeOrderIntent, ORDER_RESTING, ORDER_FILLED, ORDER_CANCELLED, ORDER_EXPIRED } from '@midnat/protocol-client';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { chainKeys } from '@/lib/chain/queries';
import { orderFillPresentation, type OrderFillTone } from '@/lib/order-fill-presentation';

const HEAD_CLS = 'h-8 font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground';
const CELL_CLS = 'py-1.5 font-mono text-[13px] tabular-nums';

const STATUS_TONE: Record<OrderFillTone, string> = {
  ready: 'text-long',
  waiting: 'text-warn',
  blocked: 'text-destructive',
  neutral: 'text-muted-foreground',
};

function OrderFillStatus({ order }: { order: ChainLimitOrder }) {
  const status = orderFillPresentation(order);

  return (
    <span
      data-testid={`status-order-fill-${order.id}`}
      className="block min-w-0 font-sans"
      title={status.detail}
    >
      <span className={cn('flex items-center gap-1.5 text-[11px] font-semibold', STATUS_TONE[status.tone])}>
        <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
        {status.label}
      </span>
      <span className="mt-0.5 block max-w-[190px] text-[10px] leading-[1.3] text-muted-foreground">
        {status.detail}
      </span>
    </span>
  );
}

function OrderActions({ order }: { order: ChainLimitOrder }) {
  const write = useProtocolWrite();
  const qc = useQueryClient();
  const fillable = order.fill?.fillable;

  async function handleCancel() {
    const res = await write.run([cancelOrderIntent({ id: order.id, symbol: order.symbol })], { actionLabel: `Cancel order #${order.id}` });
    if (res.ok) {
      toast.success(`Order cancelled`);
      qc.invalidateQueries({ queryKey: chainKeys.all });
    }
  }

  async function handleExecute() {
    const res = await write.run([executeOrderIntent({ id: order.id, symbol: order.symbol })], { actionLabel: `Execute order #${order.id}` });
    if (res.ok) {
      toast.success(`Order executed`);
      qc.invalidateQueries({ queryKey: chainKeys.all });
    }
  }

  return (
    <span className="flex items-center justify-end gap-1">
      {fillable && (
        <Button
          type="button"
          variant="default"
          size="sm"
          disabled={write.running}
          onClick={handleExecute}
          className="h-7 px-2 font-sans text-[11px]"
        >
          <Play className="mr-1 size-3" />
          Execute
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={write.running}
        onClick={handleCancel}
        className="h-7 px-2 font-sans text-[11px] text-muted-foreground"
      >
        <X className="mr-1 size-3" />
        Cancel
      </Button>
    </span>
  );
}

export function OpenOrdersView({
  orders,
  layout,
  fill,
  emptyText,
}: {
  orders: ChainLimitOrder[];
  layout: 'table' | 'cards';
  fill?: boolean;
  emptyText?: React.ReactNode;
}) {
  if (orders.length === 0) {
    return (
      <div
        data-testid="empty-orders-open"
        className={cn(
          "flex flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground",
          fill ? "h-full py-8" : "py-12 rounded-lg border bg-card"
        )}
      >
        {emptyText ?? <span>No resting orders.</span>}
      </div>
    );
  }

  if (layout === 'cards') {
    return (
      <div className="space-y-2.5" data-testid="list-orders-open">
        {orders.map((o) => (
          <div
            key={o.id.toString()}
            className="panel-card block w-full rounded-lg border px-4 py-3 text-left"
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex items-center gap-1.5 font-sans text-sm font-semibold">
                {o.symbol} <SideChip side={o.isLong ? 'LONG' : 'SHORT'} /> LIMIT
              </span>
              <span className="font-mono text-sm tabular-nums">
                {fmtPrice(Number(o.limitPriceE8) / 1e8)}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
              <span className="font-mono tabular-nums">
                {fmtUsd(Number(o.sizeE6) / 1e6)} notional &middot; {fmtUsd(Number(o.reservedE6) / 1e6)} margin + fee
              </span>
              <span className="font-mono tabular-nums">
                {timeAgo(o.createdAt)}
              </span>
            </div>
            <div className="mt-2 flex items-start justify-between gap-3">
              <OrderFillStatus order={o} />
              <OrderActions order={o} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={cn('overflow-x-auto', fill ? '' : 'panel-card rounded-lg border')}>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={HEAD_CLS}>Market</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Notional</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Limit price</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Margin + Fee</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Age</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Expiry</TableHead>
            <TableHead className={HEAD_CLS}>Status</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')} aria-label="Actions" />
          </TableRow>
        </TableHeader>
        <TableBody data-testid="table-orders-open">
          {orders.map((o) => (
            <TableRow key={o.id.toString()} className="group">
              <TableCell className={cn(CELL_CLS, 'font-sans')}>
                <span className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{o.symbol}</span>
                  <SideChip side={o.isLong ? 'LONG' : 'SHORT'} />
                </span>
              </TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtUsd(Number(o.sizeE6) / 1e6)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtPrice(Number(o.limitPriceE8) / 1e8)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtUsd(Number(o.reservedE6) / 1e6)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{timeAgo(o.createdAt)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{o.expiry === 0 ? 'Forever' : fmtStamp(o.expiry)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'min-w-[190px]')}>
                <OrderFillStatus order={o} />
              </TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>
                <OrderActions order={o} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function OrderHistoryView({
  orders,
  layout,
  fill,
}: {
  orders: ChainLimitOrder[];
  layout: 'table' | 'cards';
  fill?: boolean;
}) {
  if (orders.length === 0) {
    return (
      <div
        data-testid="empty-orders-history"
        className={cn(
          "flex flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground",
          fill ? "h-full py-8" : "py-12 rounded-lg border bg-card"
        )}
      >
        <span>No order history yet.</span>
      </div>
    );
  }

  const outcomeWord = (status: number) => {
    if (status === ORDER_FILLED) return 'Filled';
    if (status === ORDER_CANCELLED) return 'Cancelled';
    if (status === ORDER_EXPIRED) return 'Expired';
    return 'Unknown';
  };

  const outcomeColor = (status: number) => {
    if (status === ORDER_FILLED) return 'text-long';
    if (status === ORDER_CANCELLED) return 'text-muted-foreground';
    if (status === ORDER_EXPIRED) return 'text-warn';
    return 'text-muted-foreground';
  };

  if (layout === 'cards') {
    return (
      <div className="space-y-2.5" data-testid="list-orders-history">
        {orders.map((o) => (
          <div
            key={o.id.toString()}
            className="panel-card block w-full rounded-lg border px-4 py-3 text-left"
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex items-center gap-1.5 font-sans text-sm font-semibold">
                {o.symbol} <SideChip side={o.isLong ? 'LONG' : 'SHORT'} />
              </span>
              <span className={cn('font-sans text-[11px] font-semibold uppercase tracking-wide', outcomeColor(o.status))}>
                {outcomeWord(o.status)}
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
              <span className="font-mono tabular-nums">
                {fmtUsd(Number(o.sizeE6) / 1e6)} at {fmtPrice(Number(o.limitPriceE8) / 1e8)}
              </span>
              <span className="font-mono tabular-nums">
                {timeAgo(o.createdAt)}
              </span>
            </div>
            <div className="mt-1 text-right font-mono text-[10px] tabular-nums text-muted-foreground/70">
              {fmtStamp(o.createdAt)}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={cn('overflow-x-auto', fill ? '' : 'panel-card rounded-lg border')}>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={HEAD_CLS}>Market</TableHead>
            <TableHead className={HEAD_CLS}>Outcome</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Size</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>Limit price</TableHead>
            <TableHead className={cn(HEAD_CLS, 'text-right')}>When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody data-testid="table-orders-history">
          {orders.map((o) => (
            <TableRow key={o.id.toString()} className="group">
              <TableCell className={cn(CELL_CLS, 'font-sans')}>
                <span className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{o.symbol}</span>
                  <SideChip side={o.isLong ? 'LONG' : 'SHORT'} />
                </span>
              </TableCell>
              <TableCell className={cn(CELL_CLS, 'font-sans text-[11px] font-semibold uppercase tracking-wide', outcomeColor(o.status))}>
                {outcomeWord(o.status)}
              </TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtUsd(Number(o.sizeE6) / 1e6)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>{fmtPrice(Number(o.limitPriceE8) / 1e8)}</TableCell>
              <TableCell className={cn(CELL_CLS, 'text-right')}>
                <span className="flex flex-col items-end leading-tight">
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">{timeAgo(o.createdAt)}</span>
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">{fmtStamp(o.createdAt)}</span>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
