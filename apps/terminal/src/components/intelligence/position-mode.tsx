/**
 * POSITION mode body (V3 closure §19). A position has no server narration
 * endpoint, so this surface is deterministic by construction: the exact
 * risk geometry of the open position, then Ask for interpretation. Nothing
 * here is invented, and the ticket's own numbers are never re-narrated.
 */
import type { ChainPositionView } from '@/lib/chain/positions';
import { AnchorAge } from '@/components/anchor-stat';
import { FactGroup, KV, Note, SectionLabel } from '@/components/intelligence/bits';
import { liqDistancePct } from '@/components/position-card';
import {
  fmtLeverage,
  fmtLiqDistance,
  fmtPct,
  fmtPnl,
  fmtPrice,
  fmtUsd,
  liqFallSentence,
  liqPriceToneClass,
  liqReadout,
  liqTone,
  signCls,
} from '@/lib/format';
import { cn } from '@/lib/utils';

export function PositionMode({ position }: { position: ChainPositionView | undefined }) {
  if (!position) {
    return (
      <Note testId="text-position-missing">
        That position is no longer open. Its analysis history stays readable below.
      </Note>
    );
  }

  const dist = liqDistancePct(position);
  const liq = liqReadout(position);
  const pnlPct =
    position.unrealizedPnl !== null && position.collateralUsd > 0
      ? (position.unrealizedPnl / position.collateralUsd) * 100
      : null;

  return (
    <div className="space-y-5" data-testid="section-position">
      <section className="space-y-2">
        <SectionLabel>Position</SectionLabel>
        <FactGroup>
          <KV
            label="Side"
            value={
              <span className={position.side === 'LONG' ? 'text-long' : 'text-short'}>
                {position.side} · {fmtLeverage(position.leverage)}
              </span>
            }
            testId="text-position-side"
          />
          <KV label="Size" value={fmtUsd(position.sizeUsd)} />
          <KV label="Collateral" value={fmtUsd(position.collateralUsd)} />
          <KV label="Entry" value={fmtPrice(position.entryPrice)} />
          <KV
            label="Anchor mark"
            value={
              <span>
                {position.markPrice !== null ? fmtPrice(position.markPrice) : '--'}
                <AnchorAge
                  anchoredAt={position.markAnchoredAt}
                  maxAgeSec={position.markMaxAgeSec}
                  className="ml-1.5 text-[10px]"
                />
              </span>
            }
          />
        </FactGroup>
      </section>

      <section className="space-y-2">
        <SectionLabel>Risk</SectionLabel>
        <FactGroup>
          <KV
            label="Liquidation"
            value={
              <span
                className={liqPriceToneClass(liqTone(dist, position.liquidationState))}
                title={liq.hint ?? liqFallSentence(position, dist) ?? undefined}
              >
                {liq.label}
                {dist !== null ? ` · ${fmtLiqDistance(dist, { digits: 1, suffix: ' away' })}` : ''}
              </span>
            }
            testId="text-position-liq"
          />
          <KV
            label="Unrealized"
            value={
              <span className={signCls(position.unrealizedPnl)}>
                {position.unrealizedPnl !== null ? fmtPnl(position.unrealizedPnl) : '--'}
                {pnlPct !== null ? ` · ${fmtPct(pnlPct)}` : ''}
              </span>
            }
            testId="text-position-pnl"
          />
          <KV
            label="Funding paid"
            value={
              <span
                className={cn(signCls(position.fundingPaid === null ? null : -position.fundingPaid))}
              >
                {position.fundingPaid !== null ? fmtPnl(-position.fundingPaid) : '--'}
              </span>
            }
          />
        </FactGroup>
      </section>
    </div>
  );
}
