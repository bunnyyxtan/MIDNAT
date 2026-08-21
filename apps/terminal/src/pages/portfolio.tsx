import { useCallback, useEffect, useState } from 'react';
import { Briefcase } from 'lucide-react';
import { Link } from 'wouter';
import { FreshnessDot, staleAfterPoll } from '@/components/freshness-dot';
import { InfoDot, type InfoCopy } from '@/components/info-dot';
import {
  IntelligenceInspector,
  type InspectorTab,
} from '@/components/intelligence-inspector';
import type { PortfolioDataState } from '@/components/intelligence/portfolio-mode';
import { DeferredClaimPanel } from '@/components/deferred-claim-panel';
import { PositionCard } from '@/components/position-card';
import { PositionsTable } from '@/components/positions-table';
import { RiskCenter } from '@/components/risk-center';
import { SettledHistoryView } from '@/components/settled-history';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CHAIN_POLL_MS, useChainPositions, useAccountChain } from '@/lib/chain/queries';
import { TradingAccountDialog } from '@/components/trading-account-dialog';
import { e6ToUsd } from '@midnat/protocol-math';
import { PROTOCOL } from '@midnat/protocol-client';
import { useChainPositionViews } from '@/lib/chain/positions';
import { fmtPnl, fmtUsd, shortAddr, signCls } from '@/lib/format';
import { registerIntelligenceDoor } from '@/lib/intelligence-door';
import { useSession } from '@/lib/session';
import {
  settledCount,
  settledRealizedPnl,
  useSettledHistory,
} from '@/lib/settled-history';
import { cn } from '@/lib/utils';

/**
 * The four account figures people misread most: two of them are marked against
 * the chain's anchor rather than the live tape, one counts only what has been
 * closed, and one is margin posted rather than money spent.
 */
const INFO = {
  unrealized: {
    title: 'Unrealized PnL',
    body: 'What your open positions would be worth if they closed at the anchored mark, before fees to close. It is not money in your wallet yet, and it moves with every new anchor.',
    formula: 'sum over open positions of (anchor mark less entry) x size x side',
    source: 'MidnatClearingHouse position reads',
  },
  collateral: {
    title: 'Margin deployed',
    body: 'Margin posted against your open positions and locked while they stay open. It is not a loss, and it is not spendable until a position closes.',
    source: 'MidnatClearingHouse.positionsOf(you)',
  },
  openCount: {
    title: 'Open positions',
    body: 'Positions currently on the chain for this wallet. Anything closed drops out of this count and settles into realized PnL.',
    source: 'MidnatClearingHouse.positionsOf(you)',
  },
  available: {
    title: 'Available to trade',
    body: 'Funds you have deposited into the clearing house and not committed to anything. It is what a new position or a new limit order is funded from.',
    source: 'MidnatClearingHouse.availableE6(you)',
  },
  reserved: {
    title: 'Reserved margin',
    body: 'Margin the clearing house is holding behind your resting limit orders, including the open fee quoted when each was placed. It cannot be withdrawn, spent on a position or committed to another order until the order fills, is cancelled or is cleared on chain after expiry.',
    source: 'MidnatClearingHouse.reservedE6(you)',
  },
  wallet: {
    title: `Wallet ${PROTOCOL.collateral.symbol}`,
    body: 'Funds outside the protocol account, sitting in your connected wallet. They must be deposited into the Trading Account to fund new positions, or into the Vault to provide liquidity.',
    source: `${PROTOCOL.collateral.symbol}.balanceOf(you)`,
  },
  lpPosition: {
    title: 'LP position value',
    body: 'What your vault shares convert to right now. This is a separate economic bucket from your Trading Account, exposing you to aggregate trader PnL.',
    source: 'MidnatVault.convertToAssets(your shares)',
  },
  lpWithdrawable: {
    title: 'Currently withdrawable',
    body: 'The portion of your LP position that the vault will release right now. The rest is backing open positions.',
    source: 'MidnatVault.maxWithdraw(you)',
  },
  realized: {
    title: 'Realized PnL',
    body: 'The result of positions you have already closed, net of the fees charged on close. It only changes when a position closes, so it stays flat while the market moves.',
    source: 'settled on chain at close',
  },
} satisfies Record<string, InfoCopy>;

function StatLabel({ children, info }: { children: string; info?: React.ReactNode }) {
  if (info) {
    return (
      <div className="flex items-center gap-0.5">
        <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          {children}
        </p>
        {info}
      </div>
    );
  }
  return (
    <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
      {children}
    </p>
  );
}

/**
 * A section's count. Null means the number is genuinely unknown -- an
 * unreplayed history is not an empty one -- and prints as "--" rather than a 0
 * that would tell a trader they have never traded.
 */
function SectionHeading({
  title,
  count,
}: {
  title: string;
  count: number | null;
}) {
  return (
    <div className="mb-3 flex items-baseline gap-3">
      <h2 className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-foreground/80">
        {title}
      </h2>
      <span className="font-mono text-xs tabular-nums text-muted-foreground">
        {count ?? '--'}
      </span>
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  );
}

/** Portfolio's default subject is the book itself, so no tab strip shows. */
const PORTFOLIO_TABS = ['PORTFOLIO'] as const;
/** Drilling into one position adds it as a second, dismissable subject. */
const PORTFOLIO_TABS_POSITION = ['PORTFOLIO', 'POSITION'] as const;

export default function Portfolio() {
  const { address, requestConnect } = useSession();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('PORTFOLIO');
  const [inspectId, setInspectId] = useState<number | null>(null);
  const [composerFocusNonce, setComposerFocusNonce] = useState<number>();

  // Portfolio owns the orb's door (§49). The book is the default subject;
  // a row's Ask swaps in that position and leaving POSITION drops it again.
  const openInspector = useCallback((focusComposer?: boolean) => {
    setInspectorTab('PORTFOLIO');
    setInspectId(null);
    setInspectorOpen(true);
    if (focusComposer) setComposerFocusNonce(Date.now());
  }, []);
  const changeInspectorTab = useCallback((tab: InspectorTab) => {
    setInspectorTab(tab);
    if (tab !== 'POSITION') setInspectId(null);
  }, []);
  useEffect(
    () => registerIntelligenceDoor({ open: () => openInspector(true) }),
    [openInspector],
  );

  // Positions come from the chain, never the engine. The freshness dot reads
  // the same underlying query's metadata (React Query dedupes the key).
  const positionsView = useChainPositionViews(address);
  const positionsMeta = useChainPositions(address);
  const accountQ = useAccountChain(address);

  // Settled history and realised PnL, from the one canonical model every
  // surface reads. Portfolio does not own this answer: the terminal's Trade
  // History tab and the phone's History segment read the same state, so the
  // three can no longer disagree about whether this wallet has a history.
  const settled = useSettledHistory(address);

  // Honest tri-state (architect review): never render financial zeros unless
  // the chain actually answered. Cached-but-stale data keeps rendering; the
  // freshness dot already carries staleness.
  const hasData = positionsMeta.data !== undefined;
  const all = positionsView.positions;
  const open = positionsView.open;
  // Live subject: re-read every poll so the Inspector never narrates a mark
  // price frozen at the moment of the click.
  const inspectPosition = all.find((p) => p.id === inspectId);
  const portfolioState: PortfolioDataState = hasData
    ? 'READY'
    : positionsView.error
      ? 'UNAVAILABLE'
      : 'LOADING';

  // One Inspector instance for the page, rendered in every branch so the
  // orb keeps working while disconnected or while the engine is silent.
  const inspector = (
    <IntelligenceInspector
      open={inspectorOpen}
      onOpenChange={setInspectorOpen}
      tab={inspectorTab}
      onTabChange={changeInspectorTab}
      tabs={
        inspectPosition || inspectorTab === 'POSITION'
          ? PORTFOLIO_TABS_POSITION
          : PORTFOLIO_TABS
      }
      symbol={inspectPosition?.symbol}
      position={inspectPosition}
        positionId={inspectId ?? undefined}
      positions={open}
      positionsState={portfolioState}
      composerFocusNonce={composerFocusNonce}
    />
  );

  if (!address) {
    return (
      <>
      <div className="grid flex-1 place-items-center px-4 py-16">
        <div className="flex max-w-sm flex-col items-center text-center">
          <span className="panel-card grid size-12 place-items-center rounded-xl border text-muted-foreground">
            <Briefcase className="size-5" aria-hidden />
          </span>
          <h1 className="mt-4 font-sans text-lg font-bold">Portfolio</h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            Connect a wallet to see margin, live PnL, and your full
            position history.
          </p>
          <Button
            data-testid="button-portfolio-connect"
            className="mt-5 h-10 px-5 text-sm font-semibold"
            onClick={() => requestConnect({ kind: 'VIEW_ACCOUNT', area: 'portfolio' })}
          >
            Connect wallet
          </Button>
        </div>
      </div>
      {inspector}
      </>
    );
  }

  const collateralDeployed = open.reduce((sum, p) => sum + p.collateralUsd, 0);
  // A book-wide unrealized PnL is only honest when every open leg is priced;
  // one unpriceable market makes the total unavailable rather than undercounted.
  const unrealized = open.some((p) => p.unrealizedPnl === null)
    ? null
    : open.reduce((sum, p) => sum + (p.unrealizedPnl ?? 0), 0);
  // Realised PnL is a settled figure: the server replays it verbatim from the
  // clearing house's close and liquidation events (the pnl the contract itself
  // settled), never a derived estimate. It is null until the replay covers the
  // whole chain, so "--" reads as "not yet known", never as break-even.
  const realized: number | null = settledRealizedPnl(settled);

  return (
    <div className="panel-in mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:py-10 lg:px-6 lg:py-14">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 md:mb-10">
        <div className="space-y-2.5">
          <h1 className="font-sans text-[22px] font-bold leading-none tracking-tight md:text-[26px] lg:text-[30px]">
            Portfolio
          </h1>
          <p
            data-testid="text-portfolio-address"
            className="inline-flex h-6 items-center rounded-md border border-border/70 bg-muted/60 px-2 font-mono text-[11px] tabular-nums text-muted-foreground"
          >
            {shortAddr(address)}
          </p>
        </div>
        <FreshnessDot
          dataUpdatedAt={positionsMeta.dataUpdatedAt}
          isError={positionsMeta.isError}
          staleAfterMs={staleAfterPoll(CHAIN_POLL_MS.positions)}
          testId="status-portfolio-freshness"
        />
      </div>

      {!hasData ? (
        positionsView.error ? (
          <Card
            className="panel-card p-5"
            data-testid="panel-portfolio-unavailable"
          >
            <p className="font-sans text-sm font-semibold">
              Portfolio data unavailable
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              The chain is not answering right now. Retrying automatically --
              nothing is shown until real numbers arrive.
            </p>
          </Card>
        ) : (
          <Card
            className="panel-card overflow-hidden p-0"
            data-testid="panel-portfolio-loading"
            aria-busy="true"
          >
            <div className="grid grid-cols-2 divide-x divide-border/60 border-b border-border/60">
              {['Unrealized PnL', 'Margin deployed'].map((label) => (
                <div key={label} className="px-4 py-3">
                  <StatLabel>{label}</StatLabel>
                  <div className="mt-2 h-5 w-24 animate-pulse rounded bg-muted" />
                </div>
              ))}
            </div>
            <div className="grid grid-cols-2 divide-x divide-border/60">
              {['Open positions', 'Realized PnL'].map((label) => (
                <div key={label} className="px-4 py-2.5">
                  <StatLabel>{label}</StatLabel>
                  <div className="mt-1.5 h-4 w-14 animate-pulse rounded bg-muted" />
                </div>
              ))}
            </div>
          </Card>
        )
      ) : (
        <>
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3 mb-6 md:mb-8">
        {/* Trading Account Group */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-foreground/80">
              Trading Account
            </h2>
            <TradingAccountDialog>
              <Button
                data-testid="button-manage-trading-account"
                variant="outline"
                className="h-6 px-2 text-[10px] font-semibold uppercase tracking-wider"
              >
                Deposit / Withdraw
              </Button>
            </TradingAccountDialog>
          </div>
          <Card className="panel-card overflow-hidden p-0 h-full flex flex-col min-h-[160px]">
            <div className="divide-y divide-border/60 flex-1 flex flex-col">
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.available} testId="info-available" />}>
                  Available to trade
                </StatLabel>
                <p className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]">
                  {accountQ.data ? fmtUsd(e6ToUsd(accountQ.data.funds.availableE6)) : '--'}
                </p>
              </div>
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.reserved} testId="info-reserved" />}>
                  Reserved margin
                </StatLabel>
                <p className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]">
                  {accountQ.data ? fmtUsd(e6ToUsd(accountQ.data.reservedE6)) : '--'}
                </p>
              </div>
              <div className="bg-muted/20 px-4 py-3 flex-1 flex flex-col justify-end">
                <StatLabel info={<InfoDot {...INFO.wallet} testId="info-wallet" />}>
                  {`Wallet ${PROTOCOL.collateral.symbol}`}
                </StatLabel>
                <p className="mt-1.5 font-mono text-[16px] font-medium leading-none tabular-nums text-muted-foreground">
                  {accountQ.data ? fmtUsd(e6ToUsd(accountQ.data.funds.walletE6)) : '--'}
                </p>
              </div>
            </div>
          </Card>
        </section>

        {/* Vault LP Position Group */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-foreground/80">
              Vault LP Position
            </h2>
            <Link
              href="/vault"
              data-testid="button-manage-vault"
              className="hover-elevate inline-flex h-6 items-center rounded-md border border-input bg-background px-2 text-[10px] font-semibold uppercase tracking-wider text-foreground"
            >
              Manage vault
            </Link>
          </div>
          <Card className="panel-card overflow-hidden p-0 h-full flex flex-col min-h-[160px]">
            <div className="divide-y divide-border/60 flex-1 flex flex-col">
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.lpPosition} testId="info-lp-position" />}>
                  LP position value
                </StatLabel>
                <p className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]">
                  {accountQ.data ? fmtUsd(e6ToUsd(accountQ.data.vaultAssets / (10n ** BigInt(PROTOCOL.collateral.decimals - 6)))) : '--'}
                </p>
              </div>
              <div className="px-4 py-3 flex-1">
                <StatLabel info={<InfoDot {...INFO.lpWithdrawable} testId="info-lp-withdrawable" />}>
                  Currently withdrawable
                </StatLabel>
                <p className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]">
                  {accountQ.data ? fmtUsd(e6ToUsd(accountQ.data.vaultMaxWithdraw / (10n ** BigInt(PROTOCOL.collateral.decimals - 6)))) : '--'}
                </p>
              </div>
            </div>
          </Card>
        </section>

        {/* Position Exposure Group */}
        <section className="space-y-3 md:col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between">
            <h2 className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-foreground/80">
              Position Exposure
            </h2>
          </div>
          <Card className="panel-card overflow-hidden p-0 h-full flex flex-col min-h-[160px]">
            <div className="grid grid-cols-2 divide-x divide-border/60 border-b border-border/60 flex-1">
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.collateral} testId="info-collateral" />}>
                  Margin deployed
                </StatLabel>
                <p className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]">
                  {fmtUsd(collateralDeployed)}
                </p>
              </div>
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.unrealized} testId="info-unrealized" />}>
                  Unrealized PnL
                </StatLabel>
                <p className={cn("mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]", signCls(unrealized))}>
                  {unrealized !== null ? fmtPnl(unrealized) : '--'}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 divide-x divide-border/60 flex-1">
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.realized} testId="info-realized" />}>
                  Realized PnL
                </StatLabel>
                <p className={cn("mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]", signCls(realized))}>
                  {realized !== null ? fmtPnl(realized) : '--'}
                </p>
              </div>
              <div className="px-4 py-3">
                <StatLabel info={<InfoDot {...INFO.openCount} testId="info-open-count" />}>
                  Open positions
                </StatLabel>
                <p className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums lg:text-[22px]">
                  {open.length}
                </p>
              </div>
            </div>
          </Card>
        </section>
      </div>

      {/* A settled payout the vault could not fund is real money owed to this
          wallet on chain. It belongs in the money view, not hidden. The panel
          renders nothing when nothing is owed, so it owns its own spacing. */}
      <DeferredClaimPanel />

      {open.length > 0 ? (
        <section className="mt-8 md:mt-10" data-testid="section-risk">
          <SectionHeading title="Risk" count={open.length} />
          <RiskCenter positions={open} />
        </section>
      ) : null}

      <section className="mt-8 md:mt-12">
        <SectionHeading title="Open positions" count={open.length} />
        {/* Desktop and medium: the dense table. Compact: cards, no x-scroll
            (DESIGN-MOBILE.md §6). */}
        <div className="panel-card overflow-x-auto rounded-lg border max-md:hidden">
          <PositionsTable
            positions={open}
            variant="open"
            onAsk={(pos) => {
              setInspectId(pos.id);
              setInspectorTab('POSITION');
              setInspectorOpen(true);
            }}
            emptyText={
              <span className="flex flex-col items-center gap-3">
                <span>No open positions.</span>
                <Link
                  href="/trade"
                  data-testid="link-empty-trade"
                  className="hover-elevate inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground"
                >
                  Head to Trade
                </Link>
              </span>
            }
          />
        </div>
        <div className="space-y-2.5 md:hidden">
          {open.length === 0 ? (
            <div
              data-testid="empty-positions-open-compact"
              className="flex flex-col items-center gap-3 rounded-lg border bg-card px-4 py-10 text-sm text-muted-foreground"
            >
              <span>No open positions.</span>
              <Link
                href="/markets"
                data-testid="link-empty-markets-portfolio"
                className="hover-elevate inline-flex h-9 items-center rounded-md bg-primary px-4 text-xs font-semibold text-primary-foreground"
              >
                Explore markets
              </Link>
            </div>
          ) : (
            open.map((p) => <PositionCard key={p.id} position={p} />)
          )}
        </div>
      </section>

      <section className="mt-8 md:mt-10">
        <SectionHeading title="History" count={settledCount(settled)} />
        {/* Closed and liquidated positions, replayed on the server from the
            clearing house's own settlement events. The rows, the empty state
            and the unavailable state come from the shared surface every
            screen uses; this page picks the wide layout and nothing else. */}
        <SettledHistoryView history={settled} address={address} layout="table" />
      </section>
        </>
      )}
      {inspector}
    </div>
  );
}
