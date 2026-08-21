# Environment variables

This public tree is a client and contract distribution. It reads only three
environment variables, all optional, and runs with no `.env` at all: the client
defaults to the official hosted API and the X Layer Testnet RPC recorded in the
deployment registry. There are no keys, no session salt, no database URL and no
model gateway credentials in this tree, because the signer-backed operator
runtime that reads them is not published here.

The authority for this table is `.env.example` and the code that reads each
variable. The paths use the public layout (`apps/terminal`, `packages/*`).

## Variables

| Name | Read by | Required | Secret | Default | When missing |
| --- | --- | --- | --- | --- | --- |
| `PORT` | `apps/terminal/vite.config.ts` | No | No | dev-server default | The terminal or site dev/serve server falls back to its own default port. |
| `MIDNAT_API_BASE_URL` | the terminal API client | No | No | `https://app.midnat.xyz/api` | The terminal reads from the official hosted API. |
| `XLAYER_RPC_URL` | the browser's viem public client | No | No | `https://testrpc.xlayer.tech/terigon` | The browser reads chain state through the deployment registry RPC URL. |
| `BASE_PATH` | `apps/terminal/vite.config.ts` | No | No | `/` | The bundle mounts at `/`. Assets are emitted for this value, so a wrong one 404s all of them. |
| `NODE_ENV` | `apps/terminal` Vite config | No | No | none | Treated as non-production; behaves as development. |

## Tests and tooling (not read by a running surface)

| Name | Read by | Required | Secret | Default | When missing |
| --- | --- | --- | --- | --- | --- |
| `MIDNAT_CHAIN_EVIDENCE` | `apps/web` liquidation chain-parity test | No | No | committed fixture | Uses the committed evidence fixture. |

## What a clean clone needs to build and run

Nothing. `pnpm install` followed by any of `typecheck`, `test`, `guard`,
`build`, `contracts:build` or `contracts:test` runs with no environment
configured. The terminal dev server runs against the live venue out of the box;
the three optional variables above only override that default.
