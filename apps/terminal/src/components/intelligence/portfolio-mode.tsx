/**
 * PORTFOLIO mode body (V3 closure §20). Tri-state by law: LOADING while the
 * engine has not answered, UNAVAILABLE when it failed, READY only with real
 * numbers. A disconnected or unanswered account never renders $0.00 -- a
 * fabricated zero is the one number a risk surface may never show.
 */
import type { ChainPositionView } from '@/lib/chain/positions';
import { FactGroup, KV, Note, SectionLabel } from '@/components/intelligence/bits';
import { liqDistancePct } from '@/components/position-card';
import {
  fmtLeverage,
  fmtPct,
  fmtPnl,
  fmtUsd,
  liqDistanceLabel,
  liqDistToneClass,
  liqTone,
  liqUrgency,
  signCls,
} from '@/lib/format';

export type PortfolioDataState = 'LOADING' | 'UNAVAILABLE' | 'READY';

export function PortfolioMode({
  dataState,
  positions,
  connected,
}: {
  dataState: PortfolioDataState;
  /** OPEN positions only; ignored unless dataState is READY. */
  positions: ChainPositionView[];
  connected: boolean;
}) {
  if (!connected) {
    return (
      <Note testId="text-portfolio-disconnected">
        Connect a wallet and MIDNAT can read your exposure. Market, reference and
        proof answers work without one.
      </Note>
    );
  }
  if (dataState === 'LOADING') {
    return (
      <Note testId="text-portfolio-loading">
        Reading your positions from the chain.
      </Note>
    );
  }
  if (dataState === 'UNAVAILABLE') {
    return (
      <Note testId="text-portfolio-unavailable">
        Portfolio unavailable. The chain could not be read. No figures are shown
        rather than figures that might be wrong.
      </Note>
    );
  }
  if (positions.length === 0) {
    return (
      <Note testId="text-portfolio-empty">
        No open positions. Nothing is at risk right now.
      </Note>
    );
  }

  const collateral = positions.reduce((s, p) => s + p.collateralUsd, 0);
  const notional = positions.reduce((s, p) => s + p.sizeUsd, 0);
  // A book-wide PnL is only honest when every leg is priced. One unpriceable
  // market makes the total unavailable rather than silently undercounted.
  const pnl = positions.some((p) => p.unrealizedPnl === null)
    ? null
    : positions.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0);
  const longUsd = positions
    .filter((p) => p.side === 'LONG')
    .reduce((s, p) => s + p.sizeUsd, 0);
  const shortUsd = notional - longUsd;
  const effLev = collateral > 0 ? notional / collateral : null;
  const pnlPct = pnl !== null && collateral > 0 ? (pnl / collateral) * 100 : null;

  // Concentration: the single market carrying the most notional.
  const bySymbol = new Map<string, number>();
  for (const p of positions) {
    bySymbol.set(p.symbol, (bySymbol.get(p.symbol) ?? 0) + p.sizeUsd);
  }
  let topSymbol = '';
  let topUsd = 0;
  for (const [sym, usd] of bySymbol) {
    if (usd > topUsd) {
      topSymbol = sym;
      topUsd = usd;
    }
  }

  // Nearest liquidation across the book: the number that actually bites first.
  // A position already at the maintenance threshold has no distance to sort
  // on, so ranking on distance alone drops the single most urgent row in the
  // book straight out of the readout. Urgency, not arithmetic, decides.
  let nearest: { symbol: string; pct: number | null; state: string } | null = null;
  for (const p of positions) {
    const pct = liqDistancePct(p);
    const u = liqUrgency(pct, p.liquidationState);
    if (u === null) continue;
    const held = nearest === null ? null : liqUrgency(nearest.pct, nearest.state);
    if (held === null || u < held) {
      nearest = { symbol: p.symbol, pct, state: p.liquidationState };
    }
  }

  return (
    <div className="space-y-5" data-testid="section-portfolio">
      <section className="space-y-2">
        <SectionLabel>Exposure</SectionLabel>
        <FactGroup>
          <KV
            label="Open positions"
            value={String(positions.length)}
            testId="text-portfolio-count"
          />
          <KV label="Collateral" value={fmtUsd(collateral)} testId="text-portfolio-collateral" />
          <KV label="Notional" value={fmtUsd(notional)} testId="text-portfolio-notional" />
          <KV
            label="Effective leverage"
            value={fmtLeverage(effLev ?? Number.NaN)}
          />
          <KV
            label="Unrealized"
            value={
              <span className={signCls(pnl)}>
                {pnl !== null ? fmtPnl(pnl) : '--'}
                {pnlPct !== null ? ` · ${fmtPct(pnlPct)}` : ''}
              </span>
            }
            testId="text-portfolio-pnl"
          />
        </FactGroup>
      </section>

      <section className="space-y-2">
        <SectionLabel>Concentration</SectionLabel>
        <FactGroup>
          <KV
            label="Long / short"
            value={`${fmtUsd(longUsd)} / ${fmtUsd(shortUsd)}`}
          />
          <KV
            label="Largest market"
            value={
              topSymbol
                ? `${topSymbol} · ${notional > 0 ? Math.round((topUsd / notional) * 100) : 0}% of notional`
                : '--'
            }
            testId="text-portfolio-concentration"
          />
          <KV
            label="Nearest liquidation"
            value={
              nearest ? (
                <span className={liqDistToneClass(liqTone(nearest.pct, nearest.state))}>
                  {nearest.symbol} · {liqDistanceLabel(nearest.pct, nearest.state, { suffix: ' away' })}
                </span>
              ) : (
                '--'
              )
            }
            testId="text-portfolio-nearest-liq"
          />
        </FactGroup>
      </section>
    </div>
  );
}
