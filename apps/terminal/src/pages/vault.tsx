/**
 * The vault, read from the vault.
 *
 * Every figure on this page is a clearing-house or vault view call on X Layer:
 * custodied capital, capacity against the protocol's own OI factor, open
 * interest in use, uncommitted liquidity and the share price the contract
 * would mint or burn at. Nothing here comes from an indexer or a server model,
 * so nothing here can drift from what the contract would do next block.
 */
import type { ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { FreshnessDot, staleAfterPoll } from '@/components/freshness-dot';
import { InfoDot, type InfoCopy } from '@/components/info-dot';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { VaultLpPanel } from '@/components/vault-lp-panel';
import { CHAIN_POLL_MS, useProtocolChain } from '@/lib/chain/queries';
import {
  capacityUtilizationPct,
  e6ToUsd,
  globalCapacityE6,
} from '@midnat/protocol-math';
import { fmtPct, fmtUsd, fmtUsdCompact, signCls } from '@/lib/format';
import { cn } from '@/lib/utils';

const STEPS = [
  {
    n: '01',
    title: 'LP capital backs every market',
    body: 'Liquidity providers fund this vault. It is the counterparty to MIDNAT positions and is separate from each trader’s Trading Account.',
  },
  {
    n: '02',
    title: 'The contract sets the risk',
    body: 'Capacity is a fixed factor over vault capital, enforced on chain. The clearing house refuses any position past it.',
  },
  {
    n: '03',
    title: 'Yield follows utilization',
    body: 'Fees and net trader PnL accrue to the vault and land in the share price. Nothing is projected, only what has settled.',
  },
];

/**
 * What each figure on this page actually measures.
 *
 * These four numbers are all denominated in the same dollars and none of them
 * reconcile by subtraction: capacity is a notional cap, open interest is
 * notional, and uncommitted liquidity has backing requirements and unpaid
 * claims taken out of it first. Written once so the compact and desktop
 * renderings cannot drift apart.
 */
const INFO = {
  tvl: {
    title: 'Vault NAV',
    body: "The vault's net asset value: the collateral it custodies, adjusted for net trader PnL and funding, and less any claim it has not paid out yet. This is what all shares are worth together, so it rises when traders lose and falls when they win.",
    formula: 'token balance less net trader PnL and funding, less unpaid claims',
    source: 'MidnatVault.totalAssets()',
  },
  sharePrice: {
    title: 'Share price',
    body: 'What the vault mints and burns one share at right now. The first share is minted at 1.0000, so the distance from 1.0000 is the whole result LPs have earned or lost. It is not annualised, and it already carries open trader PnL.',
    formula: 'convertToAssets(1 share)',
    source: 'MidnatVault.convertToAssets()',
  },
  utilization: {
    title: 'Utilization',
    body: 'How much of the global open interest capacity is being used. Orders must also pass lower per-market and side-specific capacity caps.',
    formula: 'open interest / global capacity',
  },
  capacity: {
    title: 'Global OI Headroom',
    body: 'The remaining open interest the contract allows across all markets combined. The clearing house refuses any order that would push past the global limit. Orders must also pass lower per-market and directional caps.',
    formula: '(vault NAV x global OI factor) - open interest',
    source: 'enforced by MidnatClearingHouse',
  },
  freeLiquidity: {
    title: 'Pool withdrawal liquidity',
    body: 'Vault capital that is not backing an open position and not reserved for an unpaid claim. Withdrawals are paid from here, so it is the ceiling on what LPs can take out right now.',
    formula: 'min(NAV less required backing, cash less unpaid claims)',
    source: 'MidnatVault.freeLiquidity()',
  },
} satisfies Record<string, InfoCopy>;

function StatLabel({ children, info }: { children: string; info?: ReactNode }) {
  return (
    <div className="flex items-center gap-0.5">
      <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {children}
      </p>
      {info}
    </div>
  );
}

/** Rendered in place of any figure that has no source. Never a zero, never a dash-as-zero. */
function NoValue({ testId }: { testId?: string }) {
  return (
    <span
      data-testid={testId}
      className="font-mono text-[13px] font-normal uppercase tracking-[0.1em] text-muted-foreground/70"
    >
      Unavailable
    </span>
  );
}

/**
 * Honest empty state for the vault.
 *
 * Shown when the protocol has no custodied capital to measure, or when the
 * chain cannot be read at all. It states what is missing and why, and never
 * substitutes a placeholder figure.
 */
function VaultUnavailable({ reason, title }: { reason: string; title: string }) {
  return (
    <Card className="panel-card p-5 md:p-6" data-testid="panel-vault-unavailable">
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/50" />
        <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          {title}
        </p>
      </div>
      <p
        data-testid="text-vault-unavailable-reason"
        className="mt-3 max-w-2xl text-[13px] leading-relaxed text-muted-foreground md:text-sm"
      >
        {reason}
      </p>
      <div className="mt-5 grid gap-x-8 gap-y-2 border-t border-border/60 pt-4 sm:grid-cols-2">
        {[
          ['Vault NAV', 'Custodied collateral, read from chain'],
          ['Utilization', 'Open interest against global capacity'],
          ['Share price', 'What the vault mints and burns at'],
          ['Global OI Headroom', 'Global capacity less current open interest'],
        ].map(([label, note]) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-1">
            <span className="font-sans text-[12px] text-foreground/70">{label}</span>
            <span className="text-right font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground/70">
              {note}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}


export default function Vault() {
  const chain = useProtocolChain();
  const s = chain.data ?? null;
  const vault = s?.vault ?? null;

  const tvl = vault ? e6ToUsd(vault.navE6) : null;
  // The venue's capacity formula lives in @midnat/protocol-math, so the
  // page cannot drift from the API and the pre-trade check.
  const capacityE6 = s ? globalCapacityE6(s.vault.navE6, s.globalOiFactorBps) : null;
  const openOiE6 = s ? s.totalOiE6 : null;
  const headroomE6 = capacityE6 !== null && openOiE6 !== null ? (capacityE6 > openOiE6 ? capacityE6 - openOiE6 : 0n) : null;

  const fmtHeadroom = headroomE6 !== null ? fmtUsd(e6ToUsd(headroomE6)) : null;
  const fmtOpenOi = openOiE6 !== null ? fmtUsd(e6ToUsd(openOiE6)) : null;
  const fmtCapacity = capacityE6 !== null ? fmtUsd(e6ToUsd(capacityE6)) : null;

  const utilizationPct =
    s && capacityE6 !== null ? capacityUtilizationPct(capacityE6, s.totalOiE6) : null;
  const freeLiquidity = vault ? e6ToUsd(vault.freeLiquidityE6) : null;

  // The vault's own conversion for one whole share. Shares are minted at
  // exactly 1.00, so the distance from 1 is the vault's lifetime result.
  const sharePrice = vault?.sharePriceE6 == null ? null : e6ToUsd(vault.sharePriceE6);
  const lifetimePct = sharePrice === null ? null : (sharePrice - 1) * 100;

  const unreadable = chain.isError && !s;
  const empty = !!vault && vault.navE6 === 0n;

  return (
    <div className="panel-in mx-auto w-full max-w-5xl flex-1 px-4 pb-28 pt-6 md:py-10 lg:px-6 lg:py-14">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 md:mb-10">
        <div className="space-y-2.5">
          <h1 className="font-sans text-[22px] font-bold leading-none tracking-tight md:text-[26px] lg:text-[30px]">
            Vault
          </h1>
          <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
            Provide liquidity to the pool that backs every MIDNAT market.
            This is an LP position, not a deposit into your Trading Account.
          </p>
        </div>
        <FreshnessDot
          dataUpdatedAt={chain.dataUpdatedAt}
          isError={chain.isError}
          // This page reads the chain on its own slow cadence. Judged against
          // the default 6s the badge would call every healthy cycle stale.
          staleAfterMs={staleAfterPoll(CHAIN_POLL_MS.protocol)}
          testId="status-vault-freshness"
        />
      </div>

      {!s && !unreadable ? (
        <div className="grid h-48 place-items-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        </div>
      ) : unreadable ? (
        <VaultUnavailable
          title="Vault state unreadable"
          reason="The vault contract could not be read from X Layer just now, so no figure can be shown here. This page retries on its own."
        />
      ) : empty ? (
        <VaultUnavailable
          title="No vault capital deployed"
          reason="The vault holds no capital, so there is nothing to measure yet. A deposit below becomes the first liquidity backing every MIDNAT position."
        />
      ) : (
        <>
          {/* Compact glance module: TVL and share price lead, utilization and
              capacity read as compact bar rows, uncommitted liquidity and the
              read-only truth follow. Same numbers as the desktop cards. */}
          <div className="md:hidden">
            <Card className="panel-card overflow-hidden p-0" data-testid="panel-vault-glance">
              <div className="grid grid-cols-2 divide-x divide-border/60 border-b border-border/60">
                <div className="px-4 py-3">
                  <StatLabel info={<InfoDot {...INFO.tvl} testId="info-vault-tvl-compact" />}>
                    Vault NAV
                  </StatLabel>
                  <p
                    data-testid="text-vault-tvl-compact"
                    className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums"
                  >
                    {tvl === null ? <NoValue /> : fmtUsdCompact(tvl)}
                  </p>
                </div>
                <div className="px-4 py-3">
                  <StatLabel
                    info={
                      <InfoDot
                        {...INFO.sharePrice}
                        align="end"
                        testId="info-vault-share-price-compact"
                      />
                    }
                  >
                    Share price
                  </StatLabel>
                  <p
                    data-testid="text-vault-share-price-compact"
                    className="mt-1.5 font-mono text-[20px] font-semibold leading-none tabular-nums"
                  >
                    {sharePrice === null ? <NoValue /> : sharePrice.toFixed(4)}
                  </p>
                  <p
                    className={cn(
                      'mt-1 font-mono text-[10px] tabular-nums text-muted-foreground',
                      lifetimePct !== null && signCls(lifetimePct),
                    )}
                  >
                    {lifetimePct === null
                      ? 'no shares issued'
                      : `${fmtPct(lifetimePct)} since 1.0000`}
                  </p>
                </div>
              </div>
              <div className="space-y-2 border-b border-border/60 px-4 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <StatLabel
                    info={<InfoDot {...INFO.utilization} testId="info-vault-utilization-compact" />}
                  >
                    Utilization
                  </StatLabel>
                  <span
                    data-testid="text-vault-utilization-compact"
                    className="font-mono text-[13px] font-semibold tabular-nums"
                  >
                    {utilizationPct === null ? (
                      <NoValue />
                    ) : (
                      fmtPct(utilizationPct, { signed: false, digits: 1 })
                    )}
                  </span>
                </div>
                {utilizationPct !== null && (
                  <Progress
                    value={Math.min(100, utilizationPct)}
                    className="gradient-progress h-1"
                  />
                )}
                <div className="flex items-baseline justify-between gap-3 pt-1">
                  <StatLabel
                    info={<InfoDot {...INFO.capacity} testId="info-vault-capacity-compact" />}
                  >
                    Global OI Headroom
                  </StatLabel>
                  <span
                    data-testid="text-vault-capacity-compact"
                    className="font-mono text-[13px] tabular-nums"
                  >
                    {fmtHeadroom === null ? <NoValue /> : fmtHeadroom}
                    {fmtCapacity !== null && fmtOpenOi !== null && (
                      <span className="text-muted-foreground">
                        {' \u00b7 '}
                        {fmtOpenOi} used of {fmtCapacity} limit
                      </span>
                    )}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[10px] leading-relaxed text-muted-foreground/70">
                  Market and directional caps may be lower.
                </p>
              </div>
              <div className="px-4 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <StatLabel
                    info={
                      <InfoDot {...INFO.freeLiquidity} testId="info-vault-free-liquidity-compact" />
                    }
                  >
                    Pool withdrawal liquidity
                  </StatLabel>
                  <span
                    data-testid="text-vault-free-liquidity-compact"
                    className="font-mono text-[15px] font-semibold tabular-nums"
                  >
                    {freeLiquidity === null ? <NoValue /> : fmtUsdCompact(freeLiquidity)}
                  </span>
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
                  Vault capital not currently backing open positions. Withdrawals are paid from this.
                </p>
              </div>
            </Card>
            <p
              data-testid="text-vault-readonly-compact"
              className="mt-3 font-mono text-[11px] leading-relaxed tracking-[0.02em] text-muted-foreground/80"
            >
              {s
                ? `Read from the vault contract on X Layer testnet at block ${s.blockNumber.toString()}.`
                : 'Read from the vault contract on X Layer testnet.'}
            </p>
          </div>

          <div className="hidden md:block">
            <Card className="panel-card overflow-hidden p-0">
              <div className="grid grid-cols-2 divide-x divide-y divide-border/60 lg:grid-cols-4 lg:divide-y-0">
                <div className="px-5 py-4">
                  <StatLabel info={<InfoDot {...INFO.tvl} testId="info-vault-tvl" />}>
                    Vault NAV
                  </StatLabel>
                  <p
                    data-testid="text-vault-tvl"
                    className="mt-2 font-mono text-[22px] font-semibold leading-none tabular-nums"
                  >
                    {tvl === null ? <NoValue /> : fmtUsdCompact(tvl)}
                  </p>
                </div>
                <div className="px-5 py-4">
                  <StatLabel info={<InfoDot {...INFO.sharePrice} testId="info-vault-share-price" />}>
                    Share price
                  </StatLabel>
                  <p
                    data-testid="text-vault-share-price"
                    className="mt-2 font-mono text-[22px] font-semibold leading-none tabular-nums"
                  >
                    {sharePrice === null ? <NoValue /> : sharePrice.toFixed(4)}
                  </p>
                  <p
                    className={cn(
                      'mt-1 font-mono text-[10px] tabular-nums text-muted-foreground',
                      lifetimePct !== null && signCls(lifetimePct),
                    )}
                  >
                    {lifetimePct === null
                      ? 'no shares issued'
                      : `${fmtPct(lifetimePct)} since 1.0000`}
                  </p>
                </div>
                <div className="px-5 py-4">
                  <StatLabel info={<InfoDot {...INFO.utilization} testId="info-vault-utilization" />}>
                    Utilization
                  </StatLabel>
                  <p
                    data-testid="text-vault-utilization"
                    className="mt-2 font-mono text-[22px] font-semibold leading-none tabular-nums"
                  >
                    {utilizationPct === null ? (
                      <NoValue />
                    ) : (
                      fmtPct(utilizationPct, { signed: false, digits: 1 })
                    )}
                  </p>
                  {utilizationPct !== null && (
                    <Progress
                      value={Math.min(100, utilizationPct)}
                      className="gradient-progress mt-2.5 h-1"
                    />
                  )}
                </div>
                <div className="px-5 py-4">
                  <StatLabel
                    info={<InfoDot {...INFO.capacity} align="end" testId="info-vault-capacity" />}
                  >
                    Global OI Headroom
                  </StatLabel>
                  <p
                    data-testid="text-vault-capacity"
                    className="mt-2 font-mono text-[22px] font-semibold leading-none tabular-nums"
                  >
                    {fmtHeadroom === null ? <NoValue /> : fmtHeadroom}
                  </p>
                  <p className="mt-1 font-mono text-[10px] tabular-nums text-muted-foreground">
                    {fmtCapacity === null || fmtOpenOi === null
                      ? 'limit unavailable'
                      : `${fmtOpenOi} used of ${fmtCapacity} limit`}
                  </p>
                  <p className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
                    Market and directional caps may be lower.
                  </p>
                </div>
              </div>
            </Card>

            <Card className="panel-card mt-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 p-3 lg:p-4">
              <div className="flex items-center gap-4">
                <StatLabel
                  info={<InfoDot {...INFO.freeLiquidity} testId="info-vault-free-liquidity" />}
                >
                  Pool withdrawal liquidity
                </StatLabel>
                <span className="h-4 w-px bg-border/60" aria-hidden />
                <p
                  data-testid="text-vault-free-liquidity"
                  className="font-mono text-[16px] font-semibold tabular-nums"
                >
                  {freeLiquidity === null ? <NoValue /> : fmtUsdCompact(freeLiquidity)}
                </p>
              </div>
              <p className="text-[12px] leading-relaxed text-muted-foreground">
                Vault capital not currently backing open positions. Withdrawals
                are paid from this.
              </p>
            </Card>
            <p
              data-testid="text-vault-readonly"
              className="mt-2 px-1 font-mono text-[11px] leading-relaxed tracking-[0.02em] text-muted-foreground/80"
            >
              {s
                ? `Read from the vault contract on X Layer testnet at block ${s.blockNumber.toString()}.`
                : 'Read from the vault contract on X Layer testnet.'}
            </p>
          </div>
        </>
      )}

      <div className="mt-4 md:mt-6">
        <VaultLpPanel />
      </div>

      <div className="mt-8 md:mt-14">
        <div className="mb-4 flex items-baseline gap-3 md:mb-5">
          <h2 className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-foreground/80">
            How the vault works
          </h2>
          <span aria-hidden className="h-px flex-1 bg-border" />
        </div>
        {/* Compact: one card of numbered rows instead of a tall card stack. */}
        <div className="panel-card divide-y divide-border/60 rounded-lg border md:hidden">
          {STEPS.map((step) => (
            <div
              key={step.n}
              className="flex gap-3 px-4 py-3"
              data-testid={`row-vault-step-${step.n}`}
            >
              <p className="pt-0.5 font-mono text-[11px] font-medium tabular-nums text-primary dark:text-accent-bright">
                {step.n}
              </p>
              <div>
                <p className="font-sans text-[13px] font-semibold leading-snug">
                  {step.title}
                </p>
                <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
                  {step.body}
                </p>
              </div>
            </div>
          ))}
        </div>
        <div className="hidden gap-3 md:grid md:grid-cols-3 lg:gap-4">
          {STEPS.map((step) => (
            <div
              key={step.n}
              className="panel-card rounded-lg border p-5"
              data-testid={`card-vault-step-${step.n}`}
            >
              <p className="font-mono text-[11px] font-medium tabular-nums text-primary dark:text-accent-bright">
                {step.n}
              </p>
              <p className="mt-3 font-sans text-[15px] font-semibold leading-snug">
                {step.title}
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                {step.body}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
