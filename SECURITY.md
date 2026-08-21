# Security policy

MIDNAT runs on X Layer Testnet. Nothing at risk here is worth money, and that is
exactly why a report now is worth more than a report later.

## Reporting a vulnerability

Do not open a public issue, and do not disclose the finding publicly before it
is fixed.

Use GitHub's private vulnerability reporting on this repository (Security tab,
"Report a vulnerability"). Include:

- what the flaw is, in one paragraph,
- the exact contract, service or file,
- the steps or the transaction that demonstrates it,
- what an attacker gains.

You will get an acknowledgement. If a fix changes deployed contracts, the
deployment record in `deployments/xlayer-testnet/` records the new addresses and
the reason.

## Scope

In scope:

- the Solidity sources in `contracts/src` and the deployed addresses listed in
  `contracts/deployments/1952.json`,
- the published API surface in `services/api`, including the reference price
  engine and the intelligence guardrails,
- the browser applications in `apps/terminal` and `apps/web`,
- anything that lets a party other than the position owner move collateral, or
  lets a price the signer set never signed to threshold reach the clearing house.

Out of scope:

- the X Layer testnet RPC and the block explorer,
- upstream price providers and the model gateway,
- testnet faucet behaviour,
- denial of service against a public testnet endpoint,
- findings that require an attacker to already hold a threshold of the reference
  signer set or a privileged keeper role. That role material is the acknowledged
  trust root; see
  [docs/security-model.md](docs/security-model.md).

## What we already know

These are documented rather than hidden, so a report that repeats them is not a
finding:

- the reference price is verified against a 2-of-3 signer set held by one
  operator, and that set is the trust root of settlement,
- the contracts have had an independent exact-scope source review with zero
  findings but no broad external security audit, and none has covered mainnet,
- the permissionless liquidation function is deployed and live on chain and the
  canonical Foundry liquidation suite passes; in the current low-liquidity
  testnet phase, live-chain liquidation event history is not the evidence
  boundary for the path,
- protocol owner functions (listing a market, changing risk parameters) sit
  behind one owner key with no timelock.

## Key material

No key belonging to this project may enter the repository. The signer and keeper
roles are operated outside this tree and their key material is never committed or
printed by any process. If a key is ever exposed, it is rotated and the anchor's
registered signer is updated on chain before anything else.
