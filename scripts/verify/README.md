# Verify the claims

Two harnesses that check MIDNAT against reality rather than against its own
documentation. Both read live state and both fail loudly.

## chain-truth.sh

Reads the deployed clearing house, vault and collateral token directly with
`cast` and prints one JSON document: block, vault NAV, share supply, cash
balances, and every open position with its equity, maintenance margin and
liquidation price as the contract computes them.

```bash
scripts/verify/chain-truth.sh                 # to stdout
scripts/verify/chain-truth.sh chain.json      # to a file
RPC=https://your-node scripts/verify/chain-truth.sh
```

Requires [Foundry](https://book.getfoundry.sh) for `cast`. Nothing else, and no
key: every call is a read.

Why it exists: a screen can round, mislabel or lag. Comparing an integer the
contract returned against the number the product printed is the only comparison
that settles an argument.

## route-truth.mjs

Drives a real browser over the deployed site and reads the rendered identity of
every route in `apps/web/src/lib/site-map.ts`, plus a set of invented paths.

```bash
CHROME_PATH=/path/to/chrome node scripts/verify/route-truth.mjs https://midnat.xyz
```

Requires `playwright-core` and a Chromium binary. It writes evidence to
`evidence/route-truth/` and exits non-zero on any failure.

Why it exists: the site is a single-page application, so the host rewrites every
path to `index.html`. An HTTP sweep therefore sees `200 OK` and identical bytes
for a real page and an invented one, and reports the invented one as passing.
Status is not a verdict. This harness asserts that each real route renders its
own identity, that an invented path renders the not-found page, and that the two
differ.

`apps/web/src/route-truth.test.ts` holds the site and this harness to the same
fingerprint, so a rename on either side fails the unit suite rather than turning
the live check into a silent pass.
