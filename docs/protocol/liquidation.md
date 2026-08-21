# Liquidation

**Status:** LIVE (function deployed on chain and covered by the canonical
Foundry liquidation suite).
**Chain:** X Layer Testnet, chain id `1952`.
**Contract:** `MidnatClearingHouse` at `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d`.
**Source:** `contracts/src/MidnatClearingHouse.sol`,
`contracts/test/Liquidation.t.sol`.

Liquidation closes an undercollateralized position at the anchored mark. The
`liquidate` function is deployed and live on chain, and its logic is exercised
by the canonical Foundry suite (`Liquidation.t.sol` covers the long and short
boundary, funding drift into liquidation, an underwater shortfall, stale-oracle
refusal and a healthy position that must not be liquidatable). The evidence
scope for the path is the deployed function together with its passing tests. In
the current low-liquidity testnet phase, live-chain liquidation event history is
not the evidence boundary for the path.

## The maintenance-margin condition

There is one condition everywhere. A position is liquidatable when its equity at
the fresh mark, funding included, is at or below its maintenance margin:

```
equity           = collateral + pnl - funding
maintenanceMargin = ceil(sizeE6 * maintenanceMarginBps / 1e4)
liquidatable  iff  equity <= maintenanceMargin
```

`liquidate(id)` reverts `NotLiquidatable` when `equity > maintenanceMargin`. The
displayed liquidation price `liquidationPriceE8(id)` is derived from the same
condition with funding accrued to now, and it is exact within one E8 tick on the
conservative side: at the displayed price the position is liquidatable, one tick
on the safe side it is not. Because the displayed price and the executed
condition read the same stored `maintenanceMarginBps`, changing that parameter
shifts both together. Maintenance margin is bounded so that liquidation always
triggers before bankruptcy at maximum leverage: parameter validation requires
`maintenanceMarginBps * maxLeverageX < 1e4`.

## Who can call it

Liquidation is permissionless. Any address may call `liquidate(id)`; the tests
liquidate from an unrelated account. The liquidator receives no tokens: the
liquidation fee `ceil(sizeE6 * liqFeeBps / 1e4)` is LP revenue and goes to the
vault, and it is charged only out of a positive residual, so it is waived when
the position is underwater and never becomes vault debt.

## The freshness requirement on the mark

`liquidate` reads `_freshMark`, the same anchored-price law used by opens and
closes: non-zero price, confidence within `maxConfidenceBps`, age within
`maxPriceAgeSec`, and no future timestamp beyond 60 seconds of clock skew. A
stale or missing anchor refuses liquidation exactly as it refuses opens and
closes (`StalePrice`). The protocol chooses correctness over liveness: it will
not liquidate a position on an unknowable price. See
[the mark section in clearing-house.md](./clearing-house.md).

## Settlement at the mark, no liquidation spread

Liquidation settles at the pure anchored mark. Unlike the close path, it applies
no spread and no size impact:

```
pnl      = dir * (units * mark / 1e8 - size)   # floored long, ceiled short
funding  = position's share of the funding index delta
equity   = collateral + pnl - funding
liqFee   = ceil(size * liqFeeBps / 1e4)
residual = equity - liqFee
payout   = max(residual, 0)
```

The residual returns to the trader's free balance; the collateral minus that
payout accrues to the vault. If equity is negative the payout clamps to zero and
the deficit is emitted as `ShortfallAbsorbed`, so a shortfall is always explicit
and never silent. As on the close path, the payout is settled with the vault
before the balance is credited, and any amount the vault has no cash for becomes
a senior deferred claim rather than a haircut. See [vault.md](./vault.md).

Funding can be the sole cause of liquidation. The suite includes a vector where
a 5x long at the maximum funding rate crosses the maintenance boundary purely
from accrued funding at a fixed mark, confirming the integer boundary lands
exactly where the math says.

Liquidation emits `FundingSettled`, `ShortfallAbsorbed` (when applicable) and
`PositionLiquidated`. The liquidation event carries the keeper address, the
mark, pnl, funding, liquidation fee and the full economic payout.

## Related

- [clearing-house.md](./clearing-house.md): margin, leverage and the mark law.
- [funding.md](./funding.md): funding drift into liquidation.
- [vault.md](./vault.md): shortfall absorption and deferred claims.
- [risk-parameters.md](./risk-parameters.md): maintenance margin and fees.
