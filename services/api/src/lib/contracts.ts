/**
 * Midnat contract registry.
 *
 * The single committed source of truth for every Midnat contract address on
 * every chain the protocol touches. Before this module existed, the deployed
 * anchor address lived only in an environment variable, which meant the repo
 * could not answer "what is deployed, and where" without a running server.
 *
 * Rules:
 *  - Addresses are committed here. A deploy is not finished until its address
 *    lands in this file.
 *  - `deploymentBlock` is mandatory. Every economic contract must be replayable
 *    from its deployment block, so the database can be wiped and rebuilt from
 *    chain without losing economic state.
 *  - The chain-1952 release selector pins the candidate manifest. Environment
 *    variables may repeat its address for deployment configuration, but the
 *    anchor writer rejects any mismatch rather than following a second graph.
 *  - `null` means "not deployed yet". It never means "pretend it is there".
 */

export const X_LAYER_TESTNET_CHAIN_ID = 1952;

export const X_LAYER_TESTNET = {
  chainId: X_LAYER_TESTNET_CHAIN_ID,
  name: "X Layer Testnet",
  rpcUrl: "https://testrpc.xlayer.tech/terigon",
  explorerTx: "https://www.okx.com/web3/explorer/xlayer-test/tx/",
  explorerAddress: "https://www.okx.com/web3/explorer/xlayer-test/address/",
  /** Native gas token. Faucet: https://web3.okx.com/xlayer/faucet (max 0.2/claim). */
  gasSymbol: "OKB",
} as const;

export interface ContractEntry {
  /** Committed deployed address, or null when the contract does not exist yet. */
  address: string | null;
  /** Block the contract was deployed at; indexers replay from here. */
  deploymentBlock: number | null;
  /** Environment variable permitted to override `address`. */
  envOverride?: string;
  /** What this contract is authoritative for. */
  role: string;
}

/**
 * Verified on-chain ERC-20s on X Layer Testnet (chain 1952).
 *
 * A token earns an entry here only by direct eth_call against the testnet RPC.
 * `usable` records whether the contract actually behaves as an ERC-20 that can
 * hold and move a balance. A token can be "deployed" and still be useless.
 *
 * The ADDRESS is the canonical asset identity. Symbols are display strings and
 * are never the thing we key decisions on: three different contracts on this
 * chain answer symbol() with a USD-stablecoin ticker.
 */
export const TESTNET_TOKENS = {
  /**
   * Midnat's committed collateral asset. Note the symbol is "USD₮0" with
   * U+20AE (TUGRIK SIGN), not the ASCII "USDT0". They are different strings
   * and only this one names a real contract.
   */
  "USD₮0": {
    address: "0x9e29b3AaDa05Bf2D2c827Af80Bd28Dc0b9b4FB0c",
    symbol: "USD₮0",
    name: "USD₮0",
    decimals: 6,
    usable: true,
    verifiedAt: "2026-08-17",
    verifiedBy:
      "eth_call on chain 1952: name/symbol/decimals/totalSupply/balanceOf read; " +
      "approve and transfer return true; transferFrom dispatches and enforces " +
      "allowances (reverts ERC20InsufficientAllowance); transfer from an empty " +
      "account reverts ERC20InsufficientBalance; transfer to address(0) reverts " +
      "ERC20InvalidReceiver. Implementation 0x73406f06efcbfabd8437196abd8a213b26452510.",
  },
  /**
   * Deployed and ERC-20 shaped, but totalSupply() is 0: no USDC has ever been
   * minted on this chain and the faucet holds none, so no account can obtain
   * any. masterMinter is a third party (0xe158...3a7a), so Midnat cannot mint
   * it either. Kept here so it is not re-proposed as collateral.
   */
  USDC: {
    address: "0x74b7f16337b8972027f6196a17a631ac6de26d22",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    usable: false,
    verifiedAt: "2026-08-17",
    verifiedBy:
      "eth_call on chain 1952: symbol/name/decimals read, but totalSupply() == 0 " +
      "and the faucet holds 0. Unobtainable, therefore unusable as collateral.",
  },
  /**
   * Faucet-dispensable and fully functional, but NOT Midnat's collateral. Also
   * note the address below is the faucet's USDG deployment; Paxos documents a
   * DIFFERENT X Layer testnet USDG (0xF0863D7A...) that the faucet holds none
   * of. Recorded so the two are never conflated.
   */
  USDG: {
    address: "0xA78E2baaBaf5c4f36b7Fc394725Deb68D332EeC1",
    symbol: "USDG",
    name: "Global Dollar",
    decimals: 6,
    usable: true,
    verifiedAt: "2026-08-17",
    verifiedBy:
      "eth_call on chain 1952: symbol/name/decimals/totalSupply/balanceOf read; " +
      "observed dispensed by the X Layer faucet.",
  },
} as const;

export type TestnetTokenKey = keyof typeof TESTNET_TOKENS;

/**
 * The collateral token Midnat settles in: USD₮0, by contract address.
 *
 * COMMITTED 2026-08-17 as the canonical settlement asset identity. This fixes
 * WHICH asset the economic layer custodies. As of the same day the vault and
 * clearing house below are deployed on X Layer Testnet and hold real USD₮0, so
 * custody exists, on a test chain, with test funds, and no guarantee beyond
 * what the contracts themselves enforce.
 *
 * Historical correction: earlier revisions of this file and of
 * MIDNAT-ECONOMIC-MODEL.md stated that the ASCII name "USDT0" named no token on
 * X Layer Testnet. That conclusion came from checking wrong addresses. The real
 * asset is USD₮0 (U+20AE) at the address above, verified end to end. The two
 * candidates those revisions named were both dead ends: USDC has zero supply,
 * and 0xFFC95faa... is Arbitrum Sepolia's USDG, whose bytecode at the same
 * address on this chain reverts on totalSupply() and balanceOf().
 */
export const COLLATERAL_TOKEN: TestnetTokenKey | null = "USD₮0";

/** The committed collateral asset's full registry entry. */
export const COLLATERAL = TESTNET_TOKENS[COLLATERAL_TOKEN];

export const CONTRACTS: Record<string, ContractEntry> = {
  /**
   * Price anchor. Signer registry plus per-symbol latest signed price.
   * Holds no value: no payable path, no token custody, no position state.
   */
  oracleAnchor: {
    address: "0xBFC74097D7A356410281e281223D30d362fBdA23",
    deploymentBlock: 38816472,
    envOverride: "ANCHOR_CONTRACT_ADDRESS",
    role: "Immutable 2-of-3 quorum price anchoring only. Custodies nothing.",
  },
  /**
   * P1: LP capital custody, share accounting and NAV (net of trader liability).
   *
   * Deployed 2026-08-21 alongside the limit-order clearing house. Constructor
   * took the collateral address above; wired one-shot to the clearing house
   * below. The vault had to be redeployed because `wireClearingHouse` is
   * one-shot: a new clearing house cannot be wired to the old vault. Full
   * deployment record, including every transaction hash, is in
   * contracts/deployments/1952-release.json; the deployments it replaces are in
   * SUPERSEDED_DEPLOYMENTS below.
   */
  vault: {
    address: "0xF0e82D9E18FF5874A063DE40Dc95Ad7D757F8b3C",
    deploymentBlock: 38847789,
    role: "LP capital custody, shares and NAV",
  },
  insuranceFund: {
    address: "0x0022B508a454a86496C5862638AD34563537D6B2",
    deploymentBlock: 38847794,
    role: "Ring-fenced insurance reserve, deferred payout cover and bad-debt ledger",
  },
  reviewGate: {
    address: "0x2EAA5a3347021A48714D1Fe1ea49fE7820adB04b",
    deploymentBlock: 38847800,
    role:
      "Independent reviewed-release authorization; launch stays locked until the exact reviewed digest is approved",
  },
  /**
   * P1: trader collateral custody, canonical positions, settlement and
   * liquidation.
   *
   * Trader collateral deliberately lives here rather than in a separate
   * collateral manager: collateral and position state mutate together on every
   * open, close, funding accrual and liquidation, so splitting them would add
   * cross-contract calls and a reentrancy surface on the hottest path in
   * exchange for modularity that a three-contract graph does not need.
   * See MIDNAT-ECONOMIC-MODEL.md section 9.
   */
  clearingHouse: {
    address: "0x4cF606A1f6866AbC0c40ED1B22e8691c8F7D852d",
    deploymentBlock: 38847800,
    role: "Trader collateral, canonical positions, settlement, liquidation and resting limit orders",
  },
};

/**
 * Deployments that this chain has moved on from.
 *
 * These addresses are NOT canonical and nothing in the product may read prices,
 * positions or NAV from them. They are recorded because deleting them would
 * make the migration unauditable, and because value belonging to real accounts
 * is still held there: the old contracts remain deployed, unpaused and fully
 * callable, so every LP share and every open position can still be redeemed or
 * closed directly against them.
 *
 * A reader that finds one of these addresses in evidence, a report or a git
 * history entry is looking at the superseded deployment, not at a second
 * canonical one.
 */
export interface SupersededDeployment {
  readonly chainId: number;
  readonly vault: string;
  readonly clearingHouse: string;
  /** Block at which the state carried over to this record was read. */
  readonly snapshotBlock: number;
  readonly supersededOn: string;
  readonly reason: string;
  /** What a holder must do to recover value left behind. */
  readonly recovery: string;
}

export const SUPERSEDED_DEPLOYMENTS: readonly SupersededDeployment[] = [
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0x2604b06Bf0f313852BEc2b75dDa4Ba538A1E78b2",
    clearingHouse: "0x1c2f5B79E3d74A4A0e502aDE10A1FC7D5b6cA0E9",
    snapshotBlock: 38847733,
    supersededOn: "2026-08-21",
    reason:
      "Passed exact-scope review, activation and a fully reconciled 20 USD₮0 live-fire, then moved back to CLOSE_ONLY when post-live verification found the protocol client still imported the previous manifest filename.",
    recovery:
      "The unwind left zero positions, trader custody, claims and LP shares. One USD₮0 base unit remains in the vault as the certified rounding residue and has no outstanding share claim.",
  },
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0xf331505C4B906512Bbc573A3c7Db5c0Fd7854013",
    clearingHouse: "0x66253cFf6373d5aaE1840A0E21C58E84d808d897",
    snapshotBlock: 38846481,
    supersededOn: "2026-08-21",
    reason:
      "The immutable launch and review authorities did not match the surviving protected keyfiles, so this graph can never be safely activated.",
    recovery:
      "It remained launch-locked and accepted no value. Do not fund or activate it.",
  },
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0x02ee6eB874CD8bE5526b7F96e5d5220b807a9Ad9",
    clearingHouse: "0x4A5924E04f0F6256f61C9d64b6d4A938a1D5262E",
    snapshotBlock: 38816471,
    supersededOn: "2026-08-21",
    reason:
      "Burn-locked review authority made activation permanently impossible; replaced by the fresh locked graph selected in 1952-release.json.",
    recovery:
      "State does not migrate across deployments. This burn-locked graph accepted no new value.",
  },
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0x189cDa993E7ef6916742724870D057EA21062EA4",
    clearingHouse: "0x389787437653352c980D4FA054FFEA559D335e44",
    snapshotBlock: 38807272,
    supersededOn: "2026-08-21",
    reason:
      "Replaced by bytecode whose constructor has no active-start parameter; every graph must pass reviewer approval and launch governance after deployment.",
    recovery:
      "State does not migrate across deployments. This superseded graph was itself deployed burn-locked and accepted no new value.",
  },
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0xFbA3BC09b554095F2769F06bd3B94bb1b6ef9a7e",
    clearingHouse: "0x9e69f966D0E8cf2EcFB61020c8eAa45BafDE16AB",
    snapshotBlock: 38806430,
    supersededOn: "2026-08-21",
    reason:
      "Replaced by the graph whose clearing house creates the exact review-gate implementation internally, so a deployer cannot inject a permissive gate.",
    recovery:
      "State does not migrate across deployments. The superseded burn-locked graph remains permanently non-activatable and accepted no new value.",
  },
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0x6df6C8e5411A252F3135d23c3bf37f2a7c8a01Fa",
    clearingHouse: "0xa792b2b5870Cb14A27c47D5D1cB48346C694da0B",
    snapshotBlock: 38805515,
    supersededOn: "2026-08-21",
    reason:
      "Replaced by the graph whose launch activation is enforced by a separate on-chain review gate.",
    recovery:
      "State does not migrate across deployments. The superseded launch-locked graph remains callable for exits; it accepted no new value.",
  },
  {
    chainId: X_LAYER_TESTNET_CHAIN_ID,
    vault: "0xdef6c364C2446894C622107223aa4AaA08bd74b5",
    clearingHouse: "0x4F470bb282f4d31c8071D6Ec05C6bfE47E79181C",
    snapshotBlock: 38773143,
    supersededOn: "2026-08-20",
    reason:
      "Replaced by the clearing house that implements resting limit orders. " +
      "The vault moved with it because MidnatVault.wireClearingHouse is one-shot.",
    recovery:
      "State does not migrate across deployments and was not moved. The superseded " +
      "contracts stay deployed and callable: LP holders redeem shares against the old " +
      "vault, and position owners close against the old clearing house. Nothing was " +
      "burned, paused or swept. Full pinned state is in " +
      "evidence/migration/pre-migration-snapshot.json.",
  },
];

/** Resolve an entry's effective address, honouring an env override. */
export function resolveAddress(key: string): {
  address: string | null;
  source: "committed" | "env-override" | "unset";
  overridden: boolean;
} {
  const entry = CONTRACTS[key];
  if (!entry) return { address: null, source: "unset", overridden: false };
  const override = entry.envOverride
    ? (process.env[entry.envOverride] ?? "").trim()
    : "";
  if (override) {
    return {
      address: override,
      source: "env-override",
      overridden:
        entry.address !== null &&
        entry.address.toLowerCase() !== override.toLowerCase(),
    };
  }
  return {
    address: entry.address,
    source: entry.address ? "committed" : "unset",
    overridden: false,
  };
}

/** True once a contract that can actually hold value is deployed. */
export function hasEconomicLayer(): boolean {
  return (
    resolveAddress("vault").address !== null &&
    resolveAddress("clearingHouse").address !== null
  );
}
