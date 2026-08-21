# Public source boundary

This repository is MIDNAT's canonical public source, documentation,
integration and release-provenance surface. It is not the production host and
it is not a source of live financial state.

## Published

- Trading terminal and public site source.
- Solidity contracts, Foundry tests and current X Layer Testnet deployment
  manifests.
- Protocol math, protocol client, schemas and deterministic validators.
- Public API semantics and safe reference components.
- MIDNAT Intelligence deterministic tools, output boundaries and the
  server-side model-provider adapter.
- Read-only verification harnesses and release validation.

These components let an external engineer use the client, inspect the system,
reproduce deterministic calculations, build integrations and verify the
deployed contracts.

## Separately operated

The official venue's funded chain writers, oracle-signing process, keeper
orchestration, production key management, nonce coordination, deployment
controls, private abuse operations, monitoring and incident response are not a
turnkey part of this distribution.

The boundary does not hide protocol rules. Contract state transitions,
privileged roles, reference trust assumptions, keeper responsibilities and
verification material remain public. It separates reusable and verifiable
source from the operational machinery used to run the official venue.

## Authority

- This repository is authoritative for released public source.
- The deployed runtime and hosted MIDNAT services are authoritative for current
  live product behavior.
- X Layer contracts and canonical on-chain state are authoritative for economic
  truth.
- A release identifies an immutable source revision; it does not host or operate
  the venue.

Production continues independently of repository availability. Continuous
financial operations do not run in repository automation, and repository
storage is never used as production state.