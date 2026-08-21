/**
 * @midnat/protocol-math -- the single canonical implementation of Midnat
 * protocol economics that runs off chain.
 *
 * Client and server both import from here. Neither may restate a protocol
 * equation locally: a liquidation price shown in the app, returned by the
 * API, quoted by Ask MIDNAT, projected by the Scenario Engine and enforced by
 * the keeper are all the same function of the same deployed parameters.
 */

export {
  BPS,
  FUNDING_DIVISOR,
  MILLI_BPS_PER_PERCENT,
  MONEY_SCALE,
  PRICE_SCALE,
  ceilDiv,
  e6ToUsd,
  e8ToPrice,
  fundingRateFractionPerHour,
  fundingRatePctPerHour,
  priceToE8,
  usdToE6,
} from './fixed-point';

export {
  capacityHeadroomE6,
  capacityUtilizationPct,
  globalCapacityE6,
  marketCapacityE6,
  sideCapacityE6,
} from './capacity';

export {
  type CanonicalPosition,
  type LiquidationSettlement,
  type LiquidationThreshold,
  type Side,
  equityE6At,
  unitsE6OrNull,
  fundingOwedE6,
  isLiquidatableAt,
  liqFeeE6,
  liquidationPayoutAtThresholdE6,
  liquidationThreshold,
  maintenanceMarginE6,
  pnlE6At,
  settleLiquidation,
  unitsE6For,
} from './liquidation';

export {
  type UsdDraft,
  type UsdLiquidationSettlement,
  type UsdPosition,
  canonicalEquityUsd,
  canonicalLiquidationPrice,
  canonicalLiquidationPriceOrZero,
  canonicalMaintenanceMarginUsd,
  canonicalPosition,
  type DraftFillability,
  draftAsPosition,
  draftFillability,
  draftLiquidationPrice,
  isLiquidatableAtPrice,
  notionalUsd,
  settleAtThresholdUsd,
  settleLiquidationUsd,
} from './position';

export {
  type RiskTier,
  type TierRiskParams,
  RISK_TIERS,
  isRiskTier,
  liqFeeBpsForTier,
  maintenanceMarginBpsForTier,
} from './tiers';
