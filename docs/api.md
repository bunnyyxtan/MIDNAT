# HTTP API

The MIDNAT API is an Express service under `services/api`. Every route is
mounted under `/api` (see `services/api/src/app.ts`). This document lists every
route the service registers, the response envelope, how a degraded answer is
distinguished from a failure, rate limiting, and how to regenerate the typed
clients.

## Routes

The table below is compiled by reading the nine routers in
`services/api/src/routes` and mounting them under `/api` as
`services/api/src/routes/index.ts` does. There are 27 registered routes. The
last column records whether the route appears in the OpenAPI document at
`packages/api-spec/openapi.yaml`.

| Method | Path (under `/api`)          | Answers                                                              | In OpenAPI |
|--------|------------------------------|----------------------------------------------------------------------|:----------:|
| GET    | `/healthz`                   | Liveness. Returns `{ status: "ok" }`.                                | yes        |
| GET    | `/markets`                   | Every configured market with its current view.                       | yes        |
| GET    | `/markets/{symbol}`          | One market, or 404 if unknown.                                       | yes        |
| GET    | `/candles`                   | OHLC candles for a symbol, interval and limit.                       | yes        |
| GET    | `/market-state`              | Deterministic per-market state from the engine.                      | yes        |
| GET    | `/execution-preview`         | A deterministic pre-trade execution quote for a submitted size.      | yes        |
| GET    | `/receipts`                  | Canonical reference receipts, one per fill event, for a position.    | yes        |
| GET    | `/reference-health`          | Reference state, sentinel, poll telemetry and per-market health.     | yes        |
| GET    | `/oracle/prices`             | Current EIP-712 signed price reports.                                | yes        |
| GET    | `/vault`                     | LP vault state.                                                      | yes        |
| GET    | `/stats`                     | Venue statistics.                                                    | yes        |
| GET    | `/wallet/settled-trades`     | Settled and liquidated trades for one wallet, replayed from chain.   | yes        |
| GET    | `/wallet/trade-detail`       | The full on-chain record of one of a wallet's positions.             | yes        |
| GET    | `/positions`                 | Retired. Returns 410; positions live on the clearing house.          | no         |
| POST   | `/positions`                 | Retired. Returns 410.                                                | no         |
| POST   | `/positions/{id}/close`      | Retired. Returns 410.                                                | no         |
| GET    | `/orders`                    | Retired. Returns 410; orders live on the clearing house.             | no         |
| POST   | `/orders`                    | Retired. Returns 410.                                                | no         |
| POST   | `/orders/{id}/cancel`        | Retired. Returns 410.                                                | no         |
| GET    | `/ai/desk`                   | The ambient market-desk state (cached, no inference per request).    | yes        |
| GET    | `/ai/integrity`              | Signed asset-integrity verdicts, verifiable against the anchor.      | yes        |
| GET    | `/ai/intelligence-metrics`   | Operator metrics: fallback rate, field lengths, usage ledger.        | no         |
| POST   | `/ai/order-intelligence`     | Model-written intelligence about an intended order.                  | yes        |
| POST   | `/ai/ask`                    | Ask MIDNAT a question about a market or position.                    | yes        |
| GET    | `/intelligence/changes`      | Deterministic transitions ("what changed") for one symbol.           | yes        |
| GET    | `/anchor/status`             | Anchor contract, signer, signer mode and EIP-712 domain.             | yes        |
| GET    | `/version`                   | The running commit stamp of this public repository.                  | yes        |

Three registered surfaces are deliberately absent from OpenAPI. The retired
`/positions` and `/orders` routes exist only to return an honest 410 (positions
and orders live on the clearing house and the app reads them from the contract
directly), so they are not part of the typed client. `/ai/intelligence-metrics`
is an operator diagnostic that no product screen consumes; putting a counter
into the shared schema would add it to the app's typed surface for no
user-facing gain.

## Response envelope

Success responses return the payload directly. There is no wrapping object: a
route returns the parsed shape its handler produced (a market, an array of
candles, a list of signed reports). Response shapes are validated with the
generated Zod schemas before they are sent, so the body a client receives
matches the OpenAPI document for the routes that are in it.

Errors always use a single shape: `{ "error": string }`. This holds for handler
errors, for unmatched routes (a JSON 404, never an HTML page), for a malformed
JSON body (400), for an oversized body (413), and for the retired routes (410).
The terminal error handler in `app.ts` normalises every failure to this shape
and never leaks a stack trace or a filesystem path to the caller; the real error
is logged server-side only.

The two Intelligence POST routes add fields to their success bodies:

- `source`: `"MODEL"` when a model wrote the prose, `"DETERMINISTIC"` when the
  engine's own copy answered.
- `rejectedReason`: present when a model attempt was made but its output failed
  a guardrail and deterministic copy was used instead.
- `usage`: an optional disclosure, present only when interpretation is limited
  or near a limit (see below).

## Degradation contract

A degraded answer and a failure are different outcomes, and the API keeps them
distinct.

A **degraded** Ask or order-intelligence answer still returns HTTP 200 with a
complete, engine-computed body. The client tells it apart from a full answer by
reading `source`: a value of `"DETERMINISTIC"` means the deterministic path
answered. When degradation is due to a fair-use limit rather than a guardrail
rejection, the body also carries a `usage` disclosure with `modelLimited`, an
optional `reason`, an optional `retryAfterSec`, an optional `unitsRemaining`, an
optional `nextUnitAt`, and `nearLimit`. This is the whole product contract: a
limit degrades the answer to its deterministic form, it never refuses it.

A **failure** is a non-2xx response with the `{ error }` shape:

- 400 for an invalid request body or query.
- 404 for an unknown market or symbol.
- 410 for a retired route.
- 429-class refusals for the hard rate limits, carrying `Retry-After`.
- 503 when an Intelligence surface is genuinely unavailable.

So: 200 with `source: "DETERMINISTIC"` is a degraded but valid answer; a non-2xx
with `{ error }` is a failure.

## Rate limiting

Intelligence rate limiting is described in full in the Intelligence
documentation. In terms of the HTTP surface:

- Fair-use limits on `/ai/ask` **degrade** the answer (200, deterministic body,
  `usage` disclosure) rather than refusing it.
- The hard network burst limit and the concurrency limit **refuse**: the
  response carries a reason, the appropriate HTTP status, and a `Retry-After`
  header so the client has nothing to guess.
- Actor identity is derived from the `x-midnat-wallet` and `x-midnat-session`
  headers (asserted, not proven) plus the client address, which is resolved
  behind the published edge rather than read from the proxy's own address.

## Regenerating the typed clients

The OpenAPI document at `packages/api-spec/openapi.yaml` is the source for two
generated packages, driven by `packages/api-spec/orval.config.ts`:

- `packages/api-client-react` (a React Query client, base URL `/api`);
- `packages/api-zod` (Zod schemas and TypeScript types).

Regenerate both from the `packages/api-spec` package:

```bash
pnpm --filter @midnat/api-spec run codegen
```

That runs orval against `openapi.yaml` and then type-checks the generated
libraries. Edit `openapi.yaml` first, then regenerate; the generated output is
cleaned and rewritten on every run, so it should not be hand-edited.
