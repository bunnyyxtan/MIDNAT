/**
 * MIDNAT Intelligence V3 -- deterministic scenario engine (directive
 * §47-§50, §100). AI parses intent; THIS module computes every number; AI
 * may then explain the computed results. Results are labeled projections
 * under current policy -- never predictions.
 *
 * Pure math on explicit inputs: no IO, no engine reads, so tests pin exact
 * values and callers (ask layer) assemble inputs from the same deterministic
 * modules the trading path uses.
 */
import { draftLiquidationPriceFor, RISK_ENGINE_VERSION, settleAtThresholdFor } from "../risk";

export const SCENARIO_VERSION = "midnat-scenario/1.0.0";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface ScenarioSubjectPosition {
  /** present for real positions; absent for drafts */
  id?: number;
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  sizeUsd: number;
  collateralUsd: number;
  leverage: number;
  liquidationPrice: number;
}

export interface ScenarioMoveResult {
  movePct: number;
  /** basisPrice x (1 + movePct/100), rounded to cents */
  scenarioPrice: number;
  /** price-only PnL vs entry at scenario price, USD */
  pnlUsd: number;
  /** collateral + pnl, floored at 0 */
  equityUsd: number;
  /** equity / collateral x 100; 0 when wiped */
  marginRemainingPct: number;
  /** true when the move path crosses the liquidation price */
  liquidated: boolean;
  liquidationPrice: number;
  /** distance from scenario price to liquidation, % of scenario price; negative = beyond liq */
  liqDistancePct: number;
}

function moveResult(
  pos: ScenarioSubjectPosition,
  basisPrice: number,
  movePct: number,
): ScenarioMoveResult {
  const scenarioPrice = round2(basisPrice * (1 + movePct / 100));
  const dir = pos.side === "LONG" ? 1 : -1;
  const rawPnl = ((scenarioPrice - pos.entryPrice) / pos.entryPrice) * pos.sizeUsd * dir;
  const liq = pos.liquidationPrice;
  const liquidated = pos.side === "LONG" ? scenarioPrice <= liq : scenarioPrice >= liq;
  // Liquidation settles at the canonical threshold: equity has fallen to the
  // deployed maintenance requirement, the protocol takes its liquidation fee
  // out of that residue, and the trader keeps what survives. Reporting a
  // total wipe would overstate the loss by exactly that remainder -- and
  // disagree with what the liquidation engine actually books.
  const settled = liquidated
    ? settleAtThresholdFor({
        symbol: pos.symbol,
        side: pos.side,
        entryPrice: pos.entryPrice,
        sizeUsd: pos.sizeUsd,
        collateralUsd: pos.collateralUsd,
      })
    : null;
  const pnlUsd = settled ? round2(settled.realizedPnlUsd) : round2(rawPnl);
  const equityUsd = settled
    ? round2(settled.payoutUsd)
    : Math.max(0, round2(pos.collateralUsd + rawPnl));
  const marginRemainingPct =
    pos.collateralUsd > 0 ? round2((equityUsd / pos.collateralUsd) * 100) : 0;
  const liqDistancePct =
    scenarioPrice > 0 ? round2((dir * (scenarioPrice - liq)) / scenarioPrice * 100) : 0;
  return {
    movePct,
    scenarioPrice,
    pnlUsd,
    equityUsd,
    marginRemainingPct,
    liquidated,
    liquidationPrice: liq,
    liqDistancePct,
  };
}

/** Scenario over an existing position (basis = current reference or mark). */
export function scenarioForPosition(
  pos: ScenarioSubjectPosition,
  basisPrice: number,
  movesPct: number[],
): ScenarioMoveResult[] {
  return movesPct.map((m) => moveResult(pos, basisPrice, m));
}

export interface ScenarioDraftInput {
  symbol: string;
  side: "LONG" | "SHORT";
  leverage: number;
  collateralUsd: number;
  /** planned entry: limit price for LIMIT drafts, expected fill for MARKET */
  entryPrice: number;
}

/** Scenario over an order draft: entry at draft price, liq from the risk engine. */
export function scenarioForDraft(
  draft: ScenarioDraftInput,
  basisPrice: number,
  movesPct: number[],
): { position: ScenarioSubjectPosition; results: ScenarioMoveResult[] } {
  const position: ScenarioSubjectPosition = {
    symbol: draft.symbol,
    side: draft.side,
    entryPrice: draft.entryPrice,
    sizeUsd: round2(draft.collateralUsd * draft.leverage),
    collateralUsd: draft.collateralUsd,
    leverage: draft.leverage,
    liquidationPrice: draftLiquidationPriceFor({
      symbol: draft.symbol,
      side: draft.side,
      entryPrice: draft.entryPrice,
      collateralUsd: draft.collateralUsd,
      leverage: draft.leverage,
    }),
  };
  return { position, results: movesPct.map((m) => moveResult(position, basisPrice, m)) };
}

export interface PortfolioScenarioRow {
  positionId: number | null;
  symbol: string;
  side: "LONG" | "SHORT";
  results: ScenarioMoveResult[];
}

export interface PortfolioScenarioTotals {
  movePct: number;
  pnlUsd: number;
  equityUsd: number;
  collateralUsd: number;
  liquidatedCount: number;
}

/**
 * Portfolio scenario: the SAME percentage move applied to every underlying
 * (a broad-shock projection, stated as such). Basis price per symbol comes
 * from the caller.
 */
export function scenarioForPortfolio(
  positions: ScenarioSubjectPosition[],
  basisOf: (symbol: string) => number,
  movesPct: number[],
): { rows: PortfolioScenarioRow[]; totals: PortfolioScenarioTotals[] } {
  const rows: PortfolioScenarioRow[] = positions.map((p) => ({
    positionId: p.id ?? null,
    symbol: p.symbol,
    side: p.side,
    results: scenarioForPosition(p, basisOf(p.symbol), movesPct),
  }));
  const totals: PortfolioScenarioTotals[] = movesPct.map((movePct, i) => {
    let pnl = 0;
    let equity = 0;
    let collateral = 0;
    let liquidated = 0;
    for (const row of rows) {
      const r = row.results[i]!;
      pnl += r.pnlUsd;
      equity += r.equityUsd;
      liquidated += r.liquidated ? 1 : 0;
    }
    for (const p of positions) collateral += p.collateralUsd;
    return {
      movePct,
      pnlUsd: round2(pnl),
      equityUsd: round2(equity),
      collateralUsd: round2(collateral),
      liquidatedCount: liquidated,
    };
  });
  return { rows, totals };
}

export interface LeverageCompareInput {
  symbol: string;
  side: "LONG" | "SHORT";
  collateralUsd: number;
  entryPrice: number;
  /** signed hourly funding percent the position would pay (positive = cost);
      null when the chain's funding rate could not be read */
  fundingHourlyPct: number | null;
  /** effective cap; rows above it are marked blocked */
  effectiveMaxLeverage: number;
}

export interface LeverageCompareRow {
  leverage: number;
  sizeUsd: number;
  liquidationPrice: number;
  /** distance from entry to liquidation, % of entry (always positive) */
  liqDistancePct: number;
  /** funding paid per day at current hourly rate, USD (positive = cost);
      null when the chain's funding rate could not be read */
  fundingPerDayUsd: number | null;
  /** exceeds the current effective leverage cap */
  overCap: boolean;
}

/** §100: side-by-side leverage comparison, all rows deterministic. */
export function compareLeverages(
  input: LeverageCompareInput,
  leverages: number[],
): LeverageCompareRow[] {
  return leverages.map((lev) => {
    const sizeUsd = round2(input.collateralUsd * lev);
    const liq = draftLiquidationPriceFor({
      symbol: input.symbol,
      side: input.side,
      entryPrice: input.entryPrice,
      collateralUsd: input.collateralUsd,
      leverage: lev,
    });
    const dir = input.side === "LONG" ? 1 : -1;
    const liqDistancePct = round2((dir * (input.entryPrice - liq)) / input.entryPrice * 100);
    return {
      leverage: lev,
      sizeUsd,
      liquidationPrice: liq,
      liqDistancePct,
      fundingPerDayUsd:
        input.fundingHourlyPct === null
          ? null
          : round2((input.fundingHourlyPct / 100) * sizeUsd * 24),
      overCap: lev > input.effectiveMaxLeverage,
    };
  });
}

export const SCENARIO_RISK_ENGINE = RISK_ENGINE_VERSION;
