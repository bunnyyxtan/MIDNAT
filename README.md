# MIDNAT

**AI-assisted synthetic-equity perpetuals, live on X Layer Testnet.**

> **Status: no longer maintained.** This repository is kept as a UI/UX and
> product design showcase. The code is not updated, and the testnet contracts,
> hosted services and links below may stop working at any time. Please don't
> rely on it for trading or as a production reference.

[Website](https://midnat.xyz) ·
[Trading terminal](https://app.midnat.xyz) ·
[Deployment record](deployments/xlayer-testnet/DEPLOYMENT-RECORD.md) ·
[Documentation](docs/architecture.md)

MIDNAT provides always-on perpetual exposure referenced to US equity prices.
It does not issue, custody or tokenize shares. Positions settle in USD₮0 on
X Layer Testnet (chain 1952); testnet collateral, positions and vault shares
have no monetary value.

## Overview

MIDNAT combines:

- an on-chain clearing house for positions, margin, funding and settlement;
- EIP-712 reference reports verified against a 2-of-3 signer set;
- an ERC-4626 liquidity vault, insurance backstop and permissionless liquidation;
- a deterministic Intelligence engine whose model layer may write prose but
  cannot author figures, durations or trading directives.

The browser signs and submits user transactions directly to X Layer. MIDNAT
services do not custody user funds or sign trades on a user's behalf.

This repository publishes the contracts, clients, protocol math, public API
schemas and verification harnesses. Hosted signer-backed writers and production
infrastructure are operated separately. See the
[public source boundary](docs/architecture/public-source-boundary.md).

## Live testnet

| Item | Current state |
| --- | --- |
| Network | X Layer Testnet (`1952`) |
| Markets | AAPL, GOOGL, NVDA, TSLA and HOOD |
| Collateral | USD₮0, 6 decimals, testnet-only |
| Protocol | Trading, funding, vault, insurance and permissionless liquidation live on chain |
| Proof | [Manifest](contracts/deployments/1952-production.json) · [deployment record](deployments/xlayer-testnet/DEPLOYMENT-RECORD.md) · [verification scripts](scripts/verify/README.md) |

| Contract | Address |
| --- | --- |
| Clearing house | [`0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d`](https://www.okx.com/web3/explorer/xlayer-test/address/0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d) |
| Vault | [`0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C`](https://www.okx.com/web3/explorer/xlayer-test/address/0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C) |
| Oracle anchor | [`0xBFC74097D7A356410281e281223D30d362fBdA23`](https://www.okx.com/web3/explorer/xlayer-test/address/0xBFC74097D7A356410281e281223D30d362fBdA23) |
| Insurance fund | [`0x0022B508a454a86496C5862638AD34563537D6B2`](https://www.okx.com/web3/explorer/xlayer-test/address/0x0022B508a454a86496C5862638AD34563537D6B2) |
| Review gate | [`0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b`](https://www.okx.com/web3/explorer/xlayer-test/address/0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b) |

Permissionless liquidation is deployed and callable on chain; its exact
boundaries, shortfalls, stale-reference refusal, fuzz cases and invariants are
covered by the canonical [Foundry suite](docs/protocol/liquidation.md).

The current release is testnet-only. Mainnet is a separate
[institutional scale and readiness program](docs/mainnet-scale-program.md).

## Quick start

Requires Node.js 22+, Corepack and Foundry for contract work.

```bash
git clone https://github.com/bunnyyxtan/MIDNAT.git
cd MIDNAT
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @midnat/terminal run dev
```

The terminal uses the official hosted API and X Layer Testnet RPC by default.
For local configuration and alternative endpoints, see the
[setup guide](docs/development/setup.md).

Run the public verification suite:

```bash
pnpm run typecheck
pnpm run guard
pnpm test
pnpm run contracts:build
pnpm run contracts:test
```

These checks require no database, model key or production credential.

## Repository

| Path | Purpose |
| --- | --- |
| `apps/terminal` | Trading terminal |
| `apps/web` | Venue site, public documentation and legal surface |
| `contracts` | Solidity sources, Foundry suites and deployment manifests |
| `services/api` | Public reference, Intelligence and chain-read interfaces |
| `packages` | Shared protocol math, clients, schemas and guardrails |
| `deployments/xlayer-testnet` | Canonical deployment evidence |
| `scripts/verify` | Source and live-chain verification harnesses |
| `docs` | Architecture, protocol and development documentation |

## Documentation

- [Architecture](docs/architecture.md) and
  [public source boundary](docs/architecture/public-source-boundary.md)
- [Protocol](docs/protocol/clearing-house.md),
  [reference prices](docs/reference-prices.md) and
  [Intelligence](docs/intelligence.md)
- [HTTP API](docs/api.md) and [development setup](docs/development/setup.md)
- [Testing](docs/development/testing.md) and
  [AI providers](docs/development/ai-providers.md)
- [Security model](docs/security-model.md) and
  [mainnet scale program](docs/mainnet-scale-program.md)

## Security

Do not open a public issue for a vulnerability. Follow
[SECURITY.md](SECURITY.md) for reporting and scope.

## License

MIT. See [LICENSE](LICENSE).