# Architecture

MIDNAT is a protocol for synthetic equity perpetuals deployed on X Layer Testnet
(chain 1952). The contracts hold the money, a deterministic engine computes every
number, and a language model writes prose about those numbers and never authors
them. This page is the whole system on one page: what each piece is responsible
for, where a trade goes, where a price comes from, and how mature each part is.

## Maturity legend

| Mark | Meaning |
| --- | --- |
| LIVE | Running on X Layer Testnet now, or shipped in the public bundle. |
| PARTIAL | Implemented, not yet exercised end to end on chain. |
| ROADMAP | Not built. |

## Components

| Piece | Path | Responsibility | Maturity |
| --- | --- | --- | --- |
| Public site | `apps/web` | The marketing and legal site. The hero chart draws real closes from the reference feed. Holds `site-truth.test.ts` and `route-truth.test.ts`, which pin the site's prose and routes to the deployment. | LIVE |
| Terminal | `apps/terminal` | The trading interface. Reads protocol state, drives every write through the wallet, renders positions, the vault and the AI desk. Static bundle, no server of its own. | LIVE |
| API service | `services/api` | Express server. Runs the price engine, the oracle signer, the anchor poster, the funding and liquidation keepers, the trade indexer, the AI desk and the integrity officer. Serves read endpoints. Holds no user keys and brokers no trade. | LIVE |
| MidnatVault | `contracts/src/MidnatVault.sol` | ERC-4626 LP vault. Custodies LP capital, mints shares, computes NAV. Deployed at `0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C`. | LIVE |
| MidnatClearingHouse | `contracts/src/MidnatClearingHouse.sol` | Trader collateral, positions, resting limit orders, settlement, liquidation, funding. Deployed at `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d`. | LIVE |
| MidnatOracleAnchor | `contracts/src/MidnatOracleAnchor.sol` | Verifies EIP-712 signed price reports on chain against a 2-of-3 signer set and stores the latest report per symbol. Deployed at `0xBFC74097D7A356410281e281223D30d362fBdA23` (reused from an earlier phase). | LIVE |
| MidnatInsuranceFund | `contracts/src/MidnatInsuranceFund.sol` | Insurance backstop for the vault. Deployed at `0x0022B508a454a86496C5862638AD34563537D6B2`. | LIVE |
| ReviewGate | `contracts/src/ReviewGate.sol` | Independent-reviewer authorization gate over privileged clearing-house changes. Deployed at `0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b`. | LIVE |
| protocol-client | `packages/protocol-client` | The one client-side implementation of the deployed protocol: deployment registry, generated ABIs, chain reads, pretrade contract-parity checks, and the single write boundary (`tx.ts`). The terminal, the ops scripts and the live-fire harness all drive the chain through this package and nothing else. | LIVE |
| protocol-math | `packages/protocol-math` | Pure fixed-point math shared by the client and the server: capacity, liquidation price, position accounting, tiers. No I/O. | LIVE |
| db | `packages/db` | Drizzle schema and Postgres connection. Stores candles, market-state history and usage accounting. | LIVE |
| api-zod | `packages/api-zod` | Zod schemas for the API request and response shapes. | LIVE |
| api-spec | `packages/api-spec` | OpenAPI spec and Orval codegen input. | LIVE |
| api-client-react | `packages/api-client-react` | React Query bindings the terminal uses to read the API. | LIVE |
| desk-chips | `packages/desk-chips` | Shared vocabulary of desk labels used by the AI desk and the terminal. | LIVE |
| openrouter-ai | `packages/openrouter-ai` | OpenRouter client and batch helpers. The only place the language model is called. | LIVE |
| Deployment registry | `contracts/deployments/1952-production.json`, `deployments/xlayer-testnet` | The machine-readable and human-readable record of what is on chain: addresses, roles, markets, transactions, verification. | LIVE |
| Chain verifier | `contracts/scripts/verify-chain.mjs`, `scripts/verify` | Reads live chain state and the live site and fails loudly on any drift from source. | LIVE |
| Scheduled drift check | (proposed) | Re-running the deployment verification on a schedule. | ROADMAP |

## What runs where

- The contracts run on X Layer Testnet (chain 1952).
- The API service runs as a single Node process (Node 22 or newer). It binds to
  `PORT` and holds the signer and keeper keys.
- The terminal and the public site are static bundles served behind an edge. No
  server-side rendering, no server of their own.
- The browser reads the protocol directly through a viem public client against
  the X Layer Testnet RPC. It does not depend on the API service to read chain
  state.

## The trade path

A trade is signed by the trader's own wallet. The API service never holds a user
key and cannot open, close or cancel a position on anyone's behalf. The
`/orders` route exists only to return a retired-endpoint response: the
server-side order book was part of a retired off-chain engine and is gone.

```
Terminal (apps/terminal)
   |
   |  1. build a WriteIntent (OPEN / CLOSE / DEPOSIT / WITHDRAW / VAULT_*)
   v
protocol-client pretrade.ts
   |
   |  2. contract-parity pretrade check: recompute capacity, fees and
   |     liquidation price with protocol-math, then simulate against the
   |     live contract. A BLOCKED intent never reaches the wallet.
   v
protocol-client tx.ts  (the single write boundary)
   |
   |  3. network guard, pre-flight simulation, sign in the wallet, broadcast
   v
MidnatClearingHouse on X Layer Testnet
   |
   |  4. the contract checks the anchored price freshness and capacity,
   |     settles against the vault, emits PositionOpened / PositionClosed
   v
Chain
   |
   |  5. protocol-client reads the receipt and classifies the outcome:
   |     BLOCKED, REJECTED, PENDING, CONFIRMED, REVERTED or UNKNOWN.
   |     A timeout is UNKNOWN, never "failed".
   v
Terminal renders the confirmed position from chain state
```

The API service participates in this path only indirectly: it posts the signed
prices the clearing house reads (see below) and it runs the keepers that poke
funding and call permissionless liquidation. It does not sit between the trader
and the chain.

## The price path

Every user-visible price is sourced. A number is either read from a real feed,
read from settled chain state, or read from the protocol's own database of real
activity. There is no mode that permits an invented number; `MIDNAT_RUNTIME`
in `production-testnet` treats a fabricated financial value as a boot-time fault.

```
Pyth Benchmarks (reference layer, reference.ts / engine.ts)
   |
   |  1. candle history bootstraps from Pyth Benchmarks at boot (BOOT -> REAL,
   |     or labeled SIM only if the reference network is unreachable at boot).
   |     The live mark converges toward the current reference; when the
   |     reference is STALE the mark holds flat and the UI says so.
   v
Price engine (services/api/src/lib/engine.ts)   [deterministic]
   |
   |  2. the engine computes the mark. Every number the exchange shows comes
   |     from here or from chain state, not from the model.
   v
Oracle signer (services/api/src/lib/oracle.ts)
   |
   |  3. sign an EIP-712 PriceReport(symbol, price 1e8, confidenceBps,
   |     timestamp) over the domain {name "Midnat Oracle", version "1",
   |     chainId 1952}, with a key in the anchor's 2-of-3 signer set.
   v
Anchor poster (services/api/src/lib/anchor.ts)
   |
   |  4. post the signed report to MidnatOracleAnchor every 45 s. The poster
   |     runs only when it has a contract address, a funded poster key, and an
   |     on-chain authorised signer set; otherwise it reports its disabled state
   |     and posts nothing.
   v
MidnatOracleAnchor on X Layer Testnet
   |
   |  5. the anchor re-verifies the signature on chain and stores the latest
   |     report per symbol, emitting ReportAnchored. The clearing house reads
   |     the anchored price and rejects it once it is older than 120 s.
   v
MidnatClearingHouse uses the anchored price for opens, closes and liquidation
```

The 45 s cadence is the whole staleness budget: each market sets
`maxPriceAgeSec` to 120, so one missed post (2 x 45 s plus confirmation) still
leaves a valid price inside the bound.

## The intelligence path

The AI desk (`services/api/src/lib/aiDesk.ts`) and the integrity officer
(`services/api/src/lib/integrity/officer.ts`) call the language model through
`packages/openrouter-ai`. The model reads figures the deterministic engine and
the chain have already produced, and writes prose about them. It never produces a
figure a user acts on. Fair-use accounting keys usage on a salted hash of the
caller identity, so a single script cannot exhaust the model budget for the
whole site (see `docs/security-model.md`).

## Maturity of the on-chain loop

- The full economic loop (stake, deposit, open, close, withdraw, redeem) has been
  executed and reconciled on X Layer Testnet: LIVE. The release gate, that with
  no activity a full redemption returns exactly what was deposited, holds on
  chain, not only in contract tests.
- The permissionless liquidation function is deployed and live on chain. The
  canonical Foundry suite and an anvil rehearsal cover exact long and short
  boundaries, funding drift, underwater shortfalls, stale-oracle refusal and
  invariants: LIVE. See `deployments/xlayer-testnet/DEPLOYMENT-RECORD.md`
  section 12 for the release evidence.
- Explorer bytecode verification is not done: the X Layer Testnet explorer API
  rejects unauthenticated submissions. The standard-JSON inputs are committed at
  `contracts/deployments/verification/` so a submission needs only an API key.
  Byte-level verification against source is done locally by
  `contracts/scripts/verify-chain.mjs`.
