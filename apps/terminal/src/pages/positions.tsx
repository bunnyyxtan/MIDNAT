import { useEffect, useState } from 'react';
import { Layers, Loader2 } from 'lucide-react';
import { Link, Redirect, useSearch } from 'wouter';
import { FreshnessDot, StaleDim, staleAfterPoll } from '@/components/freshness-dot';
import { IntelligenceInspector } from '@/components/intelligence-inspector';
import { PositionCard, liqDistancePct } from '@/components/position-card';
import { OpenOrdersView } from '@/components/orders-view';
import { PositionSheet } from '@/components/position-sheet';
import { SettledHistoryView } from '@/components/settled-history';
import { Button } from '@/components/ui/button';
import { ORDER_RESTING } from '@midnat/protocol-client';
import { CHAIN_POLL_MS, useChainPositions, useChainOrders } from '@/lib/chain/queries';
import { useChainPositionViews } from '@/lib/chain/positions';
import { registerIntelligenceDoor } from '@/lib/intelligence-door';
import { useSession } from '@/lib/session';
import { settledCount, useSettledHistory } from '@/lib/settled-history';
import { useWindowClass } from '@/lib/use-window-class';
import { cn } from '@/lib/utils';

/**
 * Three things a trader can be holding, and they are not the same thing.
 * A position is exposure. A resting limit order is collateral reserved by the
 * clearing house against exposure that does not exist yet. History is what is
 * finished. Orders get their own segment because money sitting in a
 * reservation is money the trader cannot spend and would otherwise never see.
 */
type Segment = 'positions' | 'orders' | 'history';

function isSegment(v: string | null): v is Segment {
  return v === 'positions' || v === 'orders' || v === 'history';
}

function EmptyState({
  testId,
  children,
  cta,
}: {
  testId: string;
  children: React.ReactNode;
  cta?: boolean;
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col items-center gap-3 rounded-lg border bg-card px-4 py-12 text-center text-sm text-muted-foreground"
    >
      <span>{children}</span>
      {cta ? (
        <Link
          href="/markets"
          data-testid="link-empty-markets"
          className="hover-elevate inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-semibold text-primary-foreground"
        >
          Explore markets
        </Link>
      ) : null}
    </div>
  );
}

/**
 * The record, compact (DESIGN-MOBILE.md §6): open positions sorted riskiest
 * first and closed history. Tap a position card to manage
 * it in the sheet. On expanded windows the desktop terminal owns this.
 */
/** One subject here: the position the trader tapped. No tab strip. */
const POSITION_TABS = ['POSITION'] as const;

export default function Positions() {
  const wc = useWindowClass();
  const { address, requestConnect } = useSession();
  const searchStr = useSearch();

  const [seg, setSeg] = useState<Segment>(() => {
    const s = new URLSearchParams(searchStr).get('seg');
    return isSegment(s) ? s : 'positions';
  });
  // Deep links (e.g. /positions?seg=orders from Market Detail) update the
  // segment even when the page is already mounted.
  useEffect(() => {
    const s = new URLSearchParams(searchStr).get('seg');
    if (isSegment(s)) setSeg(s);
  }, [searchStr]);

  const [sheetId, setSheetId] = useState<number | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectId, setInspectId] = useState<number | null>(null);
  const [composerFocusNonce, setComposerFocusNonce] = useState<number>();

  // Positions are read from the chain, never the engine. The freshness dot
  // reads the same underlying query's metadata (React Query dedupes the key).
  const positionsView = useChainPositionViews(address);
  const positionsMeta = useChainPositions(address);
  const ordersMeta = useChainOrders(address);
  // Resting only: a filled or cancelled order belongs to history, and its
  // reservation has already gone back to the trader's free balance.
  const orders = (ordersMeta.data ?? []).filter(
    (o) => o.status === ORDER_RESTING,
  );
  // The settled record, from the canonical model the desktop terminal and the
  // Portfolio page also read. One answer, three screens.
  const settledHistory = useSettledHistory(address);
  const settledTradeCount = settledCount(settledHistory);
  // The orb's door on this page (§49). With nothing tapped yet it opens on
  // the first open position; with none at all the mode explains itself.
  //
  // Gated on a connected wallet because the disconnected branch below mounts
  // no Inspector: registering there would render an orb whose click does
  // nothing, which is worse than no orb.
  const firstOpenId = positionsView.positions.find((p) => p.status === 'OPEN')?.id ?? null;
  const hasInspector = address !== null;
  useEffect(() => {
    if (!hasInspector) return;
    return registerIntelligenceDoor({
      open: () => {
        setInspectId((cur) => cur ?? firstOpenId);
        setComposerFocusNonce(Date.now());
        setInspectorOpen(true);
      },
    });
  }, [hasInspector, firstOpenId]);

  const all = positionsView.positions;
  const open = [...positionsView.open].sort((a, b) => {
    const da = liqDistancePct(a);
    const db = liqDistancePct(b);
    return (da ?? Number.POSITIVE_INFINITY) - (db ?? Number.POSITIVE_INFINITY);
  });
  const sheetPositions = open.filter((p) => p.id === sheetId);
  // Live subject, re-read every poll -- the Inspector must never narrate a
  // mark price frozen at the moment of the tap.
  const inspectPosition = all.find((p) => p.id === inspectId);
  // If the position vanishes mid-session (filled close elsewhere,
  // liquidation), drop the sheet instead of showing an empty shell.
  useEffect(() => {
    if (sheetId !== null && sheetPositions.length === 0) setSheetId(null);
  }, [sheetId, sheetPositions.length]);

  if (wc === 'expanded') return <Redirect to="/trade" replace />;

  if (!address) {
    return (
      <div className="grid flex-1 place-items-center px-4 py-16" data-testid="view-positions">
        <div className="flex max-w-sm flex-col items-center text-center">
          <span className="panel-card grid size-12 place-items-center rounded-xl border text-muted-foreground">
            <Layers className="size-5" aria-hidden />
          </span>
          <h1 className="mt-4 font-sans text-lg font-bold">Positions</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            Connect a wallet to see your open positions and your
            trade history.
          </p>
          <Button
            data-testid="button-positions-connect"
            className="mt-5 h-11 px-5 text-sm font-semibold"
            onClick={() => requestConnect({ kind: 'VIEW_ACCOUNT', area: 'positions' })}
          >
            Connect wallet
          </Button>
        </div>
      </div>
    );
  }

  const segments: { key: Segment; label: string }[] = [
    { key: 'positions', label: open.length > 0 ? `Positions (${open.length})` : 'Positions' },
    { key: 'orders', label: orders.length > 0 ? `Orders (${orders.length})` : 'Orders' },
    {
      key: 'history',
      // A null count is unknown, not zero, so it stays off the label rather
      // than telling the trader they have settled nothing.
      label:
        settledTradeCount !== null && settledTradeCount > 0
          ? `History (${settledTradeCount})`
          : 'History',
    },
  ];

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col" data-testid="view-positions">
      <div className="flex items-center justify-between px-4 pb-3 pt-5">
        <h1 className="font-sans text-[22px] font-bold leading-none tracking-tight">
          Positions
        </h1>
        <FreshnessDot
          dataUpdatedAt={positionsMeta.dataUpdatedAt}
          isError={positionsMeta.isError}
          staleAfterMs={staleAfterPoll(CHAIN_POLL_MS.positions)}
          testId="status-positions-freshness"
        />
      </div>

      <div className="mx-4 grid grid-cols-2 gap-1 rounded-lg border bg-surface p-1">
        {segments.map((s) => (
          <button
            key={s.key}
            type="button"
            data-testid={`tab-seg-${s.key}`}
            aria-pressed={seg === s.key}
            onClick={() => setSeg(s.key)}
            className={cn(
              'h-10 rounded-md font-sans text-[13px] font-medium transition-colors',
              seg === s.key
                ? 'bg-secondary text-foreground'
                : 'text-muted-foreground',
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      <StaleDim
        dataUpdatedAt={positionsMeta.dataUpdatedAt}
        isError={positionsMeta.isError}
        staleAfterMs={staleAfterPoll(CHAIN_POLL_MS.positions)}
        dim
        dimClassName="opacity-80"
        className="flex-1 space-y-2.5 px-4 py-3 transition-opacity duration-200"
      >
        {positionsView.error && seg === 'positions' ? (
          // Law 1: a failed chain read never falls back to engine positions.
          <EmptyState testId="error-positions-chain">
            Your positions could not be read from the chain right now. Nothing is shown rather
            than figures that might be wrong. Retrying automatically.
          </EmptyState>
        ) : positionsView.isLoading && seg === 'positions' ? (
          // The positions read gates the positions segment only. History has
          // its own read and its own loading state; making it wait here was a
          // second surface deferring to state that does not describe it.
          <div className="grid h-40 place-items-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : seg === 'positions' ? (
          open.length === 0 ? (
            <EmptyState testId="empty-positions-open" cta>
              No open positions.
            </EmptyState>
          ) : (
            open.map((p) => (
              <PositionCard
                key={p.id}
                position={p}
                onClick={() => setSheetId(p.id)}
              />
            ))
          )
        ) : seg === 'orders' ? (
          // Resting orders, the same surface the terminal's Orders tab renders
          // in its own geometry. This segment previously fell through to the
          // settled record, which put a trader's reserved collateral and the
          // only cancel button behind a tab that showed closed trades instead.
          <OpenOrdersView
            orders={orders}
            layout="cards"
            emptyText={
              !address
                ? 'Connect a wallet to trade and track orders.'
                : ordersMeta.isError
                  ? 'Your orders could not be read from the chain right now. Retrying automatically.'
                  : 'No resting orders.'
            }
          />
        ) : (
          // The settled record, rendered by the shared surface in the phone
          // idiom. Identical state to the terminal's Trade History tab and to
          // Portfolio History -- only the geometry differs here.
          <SettledHistoryView
            history={settledHistory}
            address={address}
            layout="cards"
          />
        )}
      </StaleDim>

      <PositionSheet
        open={sheetId !== null && sheetPositions.length > 0}
        onOpenChange={(o) => {
          if (!o) setSheetId(null);
        }}
        positions={sheetPositions}
        title={sheetPositions[0]?.symbol ?? 'Position'}
        onAskPosition={(pos) => {
          setInspectId(pos.id);
          setComposerFocusNonce(Date.now());
          setInspectorOpen(true);
        }}
      />

      <IntelligenceInspector
        open={inspectorOpen}
        onOpenChange={setInspectorOpen}
        tab="POSITION"
        onTabChange={() => undefined}
        tabs={POSITION_TABS}
        symbol={inspectPosition?.symbol}
        position={inspectPosition}
        positionId={inspectId ?? undefined}
        composerFocusNonce={composerFocusNonce}
      />
    </div>
  );
}
