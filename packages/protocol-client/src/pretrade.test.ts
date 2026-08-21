/**
 * Pretrade mirror tests.
 *
 * These assert the two properties that make the mirror trustworthy:
 *   1. it refuses in the CONTRACT's order, so the reason shown is the reason
 *      the chain would give;
 *   2. it derives every threshold from the state it is handed, so changing a
 *      chain parameter changes the verdict with no code change.
 */
import { describe, expect, it } from 'vitest';

import {
  MODE_CLOSE_ONLY,
  MODE_HALTED,
  MODE_NORMAL,
  capacityRemainingE6,
  maxCollateralE6,
  maxCollateralForCapacityE6,
  openFeeE6For,
  pretradeOpen,
  pretradePlaceOrder,
  type AccountFunds,
  type AnchorReading,
  type GlobalRules,
  type MarketOi,
  type MarketRules,
  type PlaceOrderInput,
  type PretradeInput,
} from './pretrade';

const NOW = 1_800_000_000;

/** AAPL as the deployment actually configured it. */
const market: MarketRules = {
  listed: true,
  mode: MODE_NORMAL,
  maxLeverageX: 25,
  maintenanceMarginBps: 100,
  openFeeBps: 8,
  closeFeeBps: 8,
  liqFeeBps: 20,
  baseSpreadBps: 2,
  impactScaleBps: 50,
  impactMaxBps: 25,
  marketOiFactorBps: 4000,
  sideOiFactorBps: 6000,
  maxConfidenceBps: 500,
  maxPriceAgeSec: 120,
};

const global: GlobalRules = {
  globalMode: MODE_NORMAL,
  globalOiFactorBps: 8000,
  minCollateralE6: 1_000_000n,
  minSizeE6: 1_000_000n,
  totalOiE6: 0n,
  navE6: 10_000_000n,
};

const oi: MarketOi = { longOiE6: 0n, shortOiE6: 0n };
const anchor: AnchorReading = { priceE8: 30_751_000_000n, confidenceBps: 23, timestamp: NOW - 7 };
const funds: AccountFunds = {
  availableE6: 0n,
  walletE6: 9_992_884n,
  allowanceE6: 0n,
  gasWei: 199_000_000_000_000_000n,
};

const input = (over: Partial<PretradeInput> = {}): PretradeInput => ({
  symbol: 'AAPL',
  intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 2_000_000n },
  global,
  market,
  oi,
  anchor,
  funds,
  nowSec: NOW,
  ...over,
});

describe('pretradeOpen', () => {
  it('passes a real order against real deployed parameters', () => {
    const result = pretradeOpen(input());
    expect(result.blocking).toBeNull();
    expect(result.ok).toBe(true);
    // 2.000000 size at 8 bps = 0.001600 fee, debited on top of collateral.
    expect(result.limits.openFeeE6).toBe(1_600n);
    expect(result.limits.debitE6).toBe(1_001_600n);
    expect(result.limits.depositNeededE6).toBe(1_001_600n);
    expect(result.limits.approvalNeededE6).toBe(1_001_600n);
  });

  it('reports capacity headroom from live NAV, not from a constant', () => {
    // 10 NAV * 40% market * 60% side = 2.4 of long-side room.
    expect(pretradeOpen(input()).limits.capacityRemainingE6).toBe(2_400_000n);
    const richer = pretradeOpen(input({ global: { ...global, navE6: 100_000_000n } }));
    expect(richer.limits.capacityRemainingE6).toBe(24_000_000n);
  });

  it('refuses in the contract\u2019s order: halt outranks every economic check', () => {
    const result = pretradeOpen(
      input({
        global: { ...global, globalMode: MODE_HALTED },
        intent: { isLong: true, collateralE6: 1n, sizeE6: 999_000_000n },
      }),
    );
    expect(result.blocking?.code).toBe('HALTED');
  });

  it('distinguishes close only from halted', () => {
    expect(pretradeOpen(input({ market: { ...market, mode: MODE_CLOSE_ONLY } })).blocking?.code).toBe('CLOSE_ONLY');
  });

  it('checks minimums before leverage, as openPosition does', () => {
    const result = pretradeOpen(input({ intent: { isLong: true, collateralE6: 900_000n, sizeE6: 900_000n } }));
    expect(result.blocking?.code).toBe('BELOW_MIN_COLLATERAL');
  });

  it('refuses below one times leverage', () => {
    const result = pretradeOpen(input({ intent: { isLong: true, collateralE6: 2_000_000n, sizeE6: 1_500_000n } }));
    expect(result.blocking?.code).toBe('LEVERAGE_TOO_LOW');
  });

  it('caps leverage at the market\u2019s on chain maximum', () => {
    const at25 = pretradeOpen(input({ intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 25_000_000n } }));
    // 25x is within the leverage cap, so the refusal must come from a later
    // check. At 10 NAV the protocol wide cap (8.0) binds before the market
    // cap (4.0) because the contract tests global capacity first.
    expect(at25.blocking?.code).toBe('CAPACITY_GLOBAL');
    const beyond = pretradeOpen(input({ intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 26_000_000n } }));
    expect(beyond.blocking?.code).toBe('LEVERAGE_TOO_HIGH');
  });

  it('names which capacity cap binds', () => {
    const side = pretradeOpen(input({ intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 2_500_000n } }));
    expect(side.blocking?.code).toBe('CAPACITY_SIDE');
    const marketWide = pretradeOpen(
      input({
        market: { ...market, sideOiFactorBps: 10_000 },
        intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 4_100_000n },
      }),
    );
    expect(marketWide.blocking?.code).toBe('CAPACITY_MARKET');
    const protocolWide = pretradeOpen(
      input({
        market: { ...market, marketOiFactorBps: 10_000, sideOiFactorBps: 10_000 },
        intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 8_100_000n },
      }),
    );
    expect(protocolWide.blocking?.code).toBe('CAPACITY_GLOBAL');
  });

  it('says an empty vault is an empty vault, not an outage', () => {
    const result = pretradeOpen(input({ global: { ...global, navE6: 0n } }));
    expect(result.blocking?.code).toBe('CAPACITY_GLOBAL');
    expect(result.blocking?.message).toContain('vault holds no capital');
  });

  it('refuses on the oracle gate the contract applies inside _execPrice', () => {
    expect(pretradeOpen(input({ anchor: { ...anchor, priceE8: 0n } })).blocking?.code).toBe('PRICE_UNAVAILABLE');
    expect(pretradeOpen(input({ anchor: { ...anchor, confidenceBps: 501 } })).blocking?.code).toBe('PRICE_CONFIDENCE');
    expect(pretradeOpen(input({ anchor: { ...anchor, timestamp: NOW - 121 } })).blocking?.code).toBe('PRICE_STALE');
    // Exactly at the bound is still acceptable, matching `+ maxAge < now`.
    expect(pretradeOpen(input({ anchor: { ...anchor, timestamp: NOW - 120 } })).blocking).toBeNull();
  });

  it('counts the open fee when judging whether funds cover the order', () => {
    const barely = pretradeOpen(
      input({
        funds: { ...funds, walletE6: 1_001_600n },
        intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 2_000_000n },
      }),
    );
    expect(barely.blocking).toBeNull();
    const short = pretradeOpen(
      input({
        funds: { ...funds, walletE6: 1_001_599n },
        intent: { isLong: true, collateralE6: 1_000_000n, sizeE6: 2_000_000n },
      }),
    );
    expect(short.blocking?.code).toBe('INSUFFICIENT_COLLATERAL');
    expect(short.blocking?.message).toContain('0.000001');
  });

  it('treats already deposited collateral as covering the debit', () => {
    const result = pretradeOpen(input({ funds: { ...funds, availableE6: 5_000_000n, walletE6: 0n } }));
    expect(result.blocking).toBeNull();
    expect(result.limits.depositNeededE6).toBe(0n);
    expect(result.limits.approvalNeededE6).toBe(0n);
  });

  it('does not ask for a new approval when the allowance already covers it', () => {
    const result = pretradeOpen(input({ funds: { ...funds, allowanceE6: 10_000_000n } }));
    expect(result.limits.depositNeededE6).toBe(1_001_600n);
    expect(result.limits.approvalNeededE6).toBe(0n);
  });

  it('separates gas from collateral', () => {
    const result = pretradeOpen(input({ funds: { ...funds, gasWei: 0n }, gasReserveWei: 1n }));
    expect(result.blocking?.code).toBe('NO_GAS');
  });
});

/**
 * The refusal a trader actually hits first.
 *
 * A real trader read "$0.00 avail" in the ticket header and "You are short
 * $0.04" in the refusal and could not reconcile them, because the two figures
 * are drawn from different places: `avail` is collateral already deposited in
 * the clearing house, while the shortfall is measured against the wallet that
 * would have to fund the deposit. These pin the message naming both, and pin
 * that deposited collateral is credited rather than ignored.
 */
describe('pretradePlaceOrder funds message', () => {
  const placeInput = (over: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
    symbol: 'AAPL',
    intent: {
      isLong: true,
      collateralE6: 1_000_000n,
      sizeE6: 2_000_000n,
      limitPriceE8: 30_000_000_000n,
      expiry: 0,
    },
    global,
    market,
    oi,
    funds,
    nowSec: NOW,
    ...over,
  });

  // Derived, not written: 8 bps of a $2.00 size on top of $1.00 of collateral.
  const openFee = openFeeE6For(2_000_000n, market);
  const reserve = 1_000_000n + openFee;

  it('measures the shortfall against the wallet, not the deposited collateral', () => {
    const result = pretradePlaceOrder(
      placeInput({ funds: { ...funds, availableE6: 0n, walletE6: reserve - 40_000n } }),
    );
    expect(result.blocking?.code).toBe('INSUFFICIENT_COLLATERAL');
    // Nothing is deposited, so the wallet has to carry the whole reservation.
    expect(result.limits.depositNeededE6).toBe(reserve);
    expect(result.blocking?.message).toContain('$1.00 of that has to come from your wallet');
    expect(result.blocking?.message).toContain('which holds $0.96');
    expect(result.blocking?.message).toContain('you are short $0.04');
  });

  it('asks the wallet only for the part deposited collateral does not cover', () => {
    const result = pretradePlaceOrder(
      placeInput({ funds: { ...funds, availableE6: 500_000n, walletE6: 400_000n } }),
    );
    expect(result.blocking?.code).toBe('INSUFFICIENT_COLLATERAL');
    expect(result.limits.depositNeededE6).toBe(reserve - 500_000n);
    // The deposited $0.50 is credited, so the wallet is asked for $0.50 of the
    // $1.00 reservation. Quoting the full reserve here would overstate the ask.
    expect(result.blocking?.message).toContain('$0.50 of that has to come from your wallet');
    expect(result.blocking?.message).toContain('which holds $0.40');
    expect(result.blocking?.message).toContain('you are short $0.10');
    expect(result.blocking?.message).not.toContain('$1.00 of that has to come from your wallet');
  });

  it('does not refuse once the wallet covers the deposit exactly', () => {
    const result = pretradePlaceOrder(
      placeInput({ funds: { ...funds, availableE6: 0n, walletE6: reserve } }),
    );
    expect(result.blocking).toBeNull();
  });
});

describe('helpers', () => {
  it('rounds the open fee up, like Math.ceilDiv on chain', () => {
    expect(openFeeE6For(1_000_001n, market)).toBe(801n);
    expect(openFeeE6For(0n, market)).toBe(0n);
  });

  it('never reports negative capacity', () => {
    const over = capacityRemainingE6(global, market, { longOiE6: 9_000_000n, shortOiE6: 0n }, true);
    expect(over).toBe(0n);
  });

  it('sizes a max collateral that still leaves room for the fee', () => {
    const max = maxCollateralE6(1_001_600n, 2, market);
    const fee = openFeeE6For(max * 2n, market);
    expect(max + fee).toBeLessThanOrEqual(1_001_600n);
  });

  it('floors collateral so the full leveraged order fits capacity', () => {
    expect(maxCollateralForCapacityE6(2_005_231n, 5)).toBe(401_046n);
    expect(maxCollateralForCapacityE6(0n, 5)).toBe(0n);
    expect(maxCollateralForCapacityE6(2_005_231n, 0)).toBe(0n);
  });
});
