/**
 * Portfolio risk center (DESIGN.md §12, master guide s49 to s51).
 * Exposure split, liquidation ladder nearest first, and three downside
 * stress scenarios. All figures are client side estimates computed at
 * current marks; the engine remains the authority on actual liquidations.
 * No prediction, only arithmetic.
 */
import type { ChainPositionView } from '@/lib/chain/positions';
import { liqDistancePct } from '@/components/position-card';
import { SideChip } from '@/components/side-chip';
import { Card } from '@/components/ui/card';
import {
  fmtLiqDistance,
  fmtPct,
  fmtPnl,
  fmtUsdCompact,
  liqBarToneClass,
  liqDistToneClass,
  liqReadout,
  liqTone,
  signCls,
} from '@/lib/format';
import { cn } from '@/lib/utils';

const SCENARIOS = [2, 5, 10] as const;

function CellLabel({ children }: { children: string }) {
  return (
    <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
      {children}
    </p>
  );
}

export function RiskCenter({ positions }: { positions: ChainPositionView[] }) {
  if (positions.length === 0) return null;

  const longExposure = positions
    .filter((p) => p.side === 'LONG')
    .reduce((a, p) => a + p.sizeUsd, 0);
  const shortExposure = positions
    .filter((p) => p.side === 'SHORT')
    .reduce((a, p) => a + p.sizeUsd, 0);
  const gross = longExposure + shortExposure;

  const ladder = positions
    .map((p) => ({ position: p, distance: liqDistancePct(p) }))
    .sort(
      (a, b) =>
        (a.distance ?? Number.POSITIVE_INFINITY) -
        (b.distance ?? Number.POSITIVE_INFINITY),
    );

  const scenarios = SCENARIOS.map((pct) => {
    const estPnl = positions.reduce(
      (a, p) => a + p.sizeUsd * (pct / 100) * (p.side === 'SHORT' ? 1 : -1),
      0,
    );
    const atRisk = ladder.filter(
      (r) => r.position.side === 'LONG' && r.distance !== null && r.distance <= pct,
    ).length;
    return { pct, estPnl, atRisk };
  });

  return (
    <Card className="panel-card overflow-hidden p-0" data-testid="panel-risk-center">
      {/* Exposure split: how much is on, and which way it leans */}
      <div className="grid grid-cols-3 divide-x divide-border/50 border-b border-border/50">
        <div className="px-4 py-3">
          <CellLabel>Gross exposure</CellLabel>
          <p
            data-testid="text-gross-exposure"
            className="mt-1.5 font-mono text-[15px] font-semibold leading-none tabular-nums"
          >
            {fmtUsdCompact(gross)}
          </p>
        </div>
        <div className="px-4 py-3">
          <CellLabel>Long</CellLabel>
          <p
            data-testid="text-long-exposure"
            className="mt-1.5 font-mono text-[15px] font-semibold leading-none tabular-nums text-long"
          >
            {fmtUsdCompact(longExposure)}
          </p>
        </div>
        <div className="px-4 py-3">
          <CellLabel>Short</CellLabel>
          <p
            data-testid="text-short-exposure"
            className="mt-1.5 font-mono text-[15px] font-semibold leading-none tabular-nums text-short"
          >
            {fmtUsdCompact(shortExposure)}
          </p>
        </div>
      </div>

      {/* Liquidation ladder, nearest first. Same rail grammar as the ticket:
          50% scale, amber under 10%. The printed pct is the accessible truth. */}
      <div className="px-4 pb-1 pt-3">
        <CellLabel>Liquidation distance</CellLabel>
      </div>
      <ul className="divide-y divide-border/40 border-b border-border/50">
        {ladder.map(({ position: p, distance }) => {
          const tone = liqTone(distance, p.liquidationState);
          return (
          <li
            key={p.id}
            data-testid={`row-liqrisk-${p.id}`}
            className="flex items-center gap-3 px-4 py-2"
          >
            <span className="w-12 shrink-0 font-mono text-xs font-semibold">{p.symbol}</span>
            <SideChip side={p.side} />
            <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground sm:inline">
              liq {liqReadout(p).label}
            </span>
            <span
              aria-hidden
              className="h-[3px] min-w-6 flex-1 overflow-hidden rounded-full bg-border/60"
            >
              <span
                className={cn('block h-full rounded-full', liqBarToneClass(tone))}
                style={{
                  width: `${Math.min(100, Math.max(0, (1 - Math.min(distance ?? 50, 50) / 50) * 100))}%`,
                }}
              />
            </span>
            <span
              data-testid={`text-liqrisk-distance-${p.id}`}
              className={cn(
                'shrink-0 font-mono text-[13px] tabular-nums',
                liqDistToneClass(tone),
              )}
            >
              {fmtLiqDistance(distance)}
            </span>
          </li>
          );
        })}
      </ul>

      {/* Stress test: pure arithmetic, labelled as estimates */}
      <div className="px-4 pb-1 pt-3">
        <CellLabel>Stress test, equities down</CellLabel>
      </div>
      <ul className="divide-y divide-border/40">
        {scenarios.map(({ pct, estPnl, atRisk }) => (
          <li
            key={pct}
            data-testid={`row-stress-${pct}`}
            className="flex items-baseline justify-between gap-3 px-4 py-2"
          >
            <span className="font-mono text-[13px] tabular-nums text-muted-foreground">
              -{pct}%
            </span>
            <span className="flex items-baseline gap-3">
              <span
                data-testid={`text-stress-atrisk-${pct}`}
                className={cn(
                  'font-sans text-[11px]',
                  atRisk > 0 ? 'text-warn' : 'text-muted-foreground',
                )}
              >
                {atRisk > 0
                  ? `${atRisk} position${atRisk === 1 ? '' : 's'} at liq risk`
                  : 'no liq risk'}
              </span>
              <span
                data-testid={`text-stress-pnl-${pct}`}
                className={cn(
                  'font-mono text-[13px] font-semibold tabular-nums',
                  signCls(estPnl),
                )}
              >
                {fmtPnl(estPnl)}
              </span>
            </span>
          </li>
        ))}
      </ul>

      <p className="border-t border-border/50 px-4 py-2.5 font-sans text-[11px] leading-snug text-muted-foreground">
        Estimates at current marks. A downside move hits longs and pays shorts. Longs with
        liquidation inside the move count as at risk.
      </p>
    </Card>
  );
}
