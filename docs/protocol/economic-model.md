# MIDNAT Economic Model

**Status:** SPECIFICATION. Normative for the economic layer.
**Chain:** X Layer Testnet (chain id `1952`).
**Last revised:** 2026-08-16.

This document is the single shared economic specification for Midnat. The
contract, the backend, the frontend, the scenario engine and the liquidation
keeper must all implement *these* equations, not their own. Where an
implementation disagrees with this document, the implementation is wrong.

Testnet assets carry no monetary value. The mechanics described here are
nevertheless real: real custody, real settlement, real solvency constraints.
"It's only testnet" is never a licence to approximate.

---

## 1. Truth law

Every user-visible financial number has a real source: settled on-chain state,
a live external reference, or a count of genuinely recorded activity.

1. If the real value is zero, show **zero**.
2. If there is no source, show **UNAVAILABLE** and say why.
3. Never invent activity. No seeded TVL, APR, open interest, volume, trade
   counts or LP counts, not as a placeholder, not as a demo aid.

A small real pool is a stronger claim than a large invented one. An empty state
is an acceptable product state; a fabricated one never is.

### 1.1 Runtime modes

`MIDNAT_RUNTIME` selects enforcement strictness (see `src/lib/runtime.ts`).

| Mode | Meaning |
| --- | --- |
| `production-testnet` | Public, judged surface. A fabricated value is a fault, not a warning. |
| `development` | Same code paths and same truth surfaces; violations log loudly but do not halt boot. |

There is deliberately no mode that permits invented numbers. The absence of a
"demo" mode is the point.

---

## 2. Authority model

### 2.1 Chain is canonical

The chain is authoritative for **collateral, LP capital, positions, and
settlement**. The database is a *read-model cache* and nothing more.

The binding test: **the database can be wiped and rebuilt by replaying events
from each contract's deployment block, with no loss of economic state.** Any
value that cannot survive that replay does not belong in the economic layer.

This is why `deploymentBlock` is a mandatory field in the contract registry
(`src/lib/contracts.ts`). An address without a deployment block is not
replayable and therefore not deployable.

### 2.2 The server is not god

Contracts enforce hard ceilings independently of the backend. Offchain policy
may only ever **tighten** what the contract already permits.

| Limit | Contract enforces | Server may |
| --- | --- | --- |
| Max leverage | Absolute ceiling per market tier | Lower it (regime, staleness, divergence) |
| Max open interest | Absolute cap from vault capital | Lower it |
| Min collateral | Absolute floor | Raise it |
| Liquidation | Anyone may call when equity ≤ maintenance | Not suppress it |

If the backend goes offline, the protocol must remain solvent and positions
must remain liquidatable. A keeper outage is a liveness problem, never a
solvency one.

### 2.3 Oracle authority

Price enters the system through `MidnatOracleAnchor`, deployed at
`0xBFC74097D7A356410281e281223D30d362fBdA23`. It is a threshold signer registry plus a
per-symbol latest signed price. It holds no value and must never be given
custody.

Settlement reads price from the anchor, subject to a **staleness bound**: if
the anchored price for a symbol is older than `maxPriceAge`, the contract
refuses to open positions and refuses to liquidate. It does *not* fall back to
a stale print, and it does *not* fall back to a simulated one.

---

## 3. Numeric conventions

No floating point anywhere in money math, not in Solidity, not in TypeScript,
not in the frontend. Float arithmetic is permitted only for presentation
formatting after a value has been fixed.

| Quantity | Type | Scale | Note |
| --- | --- | --- | --- |
| Price | `uint256` / `bigint` | `1e8` | `priceE8`, matching the existing oracle anchor |
| Money | `int256` / `bigint` | `1e6` | micro-units of the collateral token; signed, because PnL and equity go negative |
| Rate / ratio | `int256` | `1e4` (bps) | funding rates, margin fractions |

**Rounding is normative.** Every division truncates toward zero. Where
truncation would favour the trader against the vault, the contract rounds
against the trader by one unit. The vault must never lose value to rounding;
across many positions, systematically favourable rounding is a drain.

`COLLATERAL_DECIMALS` is a property of the deployed token, converted to the
`1e6` internal unit exactly once at the custody boundary (deposit/withdraw).
Internal accounting never carries mixed scales.

---

## 4. The one PnL specification

A position is fully described at open by:

- `entryPriceE8`: execution price, `1e8`
- `sizeE6`: notional at entry, `1e6`, fixed for the life of the position
- `collateralE6`: posted margin, `1e6`
- `direction`: `+1` for LONG, `-1` for SHORT

### 4.1 Unrealised PnL

```
pnlE6 = direction * sizeE6 * (markPriceE8 - entryPriceE8) / entryPriceE8
```

This is the only PnL equation in the protocol. It is used by the contract for
settlement, by the backend for display, by the frontend for previews, by the
scenario engine for what-ifs, and by the liquidation check. Notional is fixed
at entry, so PnL is linear in price and the equation inverts cleanly for
liquidation (§6).

### 4.2 Position equity

```
equityE6 = collateralE6 + pnlE6 - fundingOwedE6 - feesE6
```

Equity is the single quantity that determines solvency. It is what the trader
would receive on close, and what liquidation is measured against.

### 4.3 Realised PnL on close

```
realisedE6 = direction * sizeE6 * (exitPriceE8 - entryPriceE8) / entryPriceE8
payoutE6   = max(0, collateralE6 + realisedE6 - fundingOwedE6 - feesE6)
```

`payoutE6` is clamped at zero: a trader can lose their collateral but can never
owe the protocol. The shortfall when equity goes negative is a vault loss and
must be accounted as one (§7.3), not silently discarded.

---

## 5. Funding

### 5.1 Funding has a counterparty

The current offchain engine deducts funding from a position and credits it to
**nobody**: money leaves the trader and ceases to exist. That is not a funding
mechanism; it is a leak. In the economic layer, funding is a transfer and must
sum to zero:

```
Σ funding paid  ==  Σ funding received
```

Flow, per accrual period:

1. The dominant side pays the minority side, pro rata by notional.
2. Where open interest is imbalanced, the notional that cannot be matched
   trades against the **vault**, which is the counterparty of last resort.
3. The residual after integer division is credited to the vault, never minted.

### 5.2 Rate

The existing rate model is retained and is sound: a constant carry term, an
open-interest skew term scaled by regime, and a divergence premium, clamped to
±0.0125%/h. What changes is only that its output now moves real value between
real balances.

```
fundingOwedE6 += sizeE6 * rateBps * elapsedSeconds / (3600 * 1e4) * direction
```

Accrual is **anchored, not sampled**: each position carries a
`fundingAccruedAt` timestamp that advances even on a zero delta, so no period is
ever charged twice and none is skipped. This property already exists in the
keeper and must be preserved in the contract.

---

## 6. Liquidation

### 6.1 One condition

```
equityE6 <= maintenanceMarginE6
maintenanceMarginE6 = sizeE6 * maintenanceMarginBps / 1e4
```

Liquidation is defined on **equity**, not on a precomputed price. The price is
derived from the condition, never the other way around.

### 6.2 Derived liquidation price

Setting `equity == maintenanceMargin` and solving §4.1 for price:

```
liqPriceE8 = entryPriceE8 * ( 1e4*sizeE6
                            + direction*1e4*(maintenanceMarginE6 + fundingOwedE6 + feesE6 - collateralE6) )
             / (1e4 * sizeE6)
```

equivalently, in exact rational form:

```
liqPrice = entry * ( 1 + direction * (maintenanceMargin + fundingOwed + fees - collateral) / size )
```

The displayed liquidation price **must** be produced by this equation, evaluated
with current `fundingOwed`. A liquidation price that ignores accrued funding
drifts away from the real trigger and is a lie that grows over time.

### 6.3 The shortcut this replaced (RESOLVED)

Server (`src/lib/risk.ts`) and client (`src/lib/format.ts`) each used to carry
their own copy of a leverage-only approximation with a hardcoded buffer
constant. It agreed with itself, so nothing looked inconsistent, but it baked
maintenance margin in as a fraction of *initial margin*, ignored accrued
funding entirely, never read the deployed per-tier requirement, and existed in
two packages at once.

It is **deleted**. There is now exactly one implementation of §6.2,
`@midnat/protocol-math`, and every surface calls it: order ticket, order
intelligence fact pack, positions API, portfolio, Ask MIDNAT, Scenario Engine,
the liquidation keeper and the on-chain mirror. The constant is gone from the
codebase; no surface may reintroduce a local approximation.

The change moved real numbers. At 20× on an ELEVATED-tier market the true
distance to liquidation is **3.75%**, where the shortcut displayed 4.50%. It
had been telling traders they had more room than the protocol grants.

### 6.4 Permissionless

Any address may call `liquidate(positionId)`. The contract independently
verifies the condition against a fresh anchored price. It does not trust the
caller, and it does not require the caller to be the Midnat keeper. The keeper
is an optimisation for liveness, not a permission.

---

## 7. Vault

### 7.1 NAV includes trader liability

```
navE6 = custodiedAssetsE6 - Σ traderEquityE6
```

Custodied assets alone are not NAV. A vault holding 100k while owing 40k of
trader equity is worth 60k, and quoting the 100k would overstate LP claims and
let a departing LP redeem value that belongs to open traders.

```
sharePriceE6 = navE6 * 1e6 / totalShares        (totalShares > 0)
```

### 7.2 Deposits and withdrawals

```
sharesMinted   = depositE6 * totalShares / navE6      (first deposit: 1:1)
assetsReturned = shares * navE6 / totalShares
```

Withdrawal is blocked when it would take NAV below the capital required to back
open interest (§8). LPs cannot exit into trader exposure; that is the mechanism
by which a perp vault becomes insolvent.

ERC-4626 is **optional**. It is a convenience interface, not a requirement, and
it must not be adopted at the cost of the trader-liability term in §7.1. A
4626 vault whose `totalAssets()` ignores trader liability is wrong regardless of
how standard it looks.

### 7.3 Loss absorption

When a position's equity goes negative before liquidation completes (a gap
through the liquidation price), the shortfall is a realised vault loss. It
reduces NAV and therefore share price. It is recorded as an explicit
`ShortfallAbsorbed` event so that reconciliation can prove where the value went.

Bad debt is never hidden by minting shares, never socialised silently, and
never rounded away.

### 7.4 APR

APR is **realised only**:

```
apr7d = (sharePrice_now / sharePrice_7d_ago - 1) * (365/7) * 100
```

It is `null` until a full 7-day window of real share-price history exists. It is
never a projection, never annualised from a funding rate, and never seeded from
a baseline. This is why the vault currently reports `UNAVAILABLE` rather than a
number.

---

## 8. Risk capacity is derived from capital

Capacity is a function of real deployed capital, never a constant.

```
maxTotalOiE6   = navE6 * globalOiFactorBps / 1e4
maxMarketOiE6  = navE6 * marketOiFactorBps[tier] / 1e4
```

With `nav == 0`, capacity is `0` and no position can be opened. That is the
correct behaviour for an unfunded protocol, and it is why capacity is reported
as `UNAVAILABLE` today rather than as `5,000,000`.

The offchain risk policy (regime tiers, staleness multipliers, divergence
gating) continues to operate *on top of* this, and may only tighten it (§2.2).

---

## 9. Contract graph

Deliberately minimal. Three contracts, one of which already exists.

| Contract | Holds value | Authoritative for |
| --- | --- | --- |
| `MidnatOracleAnchor` (deployed) | No | Signed prices |
| `MidnatVault` | Yes | LP capital, shares, NAV |
| `MidnatClearingHouse` | Yes | Trader collateral, positions, settlement, liquidation |

**Decision: trader collateral custody lives inside `MidnatClearingHouse`, not in
a separate collateral manager.** Collateral and position state mutate together
on every open, close, funding accrual and liquidation. Splitting them across a
contract boundary would add cross-contract calls and a reentrancy surface on the
protocol's hottest path, in exchange for a modularity nobody needs at three
contracts. Fewer trust boundaries is the safer trade.

The vault and clearing house are separate because their *capital* is separate:
LP capital and trader margin have different owners, different withdrawal rules
and different loss priority. Merging them would make it impossible to prove that
an LP redemption did not consume trader margin.

### 9.1 Events (the indexer contract)

Every economic mutation emits an event carrying the full post-state needed to
rebuild the read model:

```
Deposited(trader, amountE6, newBalanceE6)
Withdrawn(trader, amountE6, newBalanceE6)
PositionOpened(id, trader, symbol, direction, sizeE6, collateralE6, entryPriceE8)
PositionClosed(id, exitPriceE8, realisedE6, fundingPaidE6, payoutE6)
PositionLiquidated(id, markPriceE8, equityE6, shortfallE6)
FundingSettled(symbol, rateBps, longPaidE6, shortPaidE6, vaultDeltaE6)
VaultDeposited(lp, assetsE6, sharesMinted, navAfterE6)
VaultWithdrawn(lp, shares, assetsE6, navAfterE6)
ShortfallAbsorbed(positionId, amountE6, navAfterE6)
```

Reconciliation runs continuously and asserts:

```
custodiedAssets == Σ traderCollateral + vaultAssets
nav             == custodiedAssets - Σ traderEquity
Σ fundingPaid   == Σ fundingReceived
```

A reconciliation failure is a **halt condition**, not a log line. The protocol
stops accepting new exposure until the discrepancy is explained.

> X Layer Testnet caps `eth_getLogs` at **100 blocks** per query. The indexer
> must window every log read; an unwindowed backfill from the deployment block
> will silently return nothing.

---

## 10. Collateral token

Midnat's collateral asset is **USD₮0** at
**`0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c`**, committed 2026-08-17.

The **contract address is the canonical asset identity.** Symbols are display
strings: three separate contracts on this chain answer `symbol()` with a
USD-stablecoin ticker, and two of them cannot be used. The asset is never
aliased to USDC, USDG or USDT.

Note the symbol is `USD₮0`, the U+20AE TUGRIK SIGN, not an ASCII `T`. The two
spellings are different byte sequences, and only the U+20AE form names a real
contract.

Verified by direct `eth_call` against chain `1952` on 2026-08-17, reading
deployed bytecode rather than a docs page:

| Token | Address | Symbol | Decimals | Usable as collateral |
| --- | --- | --- | --- | --- |
| **USD₮0 (committed)** | `0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c` | `USD₮0` | 6 | **Yes**: faucet-dispensable, ~9.95M held by the faucet |
| Global Dollar | `0xA78E2baaBaf5c4f36b7Fc394725Deb68D332EeC1` | `USDG` | 6 | Functional, not chosen |
| USD Coin | `0x74b7f16337b8972027f6196a17a631ac6de26d22` | `USDC` | 6 | **No**: `totalSupply()` is 0 and the faucet holds none, so no account can obtain any |

**Behaviour verified, not assumed.** USD₮0 is an EIP-1967 proxy (1528 bytes)
over implementation `0x73406f06efcbfabd8437196abd8a213b26452510`, which carries
all seven ERC-20 selectors. `name`, `symbol`, `decimals`, `totalSupply` and
`balanceOf` read correctly; `approve` and `transfer` return `true`;
`transferFrom` is dispatched and enforces allowances, reverting
`ERC20InsufficientAllowance(spender, 0, 1000000)`. A transfer from an empty
account reverts `ERC20InsufficientBalance`, and a transfer to `address(0)`
reverts `ERC20InvalidReceiver`, following OpenZeppelin v5 semantics throughout.

**Positive path executed on chain 2026-08-17.** With both proof wallets funded
(10.000000 USD₮0 each), `transfer`, `approve` and `transferFrom` were run for
real rather than simulated: 3 units total, 1 unit being 0.000001 USD₮0. All
three mined successfully and reconciled exactly: the LP wallet fell by 3 units,
the trader wallet rose by 3, the sum was conserved, and the allowance
decremented from 3 to 1 after a 2-unit pull, confirming that **finite**
allowances are debited correctly (the `MaxUint256` infinite-approval case was
not exercised). This is a token-level result: no vault or clearing-house
contract exists or was exercised, so it does not verify a deposit or settlement
flow. Transaction hashes and the full reconciliation table are recorded in
§F.1 of `MIDNAT-PRODUCTION-TESTNET-PERP-REPORT.md`. Earlier revisions of this
paragraph stated the path as pending because the public RPC rejects
`eth_simulateV1` and the token's namespaced storage layout defeats state
overrides; that limitation was real, and funding made it moot.

**Correction to earlier revisions of this document.** Previous versions stated
that the collateral token was not committed, that `COLLATERAL_TOKEN = null`, and
that the ASCII name "USDT0" backed nothing on X Layer Testnet. That conclusion
was drawn from the wrong evidence: it checked two addresses that are both dead
ends and never checked what the faucet actually holds and dispenses. The real
asset existed the whole time. The two candidates those revisions named are
withdrawn: USDC has zero supply, and `0xFFC95faa…1892` is **Arbitrum Sepolia's**
USDG, whose same-address bytecode on chain 1952 reverts on `totalSupply()` and
`balanceOf()`; it was never "PaxosToken USD (18dp), verified". X Layer
**mainnet** USDG (`0x4ae4…2dc8`) likewise has **no code** on testnet.

**What committing the asset does and does not mean.** It fixes *which* asset the
economic layer will custody. It does not assert that custody exists: the vault
and clearing house are still undeployed, so nothing is custodied today and no
settlement guarantee is implied.

---

## 11. Deliberately out of scope

- **Order book / depth.** Execution stays quote-based: spread plus linear size
  impact against the OI cap. It is honest about being a quote.
- **Cross-margin.** Positions are isolated. Cross-margin makes liquidation a
  portfolio optimisation problem and is not justified here.
- **Partial close.** Full close only, matching current behaviour, until the
  economic core is proven.
- **Governance, fee switch, insurance fund.** No token, no treasury, no
  upgradeable proxies. Immutable contracts and a small graph are the security
  model.

---

## 12. Conformance checklist

An implementation conforms when every box holds:

- [ ] All money math is integer; no `number` arithmetic on money in TS, no float in Solidity.
- [ ] PnL is computed by §4.1 in every consumer, from one shared module.
- [ ] Liquidation is evaluated on equity (§6.1) and the displayed price comes from §6.2 including funding.
- [ ] Funding sums to zero across traders and vault every period.
- [ ] Vault NAV subtracts trader equity (§7.1).
- [ ] Capacity is derived from NAV (§8) and is zero when NAV is zero.
- [ ] Contract ceilings hold with the backend switched off.
- [ ] The read model rebuilds from the deployment block with identical state.
- [ ] Reconciliation identities (§9.1) hold, and failure halts new exposure.
- [ ] No user-visible number lacks a source; the no-fake-data gate passes.

---

## 13. Amendments from the P1 contracts

The contracts in `contracts/src` are the first implementation of this model.
Where implementation forced a decision the model left open, or contradicted it,
the decision is recorded here rather than left as an undocumented divergence.
Every clause below is enforced by a test in `contracts/test`.

### 13.1 Fee destination is LP revenue

The model priced fees but never said where they go. **Open, close and
liquidation fees are transferred to the vault**, in full, at settlement. They
are LP revenue, not protocol revenue: there is no treasury, no fee switch and no
recipient address to compromise (§11). Fees therefore raise NAV and show up in
realised APR (§7.4) rather than in a separate accrual.

One exception, stated precisely in §13.8: a liquidation fee is charged only out
of a positive residual. An underwater estate pays no liquidation fee, because a
fee that manufactures bad debt would make LPs pay for their own liquidations.

### 13.2 Execution price and the impact denominator

Execution is quote-based (§11), and the quote is:

```
execE8 = markE8 * (1 ± (baseSpreadBps + impactBps)) / 1e4
impactBps = min(impactMaxBps, impactScaleBps * sizeE6 / denomE6)
```

The **denominator differs by direction of the trade, deliberately**:

- **Opening** denominates against market capacity (`nav * marketOiFactorBps`).
  Adding exposure should cost more as the market approaches its capital-derived
  ceiling.
- **Closing** denominates against current market open interest. Exit pricing
  must never depend on another symbol's oracle freshness or on vault NAV: a
  trader must be able to leave a market whose capacity has collapsed.

`quoteExec()` on the clearing house reproduces both paths exactly; server and
client previews must call it rather than re-deriving the quote.

### 13.3 Oracle confidence is a gate, not a display field

§2.3 bounds staleness. The contracts add a second refusal: a report whose
`confidenceBps` exceeds the market's `maxConfidenceBps` is **not a valid mark**.
Trading, liquidation and every vault share flow refuse on it exactly as they do
on a stale print. Confidence that is wide enough to matter is missing price
information, and missing price information may not be settled against.

A timestamp more than 60 seconds in the future is treated as stale, not as
fresh: forward skew cannot buy a better mark.

### 13.4 Funding: keeper-posted rate, contract-clamped, lazily accrued

The rate model of §5.2 stays offchain (it needs cross-venue inputs the chain
does not have). The keeper **posts** a rate; the contract **clamps** it to
±1250 milli-bps/hour (±0.0125%/h) and accrues it lazily per symbol on every
touch, so a keeper that goes dark for days under-accrues nothing and
double-accrues nothing. A keeper that posts a hostile rate cannot exceed the
clamp, and a keeper that posts nothing leaves the last clamped rate running.

Rounding follows §3: the payer pays `ceil`, the receiver receives `floor`, and
the one-micro residual goes to the vault. Funding is therefore zero-sum
including the dust, never zero-sum "up to rounding".

### 13.5 NAV carries a bounded dust term

Because per-position rounding is asymmetric by design (§3, §13.4), NAV may
exceed the exact real-number value by at most **one micro-unit per open
position**. This is a bound, not an estimate, and it always favours the vault.
Reconciliation must assert the identity within that bound rather than at exact
equality.

### 13.6 Mode semantics

Global mode governs the whole protocol:

| Global mode | Deposit | Withdraw | Claim | Open | Close | Liquidate |
| --- | --- | --- | --- | --- | --- | --- |
| NORMAL | yes | yes | yes | yes | yes | yes |
| CLOSE_ONLY | yes | yes | yes | **no** | yes | yes |
| HALTED | **no** | **no** | **no** | **no** | **no** | **no** |

A global `HALTED` freezes the whole surface, including withdrawals of free
balance. A halt is declared when the protocol cannot prove its own state
(reconciliation failure, §9.1); allowing exits during that window would let the
fastest actor withdraw against numbers nobody trusts.

**Per-market mode is scoped to that market's positions only.** `CLOSE_ONLY`
blocks opens in the market; `HALTED` blocks opens, closes and liquidations in
it. Custody is deliberately *not* market-scoped: deposits and withdrawals of
free balance answer to global mode alone, so halting one symbol never traps a
trader's unrelated balance. For market-scoped operations the stricter of the
two modes applies.

A halt is reported as `Halted()` on every entry point, so `OpenNotAllowed()`
means CLOSE_ONLY and nothing else, so the refusal reason is unambiguous
off-chain.

### 13.7 Stale NAV refuses share flows

`totalAssets()` reverts when any symbol **with open interest** lacks a fresh,
in-confidence mark. Every ERC-4626 path (`deposit`, `mint`, `withdraw`,
`redeem`, all four previews and all four `max*` views) therefore refuses while
the book cannot be priced.

This is the classic 4626 oracle-lag exploit closed at the root: an LP must never
be able to mint or burn shares at a price computed from a stale liability term.
A **flat book consults no oracle at all** (the liability term is skipped before
any price read), which is what makes the no-activity full-redemption gate
(§13.12) oracle-independent.

### 13.8 Two shortfall definitions, asymmetric on purpose

- **Close path.** Equity includes the close fee, so the fee is a hard debit
  against the estate and the shortfall reported is what the vault actually lost.
- **Liquidation path.** The shortfall is `−equity` *before* the liquidation fee,
  and the fee is paid only out of a positive residual. An underwater position
  never generates a liquidation fee, and the fee never becomes estate debt.

Both emit `ShortfallAbsorbed` (§7.3). The asymmetry is deliberate: a fee that
manufactures bad debt would make the vault pay for its own liquidations.

### 13.9 A payout the vault cannot fund is deferred, never haircut

§7.3 covers losses larger than a position's collateral. It did not cover a win
larger than the vault's cash. Three options existed and only one is honest:

- **Revert.** Rejected: it freezes a winning trader's position permanently.
- **Haircut the winner.** Rejected, and this is the subtle one. A vault short of
  *cash* is not necessarily short of *value*: the losing side of the book pays
  into the vault when it settles. Haircutting a winner in that state destroys
  value that exists and quietly hands it to the LPs.
- **Defer as a senior claim.** Adopted.

**When the vault has no cash for the whole payout it pays every whole micro-unit
available, the trader is credited only what actually arrived, and the remainder
is recorded as `unpaidClaimE6[trader]` and emitted as
`PayoutDeferred(id, trader, unpaidE6)`.** `PositionClosed` / `PositionLiquidated`
still report the **full** economic payout; an indexer must apply both events
(free-balance delta = payout − deferred).

Claims are **senior to LP equity**: they leave NAV the moment they are booked,
they are reserved out of LP-withdrawable cash (`freeLiquidity`), and they are
reserved out of later settlements too, so a later winner cannot spend cash an
earlier winner is already owed.

Claims are also senior **among themselves, in creation order**. They sit in a
FIFO queue, and cash pays the oldest entry first, so a claimant cannot jump the
line by calling first. Two entry points service that queue:
`claimDeferredPayout()` (reverts if the caller is owed nothing) and the
permissionless `processDeferredClaims(maxEntries)`. Both pay strictly oldest
first, both are gas-bounded, and both may credit *other* traders: an inactive
senior creditor therefore never blocks the traders behind them, and a junior
caller who funds the queue's gas simply waits their turn rather than being
refused. Because seniors are paid first, `claimDeferredPayout()` returning zero
is a valid outcome, not an error.

**A claim is a senior unsecured debt, not a guarantee.** It is payable only
from cash the vault later holds. In the ordinary case that cash is certain:
the losing side of the book settles into the vault. In the extreme case where
no offsetting position remains, a claim can stay outstanding indefinitely:
recovery then depends on a later loss settlement, a donation, or a
recapitalisation. The protocol states this plainly rather than implying that
collection is assured.

**Illiquidity is temporary; insolvency is not.** A vault whose debts exceed its
recoverable value has zero NAV, refuses new deposits, and its LPs redeem to zero
with their shares still burned, so no LP is left holding an unexitable claim. But
a vault that is merely cash-poor recovers on its own as the losing side settles,
and the deferred claim pays in full when it does. The contracts do not conflate
the two: only NAV decides whether the vault is dead, never the balance sheet's
cash line.

### 13.10 Redemption is never blocked by rounding

The free-liquidity share cap (§7.2, §8) applies **only when free liquidity is
actually less than total assets**. When it is not, the entire share balance is
redeemable. Converting shares to a floored asset amount unconditionally would
strand dust shares that no LP could ever exit, a direct violation of §13.12.

### 13.11 Liquidation price is exact, not approximate

§6.2 is correct as real-number algebra; the contract implements the integer form
that satisfies the *same* condition `liquidate()` evaluates, so the displayed
price is liquidatable **at** it rather than one tick beyond:

```
LONG   x = mm - collateral + size + funding
       liqPriceE8 = ceil((x + 1) * 1e8 / units) - 1        (x < 0  -> 0, unreachable)
SHORT  y = collateral + size - funding - mm
       liqPriceE8 = (y - 1) * 1e8 / units + 1              (y <= 0 -> 0, always liquidatable)
```

`units` is fixed at open (`sizeE6 * 1e8 / entryPriceE8`), which is what makes
PnL linear and the inversion exact. This is implemented once, in
`@midnat/protocol-math`, and both `src/lib/risk.ts` and `src/lib/format.ts`
delegate to it; the shortcut described in §6.3 no longer exists anywhere.

Two properties of the integer form are load-bearing and are pinned by test:
PnL truncation means equity at the returned price can still sit up to one E6
unit above the requirement, and `units` is quantised to 1e-6, so a very small
position's threshold sits up to one unit-tick from the continuous ideal. The
displayed price is therefore the boundary **to within fixed-point rounding**,
which is the strongest statement integer arithmetic permits, and it is
liquidatable one cent past it in every deployed configuration.

### 13.12 The release gate: no-activity full redemption

Standing requirement, ahead of any other P1/P2 sign-off: an empty vault that
takes LP deposits and no trading activity must return **every micro-unit** on
full redemption: solo and multi-LP, immediate and after time has passed, in
deposit order and reverse order, across sequential cycles. Zero residue, zero
stranded shares.

Proven in `test/VaultRedemptionGate.t.sol`; must be re-proven on X Layer Testnet
with real transactions before the protocol is described as live.

### 13.13 ERC-4626 adoption

§7.2 left 4626 optional. It is adopted, with the liability-aware `totalAssets()`
of §7.1 intact, plus a **six-decimal virtual-share offset** so the
first-depositor inflation attack is loss-making for the attacker and costs a
victim single micro-units rather than their deposit. Donations to the vault are
windfalls for sitting LPs and mint the donor nothing.
