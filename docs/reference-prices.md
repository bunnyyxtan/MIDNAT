# Reference prices

MIDNAT trades synthetic-equity perpetuals on X Layer Testnet 24/7, including
hours when the listed equity market is closed. Every one of those markets needs
an external price it
did not compute itself. That price is the reference. This document describes
where the reference comes from, how it ages, why the service prefers to say
STALE over printing an old number as if it were live, why there are two
different price clocks with two different names, how the signed report reaches
the chain, and what a reader can check without trusting the server.

Everything here is read from `services/api/src/lib/reference.ts`,
`services/api/src/lib/oracle.ts` and `services/api/src/lib/anchor.ts`.

## Where prices come from

The reference poller reads Pyth Hermes (`https://hermes.pyth.network`, public,
no credentials) every 2 seconds (`POLL_MS = 2000`). For each market it requests
the feed ids wired for that market and parses the returned prices.

Each market can have up to four feeds:

| Slot     | Feed label form            | Kind             | When it publishes            |
|----------|----------------------------|------------------|------------------------------|
| `rth`    | `Equity.US.{SYM}/USD`      | `EQUITY_SESSION` | Regular trading hours        |
| `pre`    | `Equity.US.{SYM}/USD.PRE`  | `EQUITY_SESSION` | Pre-market session           |
| `post`   | `Equity.US.{SYM}/USD.POST` | `EQUITY_SESSION` | Post-market session          |
| `xstock` | `Crypto.{SYM}X/USD`        | `TOKENIZED_24_7` | 24/7 external reference feed  |

The `.ON` overnight feeds are excluded by design: the source comment records
them as empirically dead on Hermes (last publish roughly 60 days old, verified
2026-08-15). That is a maturity note, not a claim they will always be dead.

## The freshest-any ladder

Selection runs per market, per poll cycle, and never does calendar math. It
picks the freshest eligible feed rather than reasoning about which session
"should" be open. A feed is eligible when its publish age is at most 20 seconds
(`SELECT_FRESH_S = 20`).

The ladder, in order:

1. The freshest of the session feeds (`rth`, `pre`, `post`) whose age is within
   `SELECT_FRESH_S`. Sessions do not overlap, so whichever is publishing now
   self-selects by being the freshest.
2. If no session feed is fresh, the `xstock` feed if it is within
   `SELECT_FRESH_S`. This is an external 24/7 reference price for the same
   underlying equity, labelled distinctly (`TOKENIZED_24_7`) because its upstream
   source is a tokenized-equity market; it is a price input only. MIDNAT itself
   issues no token and lists no tokenized share, and this feed is not the
   listed-market print.
3. If nothing anywhere is fresh, the freshest candidate of any age is held. The
   market then reads STALE with a real, visible age rather than
   UNAVAILABLE. The source comment gives the concrete case: MSFT on a weekend
   holds Friday's last session print.

A snapshot is never regressed: if a stored snapshot has a newer publish time
than the chosen candidate, the candidate is skipped.

## What STALE means and why it is preferred

State is computed at read time from the publish time of the held snapshot, so a
held price decays honestly rather than freezing at whatever it was when it was
stored. The thresholds are read from `reference.ts`:

| State         | Condition                                          |
|---------------|----------------------------------------------------|
| `CURRENT`     | age at most `AGING_AFTER_S` (30 s)                 |
| `AGING`       | age above 30 s and at most `STALE_AFTER_S` (180 s) |
| `STALE`       | age above `STALE_AFTER_S` (180 s)                  |
| `UNAVAILABLE` | no snapshot has ever been stored for this market   |

STALE is a statement about age, and it carries a consequence. A reference this
old must not back new risk: the policy engine blocks new exposure at STALE.

The design choice is deliberate. When no fresh price exists, the service could
either print the last number and let it pass as live, or hold that number and
mark it STALE with its true age. MIDNAT holds and marks. A stale number rendered
as if it were live is a wrong price on a trading surface. A STALE label with a
visible age is a true statement that the reader can act on. The number is the
same; the honesty of the label is the point.

An empty poll (a 200 response that yields no usable price) is treated as neither
a success nor a failure. It stops the liveness clock rather than refreshing it,
so a provider that answers with nothing usable cannot hold the system at NORMAL
while every reference ages past AGING to STALE underneath. Poll failures are
classified into `TIMEOUT`, `HTTP` (with status), `TRANSPORT`, `PARSE` and
`OTHER`, and this forensic telemetry is exposed on the reference-health route.

## The two clocks

There are two different prices, each named and aged separately. Conflating them
would let one clock's freshness stand in for the other's.

**The display reference.** This is the Pyth-sourced snapshot above. It is polled
every 2 seconds, aged by `ageSec` against the 30 s and 180 s thresholds, and
carries `CURRENT`, `AGING` or `STALE`. It is the fast clock: it is what the
interface shows as the current external price, and it is refreshed far more
often than anything is written to the chain.

**The settlement price.** This is the signed EIP-712 report that the clearing
house reads on chain. It is the slow clock. Reports are signed from the same
in-process engine price, but they are posted to the anchor contract on an
interval, not on every poll, and the clearing house ages the signer's report
timestamp against its own budget: every market sets `maxPriceAgeSec` to 120 s
(mirrored in `anchor.ts` as `MAX_PRICE_AGE_SEC = 120`). A settlement price older
than 120 s makes opens revert with `StalePrice`.

The two are different numbers with different ages because they are refreshed on
different cadences and judged against different ceilings. A display reference can
be CURRENT while the on-chain settlement price is approaching its 120 s limit, or
the reverse. Each is reported with its own age; neither is used to vouch for the
other.

Related deterministic engine outputs (mark, mark-versus-reference divergence,
reference quality) are computed by the engine in
`services/api/src/lib/divergence.ts` and elsewhere. AI only explains these
numbers; nothing there predicts price.

## How the signed oracle report reaches the chain

The signer lives in `services/api/src/lib/oracle.ts`. It signs an EIP-712
`PriceReport` over four fields:

```solidity
PriceReport(string symbol, uint256 price, uint256 confidenceBps, uint256 timestamp)
```

`price` is a 1e8 fixed-point value. The domain is:

```typescript
export const DOMAIN = {
  name: "Midnat Oracle",
  version: "1",
  chainId: 1952, // X Layer Testnet
};
```

The confidence band is deterministic and is the only honesty signal an on-chain
consumer receives, because the signed struct carries no provenance field:

- reference `CURRENT`: the real Pyth confidence interval, floored at 5 bps;
- reference `AGING` or `STALE`: 5 bps plus 2 bps per minute since the last
  print, capped at 400 bps;
- a simulated mark or a reference never observed: a flat 250 bps in every
  regime, so a simulated mark can never masquerade as a precise live quote.

The reference signers are a privileged role operated outside this tree; their
key material is never part of the repository. The trust property a reader can
check is on chain: the anchor rejects any report that does not carry a 2-of-3
threshold of valid signatures from its registered signer set, and a `signerMode`
field is surfaced wherever the signer is reported, so a signer that is not
authorized is visible rather than silent. The signer semantics and the trust
root are described in [security-model.md](security-model.md).

The anchor poster submits the latest signed reports to the `MidnatOracleAnchor`
contract on X Layer Testnet (chain id 1952), where the signatures are
re-verified on chain. It runs only when a contract address, a funded poster and
an on-chain authorized signer set are all present; otherwise it reports its own
disabled state and posts nothing. The default post interval is 45 s, chosen so
that one missed post still leaves a valid price inside the 120 s ceiling.

## What a reader can check

- `GET /api/oracle/prices` returns the current signed reports. Each report
  carries `priceE8` (the exact signed fixed-point value), `confidenceBps`,
  `timestamp`, `signature`, `signer`, and a `source` block naming the Pyth feed,
  its `feedKind`, its `state` and its `ageSec`. A reader can recover the signer
  from the EIP-712 signature and the fields above and compare it to the
  contract's on-chain signer.
- `GET /api/anchor/status` returns the anchor contract address, the signer
  address, the `signerMode` (`persistent` or `ephemeral`), the domain name and
  version, and an explorer URL for the contract when one is configured.
- `GET /api/reference-health` returns per-market reference state, age,
  confidence, divergence and reference quality, plus the forensic poll
  telemetry described above.

Honest claim boundary: the per-cycle source hash in the reference layer binds
MIDNAT's parse to the exact Hermes payload bytes it read. It is not independent
verification that Pyth authored the source data. The signature check proves that
MIDNAT's registered signer set committed a report; it does not prove Pyth authored
the underlying price.
