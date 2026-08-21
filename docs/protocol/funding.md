# Funding

**Status:** LIVE (running on X Layer Testnet now).
**Chain:** X Layer Testnet, chain id `1952`.
**Contract:** `MidnatClearingHouse` at `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d`.
**Source:** `contracts/src/MidnatClearingHouse.sol`.

Funding transfers value between the two sides of a market over time. Longs pay a
positive rate, shorts receive the same per-notional rate, and the vault is the
counterparty of last resort for any long/short imbalance. Funding settles
position by position at close or liquidation, never as a periodic sweep.

## The per-symbol cumulative index

Each symbol carries one cumulative funding index,
`cumFundingMilliBpsSec`, held in the `SymbolAgg` struct. Its units are
milli-basis-point-seconds on a per-hour rate basis. Accrual advances the index
by the posted rate times elapsed seconds:

```solidity
if (nowTs > a.lastFundingAccrualAt) {
    a.cumFundingMilliBpsSec +=
        int256(a.fundingRateMilliBpsPerHour) * int256(uint256(nowTs - a.lastFundingAccrualAt));
    a.lastFundingAccrualAt = nowTs;
}
```

A position stores the index value at the moment it opened
(`entryFundingMilliBpsSec`). The delta between the current index and the entry
value is what the position owes or receives.

The divisor that converts an index delta to money is
`FUNDING_DIVISOR = 36_000_000_000`, which is `3600 * 1e4 * 1e3`: one hour in
seconds, times the basis-point scale, times the milli scale. This is why the
index basis is milli-bps-seconds per-hour-rate.

Views: `pendingCumFundingMilliBpsSec(symbolKey)` returns the index including
accrual up to the current block, and `fundingOwedE6(id)` returns what an open
position owes right now (positive means the position pays).

## Keeper-posted rates in milli-bps per hour

The rate is not computed on-chain. The funding keeper posts a rate with
`setFundingRate(symbolKey, rateMilliBpsPerHour)`, in milli-basis-points per hour,
positive meaning longs pay. The rate is computed off-chain per the economic
model's carry-plus-skew-plus-divergence formula (a constant carry term, an
open-interest skew term scaled by regime, and a divergence premium). The
contract stores only the resulting clamped rate; it does not reproduce the
formula. Only the funding keeper or the owner may call `setFundingRate`
(`NotAuthorized` otherwise), and the market must be listed.

On the deployment the funding keeper is
`0x0A8E72BFF3b6f5Fd8805753a28F3e2675772a415` (see
[risk-parameters.md](./risk-parameters.md)).

## The clamp

The posted rate is clamped on-chain to the model's hard bound before it is
stored:

```solidity
int64 public constant MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR = 1250;
if (rate > MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR) rate = MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR;
if (rate < -MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR) rate = -MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR;
```

1250 milli-bps per hour is 1.25 bps per hour, that is 0.0125% per hour. The clamp
is symmetric, so keeper trust is bounded to ±0.0125% per hour regardless of what
the keeper posts. `setFundingRate` accrues the symbol to now at the old rate
before applying the new one, and emits `FundingRateUpdated`.

## pokeFunding is permissionless

`pokeFunding(symbolKey)` advances a symbol's accrual to the current block at the
posted rate. It is callable by anyone; it only requires the market to be listed.
Accrual therefore never depends on keeper liveness. Every path that touches a
symbol (open, close, liquidate, setFundingRate) also accrues first, so keeper
downtime cannot block a close: the last clamped rate simply keeps running until
someone posts a new one.

## How a position settles funding

At close and at liquidation the contract computes the funding owed over the
index delta since entry:

```solidity
int256 num = dir * int256(sizeE6) * deltaCum;   // dir = +1 long, -1 short
// trader pays  -> ceil(num / FUNDING_DIVISOR)
// trader receives -> -(|num| / FUNDING_DIVISOR)  (truncated toward zero)
```

`deltaCum` is `cumFundingMilliBpsSec - entryFundingMilliBpsSec`. Rounding is
against the trader on both signs: a payment rounds up, a receipt truncates
toward zero. The funding amount then enters the equity calculation
(`equity = collateral + pnl - funding - fee`) and the result is emitted as
`FundingSettled` (positive means the trader paid, negative means the trader
received). Funding included in the equity can push a position into liquidation
on its own; see [liquidation.md](./liquidation.md).

For NAV, the vault's liability term folds the same per-symbol funding aggregate
in `netTraderPnlMinusFundingE6()`, so the vault prices unrealized funding
continuously and each position realizes its exact share at settlement. See
[vault.md](./vault.md).

## Related

- [clearing-house.md](./clearing-house.md): position lifecycle and events.
- [vault.md](./vault.md): how funding enters the NAV liability.
- [liquidation.md](./liquidation.md): funding drift into liquidation.
- [risk-parameters.md](./risk-parameters.md): the funding clamp and keeper role.
