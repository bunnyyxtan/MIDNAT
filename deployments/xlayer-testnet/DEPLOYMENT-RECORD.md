# Canonical X Layer Testnet deployment record

This record describes the current MIDNAT deployment on X Layer Testnet, chain
id 1952. The machine-readable authority is
[`contracts/deployments/1952-production.json`](../../contracts/deployments/1952-production.json),
locked by `contracts/deployments/1952-release.json` at SHA-256
`7fdec066284d2eb50994a9046ca6963c4f7740339b6535b1871bbc69e8a9cd4a`.
X Layer state remains the economic authority.

## Contracts

| Contract | Address | Block | Deployment transaction |
| --- | --- | ---: | --- |
| MidnatOracleAnchor v2 | `0xBFC74097D7A356410281e281223D30d362fBdA23` | 38816472 | reused threshold anchor |
| MidnatVault | `0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C` | 38847789 | `0x32fd3de89fa082d3bc752e7dc12548d81b73b0c017f796be73e0f83b1694e25d` |
| MidnatInsuranceFund | `0x0022B508a454a86496C5862638AD34563537D6B2` | 38847794 | `0x7ed64602659299b613a12d44ff6c758952728500d1d1bed106ed993d5d384907` |
| MidnatClearingHouse | `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d` | 38847800 | `0xc5f177281a09f8d0fefa3ae4307261f50a1e02ca4511bb21a823a024e36ac95d` |
| ReviewGate | `0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b` | 38847800 | created with the clearing house |
| USD₮0 collateral | `0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c` | existing | canonical 6-decimal testnet token |

The oracle anchor verifies a 2-of-3 signer threshold. The independent review
covered the exact 105-file release scope and returned zero findings. That is
exact-scope testnet review evidence, not a broad industry audit or mainnet
certification.

## Listed markets

AAPL, GOOGL, NVDA, TSLA and HOOD are listed in the canonical manifest, each
with its own symbol key, risk parameters, listing transaction and block.

## Release state

The canonical testnet graph was independently reviewed, activated and exercised
with a real open/close testnet trade. Testnet collateral has no monetary value.
A mainnet or real-value deployment remains blocked pending the unresolved
requirements in the security documentation.