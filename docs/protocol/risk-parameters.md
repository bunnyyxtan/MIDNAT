# Risk Parameters

**Status:** LIVE (running on X Layer Testnet now).
**Chain:** X Layer Testnet, chain id `1952`.
**Source:** `contracts/src/MidnatClearingHouse.sol`,
`contracts/deployments/1952-production.json`.

Every value below is read from the deployed contracts or from
`contracts/deployments/1952-production.json`. Units, the code that reads each value, and
who can change it are stated. Money is E6 (6 decimals of the collateral token),
prices are E8, and `bps` is basis points (`/ 1e4`).

## Deployed addresses

| Role | Address |
| --- | --- |
| Clearing house | `0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d` |
| Vault (mLP) | `0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C` |
| Oracle anchor (v2) | `0xBFC74097D7A356410281e281223D30d362fBdA23` |
| Insurance fund | `0x0022B508a454a86496C5862638AD34563537D6B2` |
| Review gate | `0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b` |
| Collateral (USD₮0) | `0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c` |
| Owner | `0x8aa94E26A369b844cADa4d46F47f189415312556` |
| Pending owner | `0x214690679fF22aec8d63BB82349c6560d9580155` |
| Risk keeper | `0xdCd93F9BAa03172121640DFfF32498f9cbD3a683` |
| Funding keeper | `0x0A8E72BFF3b6f5Fd8805753a28F3e2675772a415` |
| Oracle signer set (2-of-3) | `0x034fb31F3FC6B2aC5aF977D407B3ba390D04B3F0`, `0x0cA83f84F3CfDdc88F54be44e8464abEB6A9CFcF`, `0xd40196c1b4AC8BD14A00c685E00c9A7B63e62d55` |

## Protocol constants

These are compile-time constants and cannot be changed without a redeploy.

| Parameter | Value | Unit | Read by | Changeable |
| --- | --- | --- | --- | --- |
| `MAX_FUNDING_RATE_MILLI_BPS_PER_HOUR` | `1250` | milli-bps/hour (0.0125%/h) | `setFundingRate` clamp | no (constant) |
| `FUNDING_DIVISOR` | `36_000_000_000` | scale | `_fundingOwed`, NAV funding term | no (constant) |
| `MAX_FUTURE_SKEW` | `60` | seconds | `_freshMark` | no (constant) |
| virtual share offset | `6` (10^6) | decimals | `_decimalsOffset` (vault) | no (constant) |
| `MAX_CLAIM_ENTRIES_PER_CALL` | `32` | queue entries | claim processing | no (constant) |

## Global risk parameters

Stored on the clearing house. Changed by the owner via `setGlobalRiskParams`.
The deployed values (from the `globals` block and the recorded owner operation
in `1952-production.json`):

| Parameter | Value | Unit | Read by | Changeable |
| --- | --- | --- | --- | --- |
| `globalOiFactorBps` | `8000` | bps | `openPosition` capacity, `requiredBackingE6` | owner (`setGlobalRiskParams`) |
| `minCollateralE6` | `1000000` (1.000000) | E6 money | `openPosition` | owner (`setGlobalRiskParams`) |
| `minSizeE6` | `1000000` (1.000000) | E6 money | `openPosition` | owner (`setGlobalRiskParams`) |
| `globalMode` | `MODE_NORMAL` (0) at deploy | enum 0/1/2 | every gated path | owner or risk keeper (`setGlobalMode`) |

`minCollateralE6` and `minSizeE6` were lowered from `10000000` to `1000000` by an
owner operation recorded in `1952-production.json` (a 10-unit floor required more NAV than
a faucet user could supply). `setGlobalRiskParams` enforces
`globalOiFactorBps` in `[100, 10000]`, `minCollateralE6 >= 100000`, and
`minSizeE6 >= minCollateralE6`.

## Keeper and signer roles

| Role | Address | Set by | Function |
| --- | --- | --- | --- |
| Owner | `0x8aa94E26A369b844cADa4d46F47f189415312556` | two-step ownership transfer | `Ownable2Step` |
| Pending owner | `0x214690679fF22aec8d63BB82349c6560d9580155` | current owner | `Ownable2Step` |
| Risk keeper | `0xdCd93F9BAa03172121640DFfF32498f9cbD3a683` | owner | `setRiskKeeper` |
| Funding keeper | `0x0A8E72BFF3b6f5Fd8805753a28F3e2675772a415` | owner | `setFundingKeeper` |
| Oracle signer set (2-of-3) | `0x034fb31F3FC6B2aC5aF977D407B3ba390D04B3F0`, `0x0cA83f84F3CfDdc88F54be44e8464abEB6A9CFcF`, `0xd40196c1b4AC8BD14A00c685E00c9A7B63e62d55` | anchor owner | `setSigners` / threshold (anchor v2) |

The risk keeper can set market and global modes. The funding keeper can post
funding rates (clamped, see [funding.md](./funding.md)). The oracle anchor
accepts a price report only when it carries a 2-of-3 threshold of valid
signatures from this signer set; no single key's report passes `verify` alone.

## Per-market parameters

Each market holds a `MarketParams` struct. Only the owner lists a market
(`listMarket`) or edits its parameters (`setMarketParams`), except the market
mode which the owner or risk keeper sets (`setMarketMode`). The deployed values
(from the `markets` block in `1952-production.json`):

| Parameter | AAPL | GOOGL | NVDA | TSLA | HOOD | Unit | Read by |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tier | STANDARD | STANDARD | ELEVATED | ELEVATED | HIGH | label | (metadata) |
| `maxLeverageX` | 25 | 25 | 20 | 20 | 15 | x | `openPosition` |
| `maintenanceMarginBps` | 100 | 100 | 125 | 125 | 150 | bps | liquidation, `maintenanceMarginE6` |
| `openFeeBps` | 8 | 8 | 10 | 10 | 12 | bps | `openPosition` |
| `closeFeeBps` | 8 | 8 | 10 | 10 | 12 | bps | `closePosition` |
| `liqFeeBps` | 20 | 20 | 25 | 25 | 30 | bps | `liquidate` |
| `baseSpreadBps` | 2 | 2 | 3 | 3 | 5 | bps | `_execPrice` |
| `impactScaleBps` | 50 | 50 | 70 | 70 | 100 | bps | `_execPrice` |
| `impactMaxBps` | 25 | 25 | 30 | 30 | 40 | bps | `_execPrice` |
| `marketOiFactorBps` | 4000 | 4000 | 3000 | 3000 | 2000 | bps | `openPosition` market cap |
| `sideOiFactorBps` | 6000 | 6000 | 6000 | 6000 | 6000 | bps | `openPosition` side cap |
| `maxConfidenceBps` | 500 | 500 | 400 | 400 | 300 | bps | `_freshMark` |
| `maxPriceAgeSec` | 120 | 120 | 120 | 120 | 120 | seconds | `_freshMark` |

Symbol keys (`keccak256(bytes(symbol))`):

| Symbol | symbolKey |
| --- | --- |
| AAPL | `0x3a54a9a690616fbc26cfc409bf11f89d51f1d57a4ab2791fb86026cee74ed2f3` |
| GOOGL | `0x5480d4740314d9a5fa65eac6dab758c3c95d65be45311b45c3551575d760e7d8` |
| NVDA | `0xe108948b9667048232851f26a1427d3a908b22da622562906ca50ea536c2ecfb` |
| TSLA | `0x0a8f1f385fed9c77a2e0daa363ccc865e971bdbe4458bb570cc0acb068d7c0f2` |
| HOOD | `0xc72abec7fca8547f25e527c4454eab0d797478d853b33356c73f6bfa685a411c` |

`setMarketParams` validation bounds (`_validateParams`): `maxLeverageX` in
`[2, 100]`, `maintenanceMarginBps` in `[10, 500]` with
`maintenanceMarginBps * maxLeverageX < 1e4`, `openFeeBps` and `closeFeeBps` at
most `100`, `liqFeeBps` at most `200`, `baseSpreadBps` at most `50`,
`impactScaleBps` at most `1000`, `impactMaxBps` at most `200`,
`marketOiFactorBps` at most `10000`, `sideOiFactorBps` in `(0, 10000]`,
`maxConfidenceBps` at most `10000`, `maxPriceAgeSec` in `[15, 900]`.

## Related

- [clearing-house.md](./clearing-house.md): where these parameters gate opens and closes.
- [vault.md](./vault.md): the OI factor and required backing.
- [funding.md](./funding.md): the funding clamp and keeper.
- [liquidation.md](./liquidation.md): maintenance margin and the liquidation fee.
