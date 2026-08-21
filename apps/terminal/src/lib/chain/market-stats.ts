/**
 * Market economics as the contract states them.
 *
 * Funding and open interest are settlement facts, not commentary: the clearing
 * house charges the rate it holds, against the exposure it holds. The paper
 * engine keeps its own copies of both, and they no longer describe anything the
 * protocol acts on, so the trade surfaces read these instead.
 *
 * Unavailable stays unavailable. A market the chain has not listed, or a read
 * that has not landed, returns nulls, and the caller prints an honest dash.
 */
import { useMemo } from "react";
import { e6ToUsd, fundingRatePctPerHour } from "@midnat/protocol-math";
import { useMarketChain } from "./queries";

export interface ChainMarketStats {
  /** Hourly funding in percent, signed. Positive means longs pay. */
  readonly fundingPctHourly: number | null;
  readonly oiLongUsd: number | null;
  readonly oiShortUsd: number | null;
  /** False while the read is in flight or when the market is not on chain. */
  readonly available: boolean;
}

const UNAVAILABLE: ChainMarketStats = {
  fundingPctHourly: null,
  oiLongUsd: null,
  oiShortUsd: null,
  available: false,
};

export function useChainMarketStats(symbol: string | null): ChainMarketStats {
  const query = useMarketChain(symbol);
  const market = query.data ?? null;
  return useMemo(() => {
    if (!market) return UNAVAILABLE;
    return {
      fundingPctHourly:
        fundingRatePctPerHour(market.fundingRateMilliBpsPerHour),
      oiLongUsd: e6ToUsd(market.oi.longOiE6),
      oiShortUsd: e6ToUsd(market.oi.shortOiE6),
      available: true,
    };
  }, [market]);
}
