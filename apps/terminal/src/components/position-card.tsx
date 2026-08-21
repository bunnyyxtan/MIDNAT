import { ChevronRight } from "lucide-react";
import type { ChainPositionView } from "@/lib/chain/positions";
import { SideChip } from "@/components/side-chip";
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
} from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Distance from mark to liquidation, as a percent of mark. Null when the
 * position has no price threshold -- there is no distance to a price that
 * does not exist -- and null when the contract will not price the mark.
 *
 * SIGNED by side: positive is room left before the threshold, negative means
 * the mark has already crossed it and the position is waiting on the keeper's
 * next sweep. A magnitude would report a position 5% PAST liquidating as
 * "5% away" -- and, because every risk ladder and sort in the app orders on
 * this number, would file the most urgent position in the book as the safest.
 */
export function liqDistancePct(p: ChainPositionView): number | null {
  const liq = liqReadout(p);
  if (liq.price === null || p.markPrice === null || p.markPrice <= 0)
    return null;
  const room =
    p.side === "LONG" ? p.markPrice - liq.price : liq.price - p.markPrice;
  return (room / p.markPrice) * 100;
}

interface PositionCardProps {
  position: ChainPositionView;
  onClick?: () => void;
}

/**
 * Compact position record (DESIGN-MOBILE.md §6). Solid data surface, mono
 * numbers, the same truth the desktop table carries. Tap opens management
 * when onClick is provided.
 */
export function PositionCard({ position: p, onClick }: PositionCardProps) {
  const pnlPct =
    p.unrealizedPnl !== null && p.collateralUsd > 0
      ? (p.unrealizedPnl / p.collateralUsd) * 100
      : null;
  const dist = liqDistancePct(p);
  const liq = liqReadout(p);
  const tone = liqTone(dist, p.liquidationState);

  const body = (
    <>
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <span className="font-sans text-sm font-semibold">{p.symbol}</span>
          <SideChip side={p.side} />
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {fmtLeverage(p.leverage)}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className="text-right">
            <span
              data-testid={`text-card-pnl-${p.id}`}
              className={cn(
                "block font-mono text-sm font-semibold tabular-nums",
                signCls(p.unrealizedPnl),
              )}
            >
              {p.unrealizedPnl !== null ? fmtPnl(p.unrealizedPnl) : "--"}
            </span>
            <span
              className={cn(
                "block font-mono text-[11px] tabular-nums opacity-80",
                signCls(p.unrealizedPnl),
              )}
            >
              {fmtPct(pnlPct)}
            </span>
          </span>
          {onClick ? (
            <ChevronRight
              className="size-4 text-muted-foreground"
              aria-hidden
            />
          ) : null}
        </span>
      </div>
      <div className="mt-2 flex items-center justify-between font-mono text-xs tabular-nums text-muted-foreground">
        <span>{fmtUsd(p.sizeUsd)}</span>
        <span>
          {/* The right-hand number is the chain's anchored mark, not the live
              price on the chart, and saying so is what keeps the two apart. */}
          {fmtPrice(p.entryPrice)} {"\u2192"} <span className="text-[10px]">anchor</span>{" "}
          {p.markPrice !== null ? fmtPrice(p.markPrice) : "--"}
        </span>
      </div>
      <div className="mt-1.5 flex items-center justify-between font-mono text-xs tabular-nums">
        {/* Tone follows the distance, not the field: a threshold 98% away is
            data, and painting it amber spends the warning before anything is
            wrong. */}
        <span
          className={liqPriceToneClass(tone)}
          title={liq.hint ?? liqFallSentence(p, dist) ?? undefined}
        >
          Liq {liq.label}
        </span>
        {dist !== null ? (
          <span className={liqDistToneClass(tone)}>
            {fmtLiqDistance(dist, { suffix: " away" })}
          </span>
        ) : null}
      </div>
    </>
  );

  const cls = "w-full rounded-lg border bg-card p-3 text-left";

  if (onClick) {
    return (
      <button
        type="button"
        data-testid={`card-position-${p.id}`}
        onClick={onClick}
        className={cn(cls, "hover-elevate")}
      >
        {body}
      </button>
    );
  }
  return (
    <div data-testid={`card-position-${p.id}`} className={cls}>
      {body}
    </div>
  );
}
