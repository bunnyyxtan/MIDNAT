/**
 * Pretrade validation, mirroring MidnatClearingHouse.openPosition.
 *
 * WHY THIS EXISTS: the contract has no "would this open succeed" view, so the
 * only way to tell a trader why an order is refused BEFORE they sign is to
 * evaluate the same conditions off chain. This file is that mirror and
 * nothing else.
 *
 * THE RULES IT MIRRORS ARE NOT WRITTEN HERE. Every threshold (minimums,
 * leverage cap, capacity factors, fees, oracle bounds, halt modes) arrives as
 * live chain state read from the contract this second. Nothing in this file
 * hardcodes a protocol number, so an owner transaction that changes a market
 * parameter changes the app's validation at the same instant.
 *
 * ORDER MATTERS. Checks run in the contract's own order (contracts/src/
 * MidnatClearingHouse.sol openPosition), so the reason the app shows is the
 * reason the contract would give, not a different one that happens to also
 * be true.
 *
 * Execution price and slippage are deliberately absent: the contract exposes
 * quoteExec as a view, so the client reads the real quote instead of
 * reimplementing spread and impact. See reads.ts.
 */
import {
  ceilDiv,
  globalCapacityE6,
  marketCapacityE6,
  sideCapacityE6,
} from '@midnat/protocol-math';

/** Contract mode constants (MODE_NORMAL / MODE_CLOSE_ONLY / MODE_HALTED). */
export const MODE_NORMAL = 0;
export const MODE_CLOSE_ONLY = 1;
export const MODE_HALTED = 2;

const BPS = 10_000n;

/** Live market rules, exactly as getMarket() returned them. */
export interface MarketRules {
  readonly listed: boolean;
  readonly mode: number;
  readonly maxLeverageX: number;
  readonly maintenanceMarginBps: number;
  readonly openFeeBps: number;
  readonly closeFeeBps: number;
  readonly liqFeeBps: number;
  readonly baseSpreadBps: number;
  readonly impactScaleBps: number;
  readonly impactMaxBps: number;
  readonly marketOiFactorBps: number;
  readonly sideOiFactorBps: number;
  readonly maxConfidenceBps: number;
  readonly maxPriceAgeSec: number;
}

/** Live protocol-wide rules and state. */
export interface GlobalRules {
  readonly globalMode: number;
  readonly globalOiFactorBps: number;
  readonly minCollateralE6: bigint;
  readonly minSizeE6: bigint;
  readonly totalOiE6: bigint;
  /** Vault net asset value in E6, the denominator of every capacity cap. */
  readonly navE6: bigint;
}

export interface MarketOi {
  readonly longOiE6: bigint;
  readonly shortOiE6: bigint;
}

/** What the oracle anchor currently holds for this market. */
export interface AnchorReading {
  readonly priceE8: bigint;
  readonly confidenceBps: number;
  /** Unix seconds of the signed report. */
  readonly timestamp: number;
}

/** Trader funds, split by where they live. Gas is a different token. */
export interface AccountFunds {
  /** Collateral already deposited into the clearing house. */
  readonly availableE6: bigint;
  /** Collateral sitting in the wallet, not yet deposited. */
  readonly walletE6: bigint;
  /** Clearing house allowance over the wallet's collateral. */
  readonly allowanceE6: bigint;
  /** Native gas balance in wei. Never collateral. */
  readonly gasWei: bigint;
}

export interface OpenIntent {
  readonly isLong: boolean;
  readonly collateralE6: bigint;
  readonly sizeE6: bigint;
}

export type PretradeCode =
  | 'NOT_LISTED'
  | 'HALTED'
  | 'CLOSE_ONLY'
  | 'BELOW_MIN_COLLATERAL'
  | 'BELOW_MIN_SIZE'
  | 'LEVERAGE_TOO_LOW'
  | 'LEVERAGE_TOO_HIGH'
  | 'CAPACITY_GLOBAL'
  | 'CAPACITY_MARKET'
  | 'CAPACITY_SIDE'
  | 'PRICE_UNAVAILABLE'
  | 'PRICE_CONFIDENCE'
  | 'PRICE_STALE'
  | 'INSUFFICIENT_COLLATERAL'
  | 'NO_GAS'
  /** placeLimitOrder only: a limit order with no price is not an order. */
  | 'ZERO_LIMIT_PRICE'
  /** placeLimitOrder only: an expiry already in the past. */
  | 'BAD_EXPIRY';

export interface PretradeIssue {
  readonly code: PretradeCode;
  readonly title: string;
  readonly message: string;
}

export interface PretradeLimits {
  readonly minCollateralE6: bigint;
  readonly minSizeE6: bigint;
  readonly maxLeverageX: number;
  /** Largest size the three capacity caps still allow for this side. */
  readonly capacityRemainingE6: bigint;
  /** Open fee the contract will charge for this exact size. */
  readonly openFeeE6: bigint;
  /** collateral + open fee: what openPosition debits from availableE6. */
  readonly debitE6: bigint;
  /** Shortfall in the clearing house balance, to be covered by a deposit. */
  readonly depositNeededE6: bigint;
  /** Extra allowance the deposit requires, 0 when the allowance suffices. */
  readonly approvalNeededE6: bigint;
}

export interface PretradeResult {
  readonly ok: boolean;
  /** The first condition the contract would refuse on, or null. */
  readonly blocking: PretradeIssue | null;
  readonly limits: PretradeLimits;
}

export interface PretradeInput {
  readonly symbol: string;
  readonly intent: OpenIntent;
  readonly global: GlobalRules;
  readonly market: MarketRules;
  readonly oi: MarketOi;
  readonly anchor: AnchorReading;
  readonly funds: AccountFunds;
  /** Unix seconds to evaluate oracle age against; the chain uses its own clock. */
  readonly nowSec: number;
  /** Gas the wallet must hold to submit. 0n disables the check. */
  readonly gasReserveWei?: bigint;
}

const group = (whole: string): string => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * Money in trader-facing copy reads as money: two decimals and thousands
 * separators. The one exception is an amount that is not zero but would
 * round to zero, where printing "$0.00" would be a lie: those print their
 * exact micro-dollar figure instead.
 */
const usd = (e6: bigint): string => {
  const negative = e6 < 0n;
  const abs = negative ? -e6 : e6;
  const sign = negative ? '-' : '';
  if (abs > 0n && abs < 10_000n) {
    const micro = abs.toString().padStart(6, '0').replace(/0+$/, '');
    return `${sign}$0.${micro}`;
  }
  const cents = (abs + 5_000n) / 10_000n;
  const whole = group((cents / 100n).toString());
  const frac = (cents % 100n).toString().padStart(2, '0');
  return `${sign}$${whole}.${frac}`;
};

/**
 * Capacity headroom for one side of one market, in E6, under all three caps
 * the contract checks (global, market, side). Mirrors openPosition's capacity
 * block: every cap is derived from live vault NAV, so zero NAV is zero
 * capacity and that is a true statement about the protocol, not an outage.
 */
export function capacityRemainingE6(
  global: GlobalRules,
  market: MarketRules,
  oi: MarketOi,
  isLong: boolean,
): bigint {
  const globalCap = globalCapacityE6(global.navE6, global.globalOiFactorBps);
  const marketCap = marketCapacityE6(global.navE6, market.marketOiFactorBps);
  const sideCap = sideCapacityE6(marketCap, market.sideOiFactorBps);
  const marketOi = oi.longOiE6 + oi.shortOiE6;
  const sideOi = isLong ? oi.longOiE6 : oi.shortOiE6;
  const headroom = [globalCap - global.totalOiE6, marketCap - marketOi, sideCap - sideOi];
  const min = headroom.reduce((a, b) => (b < a ? b : a));
  return min > 0n ? min : 0n;
}

/**
 * Largest collateral amount whose leveraged notional fits the current
 * capacity headroom. Flooring is intentional: the resulting full-fill order
 * must never exceed the headroom by one micro-dollar.
 */
export function maxCollateralForCapacityE6(
  capacityRemaining: bigint,
  leverageX: number,
): bigint {
  if (capacityRemaining <= 0n || !Number.isInteger(leverageX) || leverageX < 1) {
    return 0n;
  }
  return capacityRemaining / BigInt(leverageX);
}

/** Open fee in E6 for a size, mirroring Math.ceilDiv(size * openFeeBps, BPS). */
export function openFeeE6For(sizeE6: bigint, market: MarketRules): bigint {
  if (sizeE6 <= 0n || market.openFeeBps === 0) return 0n;
  return ceilDiv(sizeE6 * BigInt(market.openFeeBps), BPS);
}

/**
 * The largest collateral that can still be committed, given the wallet's
 * whole collateral balance must also cover the open fee. Used for a truthful
 * "max" affordance instead of one that always reverts.
 */
export function maxCollateralE6(fundsE6: bigint, leverageX: number, market: MarketRules): bigint {
  if (fundsE6 <= 0n || leverageX <= 0) return 0n;
  const feeNumerator = BigInt(leverageX) * BigInt(market.openFeeBps);
  // collateral + ceil(collateral * lev * feeBps / BPS) <= funds
  return (fundsE6 * BPS) / (BPS + feeNumerator);
}

export interface PlaceOrderIntent extends OpenIntent {
  /** The trader's bound, E8. Zero is ZeroPrice on chain. */
  readonly limitPriceE8: bigint;
  /** Unix seconds the order dies at, 0 for good till cancelled. */
  readonly expiry: number;
}

export interface PlaceOrderInput {
  readonly symbol: string;
  readonly intent: PlaceOrderIntent;
  readonly global: GlobalRules;
  readonly market: MarketRules;
  readonly oi: MarketOi;
  readonly funds: AccountFunds;
  /** Unix seconds to evaluate the expiry against; the chain uses its own clock. */
  readonly nowSec: number;
  /** Gas the wallet must hold to submit. 0n disables the check. */
  readonly gasReserveWei?: bigint;
}

/**
 * Pretrade validation for placeLimitOrder, which is a DIFFERENT gate to
 * openPosition and must never borrow openPosition's.
 *
 * WHAT PLACEMENT DOES NOT CHECK: capacity, oracle freshness, oracle
 * confidence, and the execution price itself. The contract skips all four on
 * purpose, because an order exists precisely to wait for conditions that are
 * false today; every one of them is re-evaluated at fill time by
 * limitOrderFillability and by executeLimitOrder. Refusing a placement on any
 * of them here would be the app inventing a rule the protocol does not have,
 * and it would make the feature unusable in exactly the situation it is for:
 * an empty vault has zero capacity, and resting an order is how a trader
 * queues for the capacity that funding will create.
 *
 * The ordered revert list mirrored below is MidnatClearingHouse.placeLimitOrder
 * and nothing else. No threshold is written here: every one arrives as live
 * chain state.
 */
export function pretradePlaceOrder(input: PlaceOrderInput): PretradeResult {
  const { symbol, intent, global, market, oi, funds, nowSec } = input;
  const { collateralE6, sizeE6, isLong, limitPriceE8, expiry } = intent;

  const openFee = openFeeE6For(sizeE6, market);
  // placeLimitOrder reserves collateral plus the fee quoted at placement, so
  // the reservation is the same arithmetic openPosition debits.
  const reserve = collateralE6 + openFee;
  const depositNeeded = reserve > funds.availableE6 ? reserve - funds.availableE6 : 0n;
  const approvalNeeded = depositNeeded > funds.allowanceE6 ? depositNeeded : 0n;
  const limits: PretradeLimits = {
    minCollateralE6: global.minCollateralE6,
    minSizeE6: global.minSizeE6,
    maxLeverageX: market.maxLeverageX,
    capacityRemainingE6: capacityRemainingE6(global, market, oi, isLong),
    openFeeE6: openFee,
    debitE6: reserve,
    depositNeededE6: depositNeeded,
    approvalNeededE6: approvalNeeded,
  };

  const refuse = (code: PretradeCode, title: string, message: string): PretradeResult => ({
    ok: false,
    blocking: { code, title, message },
    limits,
  });

  // --- contract order, placeLimitOrder ------------------------------------
  if (!market.listed) {
    return refuse(
      'NOT_LISTED',
      'Market not listed',
      `${symbol} is not listed on the deployed clearing house, so no order can rest against it.`,
    );
  }
  if (global.globalMode === MODE_HALTED || market.mode === MODE_HALTED) {
    const scope = global.globalMode === MODE_HALTED ? 'The protocol' : `${symbol}`;
    return refuse(
      'HALTED',
      'Trading halted',
      `${scope} is halted on chain, so no new order can be placed. Orders already resting can still be cancelled.`,
    );
  }
  if (global.globalMode !== MODE_NORMAL || market.mode !== MODE_NORMAL) {
    const scope = global.globalMode !== MODE_NORMAL ? 'The protocol' : `${symbol}`;
    return refuse(
      'CLOSE_ONLY',
      'Close only',
      `${scope} is in close only mode on chain. Existing positions can be closed, no new order can be placed.`,
    );
  }
  if (limitPriceE8 <= 0n) {
    return refuse(
      'ZERO_LIMIT_PRICE',
      'No limit price',
      'A limit order needs a price to rest at. The clearing house refuses a zero bound.',
    );
  }
  if (expiry !== 0 && expiry <= nowSec) {
    return refuse(
      'BAD_EXPIRY',
      'Expiry already passed',
      'The clearing house refuses an order that is already expired when it arrives.',
    );
  }
  if (collateralE6 < global.minCollateralE6) {
    return refuse(
      'BELOW_MIN_COLLATERAL',
      'Below minimum collateral',
      `The clearing house requires at least ${usd(global.minCollateralE6)} of collateral per position.`,
    );
  }
  if (sizeE6 < global.minSizeE6) {
    return refuse(
      'BELOW_MIN_SIZE',
      'Below minimum size',
      `The clearing house requires a position size of at least ${usd(global.minSizeE6)}.`,
    );
  }
  if (sizeE6 < collateralE6) {
    return refuse(
      'LEVERAGE_TOO_LOW',
      'Leverage below 1x',
      'Position size cannot be smaller than the collateral backing it.',
    );
  }
  if (sizeE6 > collateralE6 * BigInt(market.maxLeverageX)) {
    return refuse(
      'LEVERAGE_TOO_HIGH',
      'Above maximum leverage',
      `${symbol} is capped at ${market.maxLeverageX}x on chain.`,
    );
  }

  // --- funds: the contract's InsufficientAvailable, plus the deposit the
  //     app would have to make first, plus gas, which is a different token --
  if (depositNeeded > funds.walletE6) {
    const short = depositNeeded - funds.walletE6;
    return refuse(
      'INSUFFICIENT_COLLATERAL',
      'Not enough collateral',
      `This order reserves ${usd(reserve)} including the ${usd(openFee)} open fee, held until the order fills, is cancelled or is cleared after expiry. ${usd(depositNeeded)} of that has to come from your wallet, which holds ${usd(funds.walletE6)}, so you are short ${usd(short)}.`,
    );
  }
  const gasReserve = input.gasReserveWei ?? 0n;
  if (gasReserve > 0n && funds.gasWei < gasReserve) {
    return refuse(
      'NO_GAS',
      'Not enough gas',
      'Submitting costs network gas, which is paid in the network token, not in collateral.',
    );
  }

  return { ok: true, blocking: null, limits };
}

export function pretradeOpen(input: PretradeInput): PretradeResult {
  const { symbol, intent, global, market, oi, anchor, funds, nowSec } = input;
  const { collateralE6, sizeE6, isLong } = intent;

  const openFee = openFeeE6For(sizeE6, market);
  const debit = collateralE6 + openFee;
  const depositNeeded = debit > funds.availableE6 ? debit - funds.availableE6 : 0n;
  const approvalNeeded = depositNeeded > funds.allowanceE6 ? depositNeeded : 0n;
  const limits: PretradeLimits = {
    minCollateralE6: global.minCollateralE6,
    minSizeE6: global.minSizeE6,
    maxLeverageX: market.maxLeverageX,
    capacityRemainingE6: capacityRemainingE6(global, market, oi, isLong),
    openFeeE6: openFee,
    debitE6: debit,
    depositNeededE6: depositNeeded,
    approvalNeededE6: approvalNeeded,
  };

  const refuse = (code: PretradeCode, title: string, message: string): PretradeResult => ({
    ok: false,
    blocking: { code, title, message },
    limits,
  });

  // --- contract order, openPosition ---------------------------------------
  if (!market.listed) {
    return refuse(
      'NOT_LISTED',
      'Market not listed',
      `${symbol} is not listed on the deployed clearing house, so it cannot be traded here.`,
    );
  }
  if (global.globalMode === MODE_HALTED || market.mode === MODE_HALTED) {
    const scope = global.globalMode === MODE_HALTED ? 'The protocol' : `${symbol}`;
    return refuse(
      'HALTED',
      'Trading halted',
      `${scope} is halted on chain. Opening, closing and withdrawing are all refused until the halt is lifted.`,
    );
  }
  if (global.globalMode !== MODE_NORMAL || market.mode !== MODE_NORMAL) {
    const scope = global.globalMode !== MODE_NORMAL ? 'The protocol' : `${symbol}`;
    return refuse(
      'CLOSE_ONLY',
      'Close only',
      `${scope} is in close only mode on chain. Existing positions can be closed, new ones cannot be opened.`,
    );
  }
  if (collateralE6 < global.minCollateralE6) {
    return refuse(
      'BELOW_MIN_COLLATERAL',
      'Below minimum collateral',
      `The clearing house requires at least ${usd(global.minCollateralE6)} of collateral per position.`,
    );
  }
  if (sizeE6 < global.minSizeE6) {
    return refuse(
      'BELOW_MIN_SIZE',
      'Below minimum size',
      `The clearing house requires a position size of at least ${usd(global.minSizeE6)}.`,
    );
  }
  if (sizeE6 < collateralE6) {
    return refuse(
      'LEVERAGE_TOO_LOW',
      'Leverage below 1x',
      'Position size cannot be smaller than the collateral backing it.',
    );
  }
  if (sizeE6 > collateralE6 * BigInt(market.maxLeverageX)) {
    return refuse(
      'LEVERAGE_TOO_HIGH',
      'Above maximum leverage',
      `${symbol} is capped at ${market.maxLeverageX}x on chain.`,
    );
  }

  const globalCap = globalCapacityE6(global.navE6, global.globalOiFactorBps);
  if (global.totalOiE6 + sizeE6 > globalCap) {
    return refuse(
      'CAPACITY_GLOBAL',
      'Protocol capacity reached',
      global.navE6 === 0n
        ? 'The vault holds no capital, so the protocol can back no open interest. Trading opens when the vault is funded.'
        : `Protocol wide open interest is capped at ${usd(globalCap)} against current vault capital. ${usd(globalCap - global.totalOiE6)} remains.`,
    );
  }
  const marketCap = marketCapacityE6(global.navE6, market.marketOiFactorBps);
  const marketOi = oi.longOiE6 + oi.shortOiE6;
  if (marketOi + sizeE6 > marketCap) {
    return refuse(
      'CAPACITY_MARKET',
      `${symbol} capacity reached`,
      `${symbol} is capped at ${usd(marketCap)} of open interest against current vault capital. ${usd(marketCap - marketOi)} remains.`,
    );
  }
  const sideCap = sideCapacityE6(marketCap, market.sideOiFactorBps);
  const sideOi = isLong ? oi.longOiE6 : oi.shortOiE6;
  if (sideOi + sizeE6 > sideCap) {
    return refuse(
      'CAPACITY_SIDE',
      `${isLong ? 'Long' : 'Short'} capacity reached`,
      `The ${isLong ? 'long' : 'short'} side of ${symbol} is capped at ${usd(sideCap)} against current vault capital. ${usd(sideCap - sideOi)} remains.`,
    );
  }

  // --- the oracle gate inside _execPrice ----------------------------------
  if (anchor.priceE8 <= 0n) {
    return refuse(
      'PRICE_UNAVAILABLE',
      'No anchored price',
      `The oracle anchor holds no price for ${symbol}, so the clearing house cannot price an execution.`,
    );
  }
  if (anchor.confidenceBps > market.maxConfidenceBps) {
    return refuse(
      'PRICE_CONFIDENCE',
      'Price confidence too wide',
      `The anchored price for ${symbol} carries ${anchor.confidenceBps} bps of uncertainty, above the ${market.maxConfidenceBps} bps this market accepts.`,
    );
  }
  if (anchor.timestamp + market.maxPriceAgeSec < nowSec) {
    return refuse(
      'PRICE_STALE',
      'Anchored price is stale',
      `The last anchored ${symbol} price is ${nowSec - anchor.timestamp} seconds old and this market accepts ${market.maxPriceAgeSec}. The contract refuses to trade on it.`,
    );
  }

  // --- funds: the contract's InsufficientAvailable, plus the deposit the
  //     app would have to make first, plus gas, which is a different token --
  if (depositNeeded > funds.walletE6) {
    const short = depositNeeded - funds.walletE6;
    return refuse(
      'INSUFFICIENT_COLLATERAL',
      'Not enough collateral',
      `This order needs ${usd(debit)} including the ${usd(openFee)} open fee. ${usd(depositNeeded)} of that has to come from your wallet, which holds ${usd(funds.walletE6)}, so you are short ${usd(short)}.`,
    );
  }
  const gasReserve = input.gasReserveWei ?? 0n;
  if (gasReserve > 0n && funds.gasWei < gasReserve) {
    return refuse(
      'NO_GAS',
      'Not enough gas',
      'Submitting costs network gas, which is paid in the network token, not in collateral.',
    );
  }

  return { ok: true, blocking: null, limits };
}
