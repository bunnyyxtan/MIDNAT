# X Layer Testnet deployment

Chain id 1952. RPC `https://testrpc.xlayer.tech/terigon`. Explorer:
`https://www.okx.com/web3/explorer/xlayer-test`.

The machine readable manifest is
[`contracts/deployments/1952-production.json`](../../contracts/deployments/1952-production.json). It
is the file the applications, the tests and the scripts all read, so nothing in
this repository can quietly disagree with it. The narrative record of the
deployment run, including verification, is
[DEPLOYMENT-RECORD.md](DEPLOYMENT-RECORD.md).

## Addresses

| What | Address | Deployment block |
| --- | --- | --- |
| MidnatClearingHouse | `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d` | 38847800 |
| MidnatVault (mLP) | `0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C` | 38847789 |
| MidnatOracleAnchor (v2) | `0xBFC74097D7A356410281e281223D30d362fBdA23` | 38816472 (reused) |
| MidnatInsuranceFund | `0x0022B508a454a86496C5862638AD34563537D6B2` | 38847794 |
| ReviewGate | `0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b` | 38847800 |
| Collateral, USD₮0, 6 decimals | `0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c` | canonical testnet token |

Roles are recorded in the manifest: owner `0x8aa94E26A369b844cADa4d46F47f189415312556`
(pending transfer to `0x214690679fF22aec8d63BB82349c6560d9580155`), risk keeper
`0xdCd93F9BAa03172121640DFfF32498f9cbD3a683`, funding keeper
`0x0A8E72BFF3b6f5Fd8805753a28F3e2675772a415`. The oracle anchor verifies price
reports against a 2-of-3 signer set:
`0x034fb31F3FC6B2aC5aF977D407B3ba390D04B3F0`,
`0x0cA83f84F3CfDdc88F54be44e8464abEB6A9CFcF` and
`0xd40196c1b4AC8BD14A00c685E00c9A7B63e62d55`.

The collateral token is the canonical testnet USD₮0, not a token this project
minted. Its symbol carries U+20AE, so an ASCII search for "USDT0" will not find
it.

## Listed markets

AAPL, GOOGL, NVDA, TSLA and HOOD. Each was listed in its own transaction, all
recorded in the manifest with the resulting symbol key. A symbol that is not
listed reverts on open, which is why an unlisted ticker cannot be traded by
guessing its key.

## Verifying it yourself

```bash
export RPC=https://testrpc.xlayer.tech/terigon

# One JSON document of everything the clearing house and vault hold right now.
scripts/verify/chain-truth.sh

# The anchor threshold enforced for every accepted report.
cast call 0xBFC74097D7A356410281e281223D30d362fBdA23 'threshold()(uint256)' --rpc-url $RPC

# The vault's own accounting, in USD₮0 units of 1e6.
cast call 0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C 'totalAssets()(uint256)' --rpc-url $RPC
```

Reproducing the bytecode from source is covered in
[DEPLOYMENT-RECORD.md](DEPLOYMENT-RECORD.md), which also records why the oracle
anchor's runtime code is not byte identical to a build from this repository: it
was deployed by an earlier run with a different compiler configuration, and the
difference is 35 zero push opcodes.

## Deployment status

The canonical contracts form a complete, independently verifiable protocol
deployment on X Layer Testnet. The release manifest and verification scripts let
reviewers reproduce the active addresses, bytecode, signer threshold and vault
accounting directly from the chain. This is a testnet deployment: the collateral
token is the canonical testnet USD₮0 and testnet balances have no monetary value.

The permissionless liquidation function is deployed and live on chain and is
covered by the canonical Foundry suite: exact-boundary, funding-drift,
underwater-shortfall, stale-oracle refusal and invariant coverage. Assurance
scope and administrative controls are documented in
[SECURITY.md](../../SECURITY.md). Release certification pins a source revision
and deployment manifest; the chain remains authoritative for live contract
state.

Mainnet scale is an institutional readiness program covering liquidity depth,
insurance capitalization, market-making partnerships, distributed operations,
external assurance, production monitoring, and X Layer distribution. The current
deployment remains X Layer Testnet; any real-value launch is subject to those
independent readiness gates.
