# Clearing House

**Status:** LIVE (running on X Layer Testnet now).
**Chain:** X Layer Testnet, chain id `1952`.
**Contract:** `MidnatClearingHouse` at `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d`.
**Source:** `contracts/src/MidnatClearingHouse.sol`.

The clearing house custodies trader collateral, owns every open position, and
settles profit and loss, funding and fees against the LP vault. It never holds
a fallback price. Every price it uses comes from the oracle anchor, and a stale
or missing anchor refuses the price-dependent paths rather than guessing.

Collateral on testnet is USD₮0 (`0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c`,
6 decimals). Internally the contract works in E6 money units, E8 prices, and
basis points for rates. Integer division truncates, and where truncation would
favour the trader against the vault, rounding goes against the trader by one
unit.

## What a market is

A market is one listed symbol with its own risk parameters. The five markets on
the deployment are AAPL, GOOGL, NVDA, TSLA and HOOD. A market is identified by
`symbolKey = keccak256(bytes(symbol))` and holds a `MarketParams` struct
(leverage ceiling, maintenance margin, fees, spread and impact, open interest
factors, confidence and age bounds). The full parameter set is in
[risk-parameters.md](./risk-parameters.md).

Only the owner lists a market with `listMarket(symbol, params)`. The symbol must
be 1 to 32 bytes, must not already be listed, and its parameters must pass
`_validateParams` (bounds in [risk-parameters.md](./risk-parameters.md)). Listing
sets the market to `MODE_NORMAL`, records the symbol key, initializes the funding
accrual timestamp, and emits `MarketListed`. Only the owner edits parameters
later with `setMarketParams`, which emits `MarketParamsSet`.

A market has a mode: `MODE_NORMAL` (0), `MODE_CLOSE_ONLY` (1) or `MODE_HALTED`
(2). There is also a global mode covering all markets. Opens require both the
global mode and the market mode to be `MODE_NORMAL`. Closes are allowed in
`CLOSE_ONLY`. A halt at either level blocks deposit, withdraw, open, close and
liquidate. The owner or the risk keeper set modes (`setMarketMode`,
`setGlobalMode`).

## Collateral custody

Traders deposit and withdraw the collateral token directly.

- `deposit(amountTokens)` credits the actual received amount, converted once to
  E6. For a token with more than 6 decimals, non-representable dust is refused.
- `withdraw(amountE6)` returns free (non-position) balance. It is allowed in
  `CLOSE_ONLY` and blocked only by a global halt.

Free balance per trader is `availableE6`. Collateral locked in open positions is
tracked separately in `totalPositionCollateralE6`. The reconciliation view
`custodyLedgerE6()` returns the sum, and the token balance of the contract must
equal it exactly.

## How a position opens

`openPosition(symbolKey, isLong, collateralE6, sizeE6, priceBoundE8, deadline)`
executes in this order. Each check below is the exact ordered revert of the open
path in `openPosition`:

| Order | Condition | Revert |
| --- | --- | --- |
| 1 | `block.timestamp > deadline` | `Expired` |
| 2 | market not listed | `NotListed` |
| 3 | global mode or market mode is `MODE_HALTED` | `Halted` |
| 4 | global mode or market mode not `MODE_NORMAL` | `OpenNotAllowed` |
| 5 | `collateralE6 < minCollateralE6` | `BelowMinCollateral` |
| 6 | `sizeE6 < minSizeE6` | `BelowMinSize` |
| 7 | `sizeE6 < collateralE6` (leverage below 1x) | `LeverageTooLow` |
| 8 | `sizeE6 > collateralE6 * maxLeverageX` | `LeverageTooHigh` |
| 9 | `totalOiE6 + sizeE6 > NAV * globalOiFactorBps / 1e4` | `CapacityExceeded(0)` |
| 10 | market OI plus size over the market cap | `CapacityExceeded(1)` |
| 11 | side OI plus size over the side cap | `CapacityExceeded(2)` |
| 12 | exec price worse than `priceBoundE8` | `SlippageExceeded` |
| 13 | computed units round to zero | `ZeroUnits` |
| 14 | `collateralE6 + openFee` exceeds free balance | `InsufficientAvailable` |

Funding accrues (`_accrueFunding`) before the capacity checks. Capacity is
derived from live vault NAV, so zero NAV means zero capacity. The mark read at
step 12 also enforces the freshness law below, so a stale anchor reverts there.
See [funding.md](./funding.md) and [risk-parameters.md](./risk-parameters.md).

The execution price is deterministic. It is the fresh anchored mark plus base
spread plus a linear size impact against the market OI capacity, with the impact
capped at `impactMaxBps`. A long open buys and rounds up, a short open sells and
rounds down, both against the trader. `priceBoundE8` is the trader's own slippage
defense (upper bound for longs, lower bound for shorts).

Units are fixed once at open: `LONG floor(size * 1e8 / exec)`,
`SHORT ceil(size * 1e8 / exec)`. The open fee is
`ceil(sizeE6 * openFeeBps / 1e4)` and transfers to the vault immediately as LP
revenue. `quoteExec(symbolKey, isLong, increase, sizeE6)` reproduces the same
mark and exec price for previews.

## Resting limit orders

Alongside the immediate `openPosition` path, the clearing house holds resting
limit orders itself. `placeLimitOrder` is a distinct entry point with its own
ordered reverts, not a variant of `openPosition`. An order has one lifecycle:

```
RESTING -> FILLED       (executed at full fill)
RESTING -> CANCELLED    (owner cancels)
RESTING -> EXPIRED      (past its expiry, retired)
```

Placement reserves collateral plus the open fee quoted at placement time, the
same arithmetic `openPosition` debits, and holds it in the trader's Trading
Account against that order. Placement deliberately does **not** check capacity,
oracle freshness, oracle confidence or the execution price: an order exists to
wait for conditions that are false today, so reserving future exposure capacity
at placement would defeat the feature. A trader resting an order is queuing for
the venue, market and directional exposure capacity that funding and settlement
will create, not claiming it now.

Every condition placement skips is re-evaluated at fill time. Execution is
permissionless through `executeLimitOrder`, and the executor supplies no trusted
price: the contract reads the fresh anchored mark itself and re-checks listing,
market and global mode, the reference and its confidence and age, leverage,
capacity, risk, margin, fee and the order's own limit trigger before it fills.
An order fills only in full; there are no partial fills. `limitOrderFillable`
lets any reader ask the contract whether an order would execute right now rather
than leaving the interface to guess. This is not a central limit order book: it
is per-order reserved custody with permissionless, fully-revalidated execution.
`expireLimitOrder` retires an order past its expiry and releases its reservation;
until then an expired order's collateral stays reserved, which is why the
executor loop matters as much for expiry as for fills.

## The fresh anchored mark law

Every price-dependent path reads `_freshMark`, which calls
`anchor.latestFor(symbol)` on the oracle anchor and enforces four conditions:

- price is non-zero, else `ZeroPrice`;
- `confidenceBps <= maxConfidenceBps`, else `BadConfidence`;
- `timestamp + maxPriceAgeSec >= block.timestamp`, else `StalePrice`;
- `timestamp <= block.timestamp + 60` (clock skew), else `StalePrice`.

An open reverts when the anchored mark is older than the market's
`maxPriceAgeSec` because the third condition fails: the report timestamp plus the
market's maximum age is behind the current block time, so the contract treats the
price as unknowable and refuses to open on it. The mark must be a freshly
anchored, signer-verified report: the anchor (`MidnatOracleAnchor`,
`0xBFC74097D7A356410281e281223D30d362fBdA23`) only stores reports carrying a
2-of-3 threshold of signatures from its registered signer set over an EIP-712
domain. Anyone can post, but only reports meeting the threshold are accepted,
and each report is stored per symbol with the
block timestamp it was anchored at. The clearing house has no other price source:
correctness is chosen over liveness, so a stale anchor refuses opens, closes and
liquidations alike rather than pricing off an old number. The same law gates
liquidation, see [liquidation.md](./liquidation.md).

## How a position closes and settles

`closePosition(id, priceBoundE8, deadline)` requires the caller to own the
position and the position to be open. It reverts `Expired`, `PositionNotOpen`,
`NotPositionOwner`, `Halted` and `SlippageExceeded` as applicable. Close is
allowed in `CLOSE_ONLY`.

Close impact denominates against current market open interest (own size
included), not NAV, so closing never depends on another symbol's oracle
freshness. Settlement is:

```
pnl      = dir * (units * price / 1e8 - size)   # floored long, ceiled short
funding  = position's share of the cumulative funding index delta
closeFee = ceil(size * closeFeeBps / 1e4)
equity   = collateral + pnl - funding - closeFee
payout   = max(equity, 0)
```

A negative equity is a shortfall the vault absorbs, reported by
`ShortfallAbsorbed`. The payout is settled with the vault before the trader's
free balance is credited: a balance is booked only once the tokens backing it
have arrived. Anything the vault has no cash for becomes a senior deferred
claim, not a loss (see [vault.md](./vault.md)). Close emits `FundingSettled`,
`ShortfallAbsorbed` when applicable, `VaultSettlement`, `PayoutDeferred` when
applicable, and `PositionClosed`.

## Margin and leverage

Leverage at open is bounded on both sides: `sizeE6` must be at least
`collateralE6` (1x floor) and at most `collateralE6 * maxLeverageX`. Maintenance
margin is `ceil(sizeE6 * maintenanceMarginBps / 1e4)`. Parameter validation
requires `maintenanceMarginBps * maxLeverageX < 1e4`, so liquidation always
triggers before bankruptcy at maximum leverage. The liquidation condition and
the displayed liquidation price are in [liquidation.md](./liquidation.md).

## Fees

| Fee | Formula | Destination |
| --- | --- | --- |
| Open | `ceil(sizeE6 * openFeeBps / 1e4)` | vault (LP revenue) |
| Close | `ceil(sizeE6 * closeFeeBps / 1e4)` | vault (LP revenue) |
| Liquidation | `ceil(sizeE6 * liqFeeBps / 1e4)` | vault (LP revenue) |

The liquidation fee is charged only out of a positive residual and is waived
when a position is underwater, so it never becomes vault debt. No fee is paid to
the liquidation caller.

## Event set

The clearing house emits the following events (defined in
`MidnatClearingHouse.sol`):

| Event | Emitted when |
| --- | --- |
| `Deposited` | trader deposits collateral |
| `Withdrawn` | trader withdraws free balance |
| `PositionOpened` | a position opens |
| `PositionClosed` | a position closes |
| `PositionLiquidated` | a position is liquidated |
| `FundingSettled` | funding is realized at close or liquidation |
| `ShortfallAbsorbed` | the vault absorbs a loss beyond collateral |
| `VaultSettlement` | net settlement flow for one position |
| `PayoutDeferred` | the vault had no cash, a senior claim is created |
| `PayoutClaimed` | a deferred claim is collected once cash returns |
| `FundingRateUpdated` | the funding keeper posts a rate |
| `MarketListed` | a market is listed |
| `MarketParamsSet` | market parameters change |
| `MarketModeSet` | a market mode changes |
| `GlobalModeSet` | the global mode changes |
| `GlobalRiskParamsSet` | global risk parameters change |
| `RiskKeeperSet` | the risk keeper address changes |
| `FundingKeeperSet` | the funding keeper address changes |

`PositionOpened` carries id, trader, symbolKey, symbol, side, size, collateral,
mark, exec, units and open fee. `PositionClosed` and `PositionLiquidated` carry
the full economic payout even when part of it was deferred, so an indexer must
apply both the close (or liquidation) event and any `PayoutDeferred` event to
reconstruct the trader's actual credited balance.

## Related

- [vault.md](./vault.md): the LP vault, NAV, deferred claims.
- [funding.md](./funding.md): the cumulative funding index.
- [liquidation.md](./liquidation.md): the maintenance-margin path.
- [risk-parameters.md](./risk-parameters.md): every deployed risk parameter.
