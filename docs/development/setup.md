# Development setup

This gets the repository running locally. It is a client and contract
distribution: the trading terminal, the venue site, the contracts, the shared
protocol math and the verification harnesses. MIDNAT talks to X Layer Testnet
(chain 1952), and a local run reads the same deployed contracts and the same
public API as the live venue unless you point it elsewhere. There is no venue
to boot here: the signer-backed operator runtime is not part of this tree.

Every command below is one that exists in a `package.json` script or in
`scripts/verify`.

## Prerequisites

| Tool | Version | Why |
| --- | --- | --- |
| Node | 22 or newer | The root `package.json` sets `"node": ">=22"`. |
| pnpm | 10 | The root `package.json` pins `pnpm@10.26.1` as the package manager. |
| Foundry | current | Only for the contracts (`forge`, `cast`) and for `scripts/verify/chain-truth.sh`. Not part of the web build. |

## Install

```bash
pnpm install
```

The workspace enforces a supply-chain delay: an npm package version must have
been published for at least a day (`minimumReleaseAge: 1440` in
`pnpm-workspace.yaml`) before pnpm will install it.

## Environment

The repository runs with no `.env` at all. The client defaults to the official
hosted API and the X Layer Testnet RPC recorded in the deployment registry, so a
clean clone talks to the live venue. Copy the example only if you want to
override a default:

```bash
cp .env.example .env
```

Every variable is documented in `docs/development/environment.md`, including
what happens when it is missing. There are only three, all optional: `PORT` for
a local dev or preview server, `MIDNAT_API_BASE_URL` to point the terminal at
your own reader, and `XLAYER_RPC_URL` to use your own node.

## Running the client

The trading terminal is a static bundle. Its Vite dev server reads market state
from the public API and writes trades to the chain with the connected wallet:

```bash
PORT=5173 pnpm --filter @midnat/terminal run dev
```

The public site runs its own Vite dev server, which binds to port 5173:

```bash
pnpm --filter @midnat/web run dev
```

To preview a built bundle instead of the dev server, the terminal exposes
`serve` and the site exposes `preview`:

```bash
pnpm --filter @midnat/terminal run serve
pnpm --filter @midnat/web run preview
```

## Ports

| Surface | Port | Source |
| --- | --- | --- |
| Terminal (dev / serve) | `PORT` | `apps/terminal/vite.config.ts` throws if `serve` runs without `PORT`. |
| Public site (dev) | 5173 | `apps/web/vite.config.ts` sets `server.port` to 5173. |

## Contracts

The contracts are a Foundry toolchain and deliberately expose no `build` or
`typecheck` script; `forge` is a dev and test toolchain, not part of the web
build.

```bash
pnpm run contracts:build      # forge build
pnpm run contracts:test       # forge test
```

The Foundry profile is pinned in `contracts/foundry.toml` (solc 0.8.26, optimizer
1 run, via-IR, cancun) to match the profile proven on X Layer Testnet. Do not
change it without re-verifying against the chain.

## Whole-repo checks

From the root. Each runs from a clean clone with no secrets and no network
access to the chain:

```bash
pnpm run typecheck    # build lib project references, then per-app typecheck
pnpm run guard        # the no-fabricated-data guard (see testing.md)
pnpm run test         # every package's test script
pnpm run build        # typecheck, guard, then per-package build
```

## Verifying the deployment

The harnesses in `scripts/verify` check the live deployment against its own
claims. They read the chain directly and need only a working RPC endpoint:

```bash
export RPC=https://testrpc.xlayer.tech/terigon
scripts/verify/chain-truth.sh
```

See [scripts/verify/README.md](../../scripts/verify/README.md) for what each
harness refuses to accept.
