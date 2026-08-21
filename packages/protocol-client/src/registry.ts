/**
 * The deployment registry, typed.
 *
 * LAW: no address, chain id, RPC URL, symbol key or collateral decimal may be
 * written down anywhere else in the client. They all come from the manifest
 * the deploy script wrote, so a redeployment moves every surface at once and
 * a copy-pasted address cannot drift out of sync with the chain.
 *
 * Runtime protocol parameters (minimums, leverage caps, fees, capacity
 * factors, oracle bounds) are deliberately NOT re-exported here as current
 * truth even though the manifest records what they were set to at deploy time.
 * Those are live contract state that an owner transaction can change; the
 * client reads them from the chain. The manifest is the address book, not the
 * rule book.
 *
 * LAUNCH STATE is the sharpest example: launch can be activated on chain after
 * deployment, so the manifest's launch fields are historical deploy-time
 * evidence, not runtime state. They are exported below only under explicit
 * *AtDeployment names; whether launch is open NOW is read live from the
 * clearing house (readProtocolState / readLaunchEnabled).
 */
import deployment from '@midnat/contracts/deployments/1952-production.json';
import release from '@midnat/contracts/deployments/1952-release.json';
import { defineChain, type Chain, type Hex } from 'viem';

if (
  release.chainId !== deployment.chainId ||
  release.manifest !== '1952-production.json'
) {
  throw new Error('The chain-1952 release selector does not select the imported manifest.');
}

export type Address = `0x${string}`;

const address = (value: string): Address => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`Deployment manifest holds a malformed address: ${value}`);
  }
  return value as Address;
};

const hex32 = (value: string): Hex => {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`Deployment manifest holds a malformed symbol key: ${value}`);
  }
  return value as Hex;
};

export interface RegistryMarket {
  readonly symbol: string;
  readonly symbolKey: Hex;
  readonly tier: string;
}

const markets: readonly RegistryMarket[] = deployment.markets.map((m) => ({
  symbol: m.symbol,
  symbolKey: hex32(m.symbolKey),
  tier: m.tier,
}));

/** Explorer for the deployed chain. One explorer across app and landing. */
const EXPLORER_BASE = 'https://www.okx.com/web3/explorer/xlayer-test';

export const PROTOCOL = {
  chainId: deployment.chainId,
  chainIdHex: `0x${deployment.chainId.toString(16)}` as Hex,
  networkLabel: 'X Layer Testnet',
  isTestnet: true,
  rpcUrl: deployment.rpcUrl,
  explorerBase: EXPLORER_BASE,
  /** Native token: what gas is paid in. Never the collateral. */
  gasSymbol: 'OKB',
  gasDecimals: 18,
  collateral: {
    address: address(deployment.collateral.address),
    symbol: deployment.collateral.symbol,
    name: deployment.collateral.name,
    decimals: deployment.collateral.decimals,
    isMock: deployment.collateral.mock,
  },
  clearingHouse: address(deployment.contracts.clearingHouse.address),
  vault: address(deployment.contracts.vault.address),
  insuranceFund: address(deployment.contracts.insuranceFund.address),
  reviewGate: address(deployment.contracts.reviewGate.address),
  oracleAnchor: address(deployment.contracts.oracleAnchor.address),
  oracleVersion: deployment.contracts.oracleAnchor.version,
  oracleSignerSetHash: hex32(deployment.contracts.oracleAnchor.signerSetHash),
  oracleThreshold: deployment.contracts.oracleAnchor.threshold,
  oracleSigners: deployment.contracts.oracleAnchor.signers.map(address),
  owner: address(deployment.roles.owner),
  pendingOwner: address(deployment.roles.pendingOwner),
  fundingKeeper: address(deployment.roles.fundingKeeper),
  riskKeeper: address(deployment.roles.riskKeeper),
  launchAuthority: address(deployment.roles.launchAuthority),
  reviewAuthority: address(deployment.roles.reviewAuthority),
  /**
   * Launch state AT DEPLOY TIME, not now. Recorded so the manifest stays a
   * faithful record of what the deploy script wrote, but it is NOT current
   * truth: launch can be activated on chain after deployment. Anything that
   * gates a write or a control must read live launchEnabled from the clearing
   * house (readProtocolState / useProtocolChain), never these fields. The name
   * carries the warning so a copy-paste cannot mistake historical evidence for
   * runtime state.
   */
  launchEnabledAtDeployment: deployment.launch.enabled,
  launchReviewDigestAtDeployment: hex32(deployment.launch.reviewDigest),
  markets,
} as const;

/**
 * Collateral token units per E6 unit of protocol money. The clearing house
 * keeps every balance in E6 and converts once at the custody boundary; the
 * client must use the same scale or a deposit is off by three orders of
 * magnitude.
 */
export const ASSET_SCALE_E6 = 10n ** BigInt(PROTOCOL.collateral.decimals - 6);

if (PROTOCOL.collateral.decimals < 6) {
  throw new Error(
    `Collateral has ${PROTOCOL.collateral.decimals} decimals; the clearing house requires at least 6.`,
  );
}

/** viem chain for read clients and for wallet_addEthereumChain. */
export const protocolChain: Chain = defineChain({
  id: PROTOCOL.chainId,
  name: PROTOCOL.networkLabel,
  nativeCurrency: { name: PROTOCOL.gasSymbol, symbol: PROTOCOL.gasSymbol, decimals: PROTOCOL.gasDecimals },
  rpcUrls: { default: { http: [PROTOCOL.rpcUrl] } },
  blockExplorers: { default: { name: 'OKX X Layer explorer', url: PROTOCOL.explorerBase } },
  testnet: PROTOCOL.isTestnet,
});

const KEY_BY_SYMBOL = new Map(markets.map((m) => [m.symbol.toUpperCase(), m.symbolKey]));
const SYMBOL_BY_KEY = new Map(markets.map((m) => [m.symbolKey.toLowerCase(), m.symbol]));

/** null means "this deployment does not list that market", never a guess. */
export function symbolKeyFor(symbol: string): Hex | null {
  return KEY_BY_SYMBOL.get(symbol.trim().toUpperCase()) ?? null;
}

export function symbolForKey(key: Hex | string): string | null {
  return SYMBOL_BY_KEY.get(String(key).toLowerCase()) ?? null;
}

export function isListedMarket(symbol: string): boolean {
  return KEY_BY_SYMBOL.has(symbol.trim().toUpperCase());
}

export function explorerTxUrl(hash: string): string {
  return `${PROTOCOL.explorerBase}/tx/${hash}`;
}

export function explorerAddressUrl(addr: string): string {
  return `${PROTOCOL.explorerBase}/address/${addr}`;
}
