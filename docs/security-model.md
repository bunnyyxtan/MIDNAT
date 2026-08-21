# Security model

This page states what MIDNAT trusts, what an attacker can and cannot do, how the
privileged roles are structured, why each response-header relaxation exists, how
the fair-use identity is protected, and what has not been audited. MIDNAT is
deployed on X Layer Testnet (chain 1952) with test collateral. Nothing here is a
mainnet claim.

The signing keys and the operational runtime behind these roles are not part of
this repository; this page describes the roles and their trust properties, not
how the live venue holds or rotates key material.

## The trust root that matters

The on-chain reference signer set is the trust root. Every price the clearing
house acts on is an EIP-712 report re-verified inside `MidnatOracleAnchor`
against a 2-of-3 threshold of a three-key signer set
(`0x034fb31F3FC6B2aC5aF977D407B3ba390D04B3F0`,
`0x0cA83f84F3CfDdc88F54be44e8464abEB6A9CFcF`,
`0xd40196c1b4AC8BD14A00c685E00c9A7B63e62d55`). No single key's report is accepted
alone. A browser recovers the recovered signers and compares them against the
anchor's live signer set and threshold, so a rotated or mismatched set is visible
to any verifier, not just to the operator. Prices reaching the clearing house are
only as good as this signer set, which one operator currently holds; independent
signers are a mainnet requirement.

## What an attacker cannot do

- Forge a price. The anchor re-verifies each report's EIP-712 signatures on
  chain against a 2-of-3 signer set. A report that does not meet the threshold of
  valid signatures from the registered set is rejected. Anyone may post a report;
  only a correctly signed one is stored.
- Replay a price report as an integrity verdict, or the reverse. The two structs
  use distinct EIP-712 primary types under the same domain, so a signature over
  one can never satisfy the other.
- Trade on someone else's behalf. Every write is signed by the trader's own
  wallet through the single write boundary in `packages/protocol-client/src/tx.ts`.
  The API service holds no user key and the retired `/orders` endpoints hold, fill
  and cancel nothing.
- Push a stale price through. Each market sets `maxPriceAgeSec` to 120, so the
  clearing house reverts an open against a price older than 120 seconds.
- Repoint the vault or the clearing house. They are wired to each other one-shot
  and cannot be repointed. The collateral token and the anchor address are held as
  immutables and cannot be swapped after deployment.
- Swap the collateral asset. The clearing house rejects any collateral with fewer
  than 6 or more than 30 decimals in its constructor and holds the address as an
  immutable.
- Drain rounding dust. The vault retains one base unit of dust rather than paying
  it to the redeemer, because dust favouring the redeemer is a hole the last LP
  out could drain.

## Control boundaries and attack paths

- The privileged roles currently sit within a single administrative control domain. `owner`
  (`0x8aa94E26A369b844cADa4d46F47f189415312556`, with a pending transfer to
  `0x214690679fF22aec8d63BB82349c6560d9580155`), riskKeeper
  (`0xdCd93F9BAa03172121640DFfF32498f9cbD3a683`) and fundingKeeper
  (`0x0A8E72BFF3b6f5Fd8805753a28F3e2675772a415`) are distinct addresses, but they
  are centrally controlled, and the owner can halt the protocol, relist markets
  with different risk parameters and appoint keepers. This is the current
  independently operated X Layer Testnet model. The mainnet scale program
  distributes keeper custody across independent parties and places `owner`
  behind a timelock or multisig. The oracle anchor's 2-of-3 signer set is part
  of the same current control domain; institutional signer distribution is a
  mainnet readiness gate.
- Forge a fair-use identity. MIDNAT has no account system and no signed-in
  session, so a connected-wallet identity is client asserted. It keeps two real
  traders apart, which is what fairness needs. It does not stop a script from
  fabricating identities, which is why the network layer sits underneath it.

## Privileged roles

The venue is operated by four privileged roles. Their key material is held
outside the repository and is never committed or printed. Their trust
properties, not their storage, are what matter to a verifier.

| Role | What it can sign or spend | Blast radius if lost |
| --- | --- | --- |
| Reference signer set | Signs EIP-712 price reports and integrity verdicts. A report must meet the anchor's 2-of-3 threshold from the registered set or it is rejected on chain. | Forged prices reach the clearing house if the threshold of keys is compromised. This is the trust root. |
| Anchor poster | Pays gas to post signed reports on chain. | Gas spend only; a starved poster stops posting but cannot sign a report the anchor accepts. |
| Funding keeper | Pokes funding accrual. | Gas spend only; funding accrual stalls. |
| Liquidation keeper | Calls the permissionless `liquidate()`. | Gas spend only; anyone else may also call it. |

The reference signer set is the only role whose loss forges prices, and only if
a 2-of-3 threshold of it is compromised. The poster and keeper roles spend gas
and can be starved, but they cannot produce a report the anchor accepts unless
they also hold the signing threshold. The fair-use identity is
protected by a server-side salt that is not part of this tree; where that salt is
absent, the identity hashes become guessable, which is why the venue sets it.

## Response headers

The terminal is served with a fixed header set defined once in
`apps/terminal/security/headers.json`. Three consumers read that file (the Vite
build mirrors the Content-Security-Policy into a `<meta http-equiv>` tag, the
generated static-host config, and any other static host), and a test fails if
they drift apart.

| Header | Value in brief | Why |
| --- | --- | --- |
| Content-Security-Policy | `default-src 'self'`, strict `script-src`, `frame-ancestors 'none'`, `object-src 'none'` | The bundle runs from its own origin only. `script-src` stays strict, which is the directive that stops injection. |
| X-Content-Type-Options | `nosniff` | Stops content-type sniffing. |
| X-Frame-Options | `DENY` | Clickjacking defence, paired with `frame-ancestors 'none'`. |
| Referrer-Policy | `no-referrer` | The site sends no referrer to any origin. |
| Permissions-Policy | geolocation, microphone, camera, payment, usb, magnetometer, gyroscope all empty | The terminal needs none of these, so all are denied. |
| Cross-Origin-Opener-Policy | `same-origin-allow-popups` | Isolates the browsing context while allowing wallet popups. |

The CSP allows exactly the origins the bundle uses, inventoried from source:
`api.fontshare.com` and `fonts.googleapis.com` for the two `@import` stylesheets
in `src/index.css`, `cdn.fontshare.com` and `fonts.gstatic.com` for the font
files, `testrpc.xlayer.tech` because the browser reads the protocol directly
through a viem public client, and `'self'` for the bundle and the same-origin API.

Two relaxations, both narrow:

- `style-src 'unsafe-inline'`: Radix, vaul and framer-motion set style attributes
  on animated elements. `script-src` stays strict, so injection is still blocked.
- `chrome-extension:` and `moz-extension:` in `script-src` and `connect-src`:
  browser wallets inject their provider into the page. Without these, a strict
  policy can break wallet connect, which for a trading terminal is a total outage.

`frame-ancestors` is dropped from the meta-tag copy because a meta tag cannot
carry it and the browser warns when it tries; clickjacking stays covered by
`X-Frame-Options` and by the header copy of `frame-ancestors`.

## Fair-use identity

The venue's fair-use ledger never persists or logs a raw address. It resolves
the caller in priority order (connected wallet, then a stable client session,
then the source address) and stores only a salted, truncated hash. Chain id is
part of the wallet hash, so the same address on another chain is a different
account context. The source address is always kept separately as an abuse
signal, because a shared office, a phone network and a VPN exit are all one
address and many people. The salt and the enforcement internals are held by the
operator and are not part of this repository.

## What has NOT been audited

- No broad third-party security audit of the contracts or the service has been
  done, and none has covered a mainnet deployment. An independent, exact-scope
  source review passed with zero findings; that is a source review, not an
  industry-wide or mainnet audit.
- Explorer bytecode verification is not done. The X Layer Testnet explorer API
  rejects unauthenticated submissions. Byte-level verification against source is
  done locally by `contracts/scripts/verify-chain.mjs`; the standard-JSON inputs
  are committed at `contracts/deployments/verification/` for a keyed submission.
- The reused `MidnatOracleAnchor` is not byte-verified. It was deployed by a
  different toolchain (its metadata records solc 0.8.36; this repo pins 0.8.26).
  A standard-pipeline rebuild reproduces its length exactly and differs in 35
  bytes, all PUSH0 against DUP1, a compiler-patch encoding difference. That is an
  explanation, not a proof. The verifier instead pins the runtime code hash,
  recomputes the domain separator from the EIP-712 domain, and reads the live
  signer set and threshold on every run.
- Liquidation is not exercised end to end on the shared anchor. It is proven in
  contract tests and an anvil rehearsal, not on X Layer Testnet. Posting a false
  price to force a liquidation would corrupt the live feed the whole product
  reads, so it is not done.
- The single-operator role concentration described above is a known limitation,
  not a reviewed and accepted design for anything beyond this testnet.
