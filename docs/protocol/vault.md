# LP Vault

**Status:** LIVE (running on X Layer Testnet now).
**Chain:** X Layer Testnet, chain id `1952`.
**Contract:** `MidnatVault` at `0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C`.
**Source:** `contracts/src/MidnatVault.sol`.

The vault is an ERC-4626 vault. LPs deposit the collateral token
(USD₮0 on testnet, `0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c`, 6 decimals) and
receive mLP shares (`ERC20("Midnat LP", "mLP")`). The vault is the counterparty
of last resort for every trader position held by the
[clearing house](./clearing-house.md). It is immutable: no upgrade path, no
governance hooks, and no pause of redemptions beyond the open-interest backing
rule below.

The vault carries a virtual-share offset of 10^6 (`_decimalsOffset()` returns
6), so shares carry 6 more decimals than assets and a first-depositor inflation
attack costs the attacker on the order of 10^6 times the theft.

## What `totalAssets` subtracts and why

`totalAssets()` is not the token balance. It is NAV:

```
totalAssets = held tokens
            - netTraderPnlMinusFunding
            - totalUnpaidClaim
            (clamped at zero)
```

The two subtractions are liabilities the vault owes and therefore does not own:

- `netTraderPnlMinusFunding` is the clearing house aggregate of open-position
  `(pnl - fundingOwed)`, read from `clearingHouse.netTraderPnlMinusFundingE6()`.
  Trader profit is an LP liability; trader loss is LP equity, realized into the
  vault balance only when the position settles. Subtracting the live aggregate
  means NAV reflects what the vault would owe if every position settled now.
- `totalUnpaidClaim` (from `clearingHouse.totalUnpaidClaimE6()`) is realized
  debt of the vault to traders whose settled payout the vault had no cash for.
  It ranks ahead of LP equity and leaves NAV the moment it is booked, not when
  it is collected.

Because NAV consults the oracle for every symbol with open interest,
`totalAssets()` reverts with the clearing house `StalePrice` error if any such
symbol lacks a fresh anchored price. LP flows are refused rather than mispriced.
With no open interest the liability term is zero and no oracle is consulted.

## Deposit and withdraw

Deposit and withdraw use the standard ERC-4626 entry points
(`deposit`, `mint`, `withdraw`, `redeem`), each guarded against reentrancy and
each emitting `VaultDeposited` or `VaultWithdrawn`.

Deposits are refused when the vault is insolvent: `maxDeposit` and `maxMint`
return zero in that case, and `_deposit` reverts `VaultInsolvent`.

Withdrawals are capped by `freeLiquidity()`, the smaller of two quantities:

- NAV minus the capital required to back open interest
  (`clearingHouse.requiredBackingE6()`), and
- tokens physically held minus tokens reserved for deferred trader claims.

`maxWithdraw` and `maxRedeem` apply this cap, and the internal `_withdraw` hook
re-checks it on every path and reverts `InsufficientFreeLiquidity` if breached.
The effect is that an LP can never redeem money that a settled trader is already
owed, and never redeem below the capital that backs live open interest.
Unrealized trader losses are not payable until settled, so they do not raise the
withdrawable amount.

## Illiquidity is not insolvency

These are different states and the vault treats them differently.

**Insolvency** is an equity condition. `isInsolvent()` returns true when
`totalSupply() > 0` and `totalAssets() == 0`. NAV, not the cash balance, decides
solvency: a vault can hold plenty of tokens and still be insolvent if the trader
liability equals or exceeds them, and it can hold little cash yet be solvent if
the open book is in the LPs' favour.

**Illiquidity** is a cash-timing condition. When a position settles with a payout
the vault cannot fund from cash on hand, the clearing house does not haircut the
trader and does not revert. It pays every whole micro unit available and records
the remainder as a senior deferred claim (`PayoutDeferred`), collectable later
with `claimDeferredPayout` or the permissionless `processDeferredClaims` once
the losing side of the book settles cash into the vault. The trader's reported
payout is the full economic amount; the deferred part is a claim, not a loss.
The claim is senior to LP equity and to any later settlement, which is exactly
why NAV subtracts `totalUnpaidClaim` immediately.

The distinction matters because a payout the vault cannot fund is a liquidity
problem, not a solvency problem: the value exists, it is merely not yet cash.
Reverting would freeze a winning trader's position; haircutting would destroy
value that is only illiquid.

## What a depositor is exposed to

An mLP depositor is the counterparty to the aggregate trader book. When traders
lose, LP equity rises as losses realize into the vault balance. When traders
win, LP equity falls as NAV subtracts the growing liability, and the winning
payouts are funded from the vault. Fees (open, close, liquidation) are LP
revenue and settle to the vault. A depositor is also exposed to the deferred
claim queue: settled trader claims rank ahead of LP equity, so LPs cannot exit
ahead of a trader already owed cash.

Providing liquidity is a distinct action from trading, and the two balances are
never combined. A Vault LP position holds mLP shares and their redeemable value;
a Trading Account holds collateral a trader deposited into the clearing house.
The same wallet may both LP and trade, but depositing to the vault never moves
Trading Account funds, and trading never draws on LP funds or auto-transfers
them. Each is deposited and withdrawn on its own explicit path, and each value
is reported apart.

Testnet assets carry no monetary value. The custody, settlement and solvency
constraints described here are nevertheless enforced on-chain exactly as
written.

## Settlement channel

`settleToClearingHouse(amountTokens)` is callable only by the wired clearing
house. It transfers tokens out when a position settles with a payout above its
posted collateral (trader profit or funding receivable) and emits
`PaidToClearingHouse`. NAV is unchanged by construction on this path: the paid
tokens and the extinguished trader liability move together. The clearing house
address is written once via `wireClearingHouse` (deploy-time circularity) and
emits `ClearingHouseWired`.

## Related

- [clearing-house.md](./clearing-house.md): positions, settlement, events.
- [funding.md](./funding.md): the funding index that feeds the liability term.
- [liquidation.md](./liquidation.md): the maintenance-margin path.
- [risk-parameters.md](./risk-parameters.md): every deployed risk parameter.
