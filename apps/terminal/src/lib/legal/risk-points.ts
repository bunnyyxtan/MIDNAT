/**
 * The four things a first-time trader has to understand before an economic
 * action (directive sections 26, 29, 41).
 *
 * One source, two readers: the acknowledgement screen and the Risk Disclosure
 * page. They can never drift into saying different things, and neither can
 * describe a mechanism the protocol does not have. Every line below maps to
 * something real in MIDNAT: synthetic reference pricing, maintenance margin
 * and liquidation, funding, wallet-signed authorization, vault liquidity with
 * deferred claims, and a testnet deployment.
 */

export interface RiskPoint {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}

export const RISK_KEY_POINTS: readonly RiskPoint[] = [
  {
    id: 'synthetic',
    title: 'Synthetic exposure, not ownership',
    body: 'A MIDNAT position tracks a reference price for an equity. You do not own the share, and you receive no dividends, voting rights or settlement in the underlying.',
  },
  {
    id: 'leverage',
    title: 'Leverage can end a position early',
    body: 'Collateral backs a larger position, so a move against you consumes it faster than the price moves. When equity falls to the maintenance requirement the position is liquidated by protocol rules, and funding accrues while it is open.',
  },
  {
    id: 'authorization',
    title: 'You authorize every action',
    body: 'MIDNAT never moves funds for you. Each trade, deposit, withdrawal and claim is a transaction you review and sign in your own wallet. MIDNAT Intelligence explains context; it is not financial advice and it decides nothing.',
  },
  {
    id: 'limits',
    title: 'Testnet, and the limits of the protocol',
    body: 'MIDNAT runs on X Layer Testnet with test collateral that has no monetary value. Payouts depend on vault liquidity and can be recorded as a deferred claim, and contracts, keepers and price feeds can fail, pause or be upgraded.',
  },
];
