# Contributing

MIDNAT is a live testnet protocol. The bar for a change is not whether it works
on your machine, it is whether the product can still prove every number it
prints afterwards.

This repository is a client and contract distribution. Contributions land in
the browser applications, the contracts, the shared protocol math, the client
boundary and the documentation. The signer-backed operator runtime that keeps
the live venue up is not part of this tree, so there is no database to push, no
keys to configure and no venue to boot.

## Getting set up

Everything runs from a clean clone with no secrets. Node 22 or newer, pnpm 10,
and [Foundry](https://book.getfoundry.sh) for the contracts.

```bash
pnpm install
pnpm --filter @midnat/terminal run dev   # the client, against the official API
```

[docs/development/setup.md](docs/development/setup.md) has the full path,
including how to point the client at your own reader with `MIDNAT_API_BASE_URL`
or `XLAYER_RPC_URL`.

## Before you open a pull request

```bash
pnpm run typecheck
pnpm test
pnpm run guard
```

For a contracts change, also:

```bash
cd contracts
forge test
```

The reviewed `forge-std` v1.9.7 source is already vendored. Do not replace it
with an unpinned install in a pull request.

Every one of these runs from a clean clone with no network access to the chain.
CI runs the same commands. A red suite is a rejected pull request, including
when the failure is in a truth suite you did not think you touched.

## The rules that are not negotiable

1. **No invented data.** No placeholder prices, no seeded balances, no "example"
   figures rendered as if they were read. If a value cannot be read, the surface
   says so. `pnpm run guard` fails the build when a fabricated figure appears in
   a served path.
2. **The engine computes, the model writes.** MIDNAT Intelligence may phrase a
   number the deterministic engine produced. It may never produce one, adjust
   one, or imply one. See [docs/intelligence.md](docs/intelligence.md).
3. **A degraded answer is labelled.** A stale price is served as stale. An
   unreadable input renders as unknown rather than as zero.
4. **The chain outranks the screen.** Where a rendered figure and a contract
   read disagree, the contract is right and the surface is the bug.
5. **No key, keyfile or secret in a commit.** Not in a test fixture, not in a
   comment, not in a fixture that "is only testnet".

## Style

- TypeScript throughout, strict mode, no `any` added to code that did not have
  it.
- Comments explain why, not what. A comment that restates the line is noise; a
  comment that records the failure a line prevents is the reason the line
  survives a future refactor.
- Solidity: custom errors, not revert strings. Events for every state change.
- Commits: one subject line in the imperative, explaining the change in the
  product's terms. Body when the reason is not obvious from the diff.

## Adding a test

New behaviour needs a test that would fail without it. Prefer a test that reads
real source or real chain data over one that asserts against a fixture you wrote
in the same hour. A fixture you invented proves that your invention is
consistent with itself.

## Reporting a security issue

Not through a pull request. See [SECURITY.md](SECURITY.md).
