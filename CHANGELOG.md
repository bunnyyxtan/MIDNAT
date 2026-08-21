# Changelog

Notable changes to MIDNAT. Dates are UTC.

## 0.1.0, 2026-08-20

First public release of the source. The protocol it describes has been running
on X Layer Testnet since 2026-08-17.

### Deployed

The canonical current X Layer Testnet deployment, from
`contracts/deployments/1952.json`:

- `MidnatClearingHouse` at `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d`,
  block 38847800.
- `MidnatVault` at `0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C`, block 38847789.
- `MidnatOracleAnchor` (v2, 2-of-3 signer set) at
  `0xBFC74097D7A356410281e281223D30d362fBdA23`, reused from the earlier anchor
  deployment (block 38816472).
- `MidnatInsuranceFund` at `0x0022B508a454a86496C5862638AD34563537D6B2`,
  block 38847794.
- `ReviewGate` at `0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b`, block 38847800.
- Collateral is the canonical testnet USD₮0 at
  `0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c`, 6 decimals.
- Five markets listed: AAPL, GOOGL, NVDA, TSLA, HOOD.

Earlier deployments have been superseded. `contracts/deployments/1952.json` is
the single canonical manifest, and the chain is the authority over any figure
here.

### In this release

- On chain perpetual clearing with margin, funding and settlement at a mark the
  chain has verified.
- Resting limit orders held by the clearing house itself, with a RESTING to
  FILLED, CANCELLED or EXPIRED lifecycle. Placing one reserves collateral and the
  open fee, not future exposure capacity; listing, mode, reference, confidence,
  leverage, capacity, risk, margin, fee and trigger are all re-checked at
  full-fill execution, which is permissionless and takes no trusted price from
  the executor. Orders fill only in full, and the contract answers whether an
  order would fill right now rather than leaving the interface to guess. This is
  not a central limit order book.
- An ERC-4626 vault whose NAV subtracts net trader profit and unpaid claims, so
  an unfundable payout becomes a senior deferred claim instead of a silent
  haircut.
- A reference price engine that ages every reading, degrades to a labelled stale
  state rather than printing an unread number, and signs EIP-712 reports the
  anchor verifies against a 2-of-3 signer set.
- MIDNAT Intelligence, where a deterministic engine computes every figure and
  the model writes prose that validators refuse if it carries a number, a
  duration or a directive the engine did not produce.
- The venue site, the trading terminal, the HTTP API and the verification
  harnesses in `scripts/verify`.

### Developer experience

- The public developer setup is platform-neutral: a clean clone installs, builds
  and tests on any Node 22 environment with no development-platform runtime.
- MIDNAT Intelligence reaches the model through an explicit provider adapter over
  OpenRouter, configured with a developer-owned key held server-side. A model key
  is never read by or exposed to the browser, and none is needed to install,
  typecheck, build or run the deterministic suites.
- The public client-only path needs no database and no key; an optional local API
  uses an ordinary PostgreSQL instance addressed by `DATABASE_URL`.

### Current assurance scope

- The permissionless liquidation function is deployed and live on chain, with
  canonical exact-boundary, funding-drift, underwater, refusal and invariant
  coverage.
- The X Layer Testnet deployment uses a 2-of-3 signer policy. Distribution
  across institutional signers is part of the mainnet scale program.
- An independent exact-scope source review completed with zero findings;
  broader mainnet security assurance remains an independent readiness gate.
- Testnet collateral, positions and vault shares have no monetary value.
