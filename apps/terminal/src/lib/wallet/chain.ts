/**
 * Single authoritative network config for MIDNAT (V2 directive section 58, 96).
 *
 * Every piece of network copy, chain id, RPC URL, and explorer link in the app
 * derives from NETWORK below. Nothing else may hardcode "1952", "0x7a0", or
 * testnet URLs. Mainnet readiness: swap ACTIVE_NETWORK to a mainnet entry and
 * every surface (dialog footer, chips, switch prompts, explorer links) follows.
 */

export interface NetworkConfig {
  /** EIP-155 chain id as 0x-prefixed hex, lowercase. */
  chainIdHex: string;
  /** Human label used in all UX copy. Never show the raw numeric id in primary UX. */
  label: string;
  /** True when this deployment points at a test network (drives testnet badges). */
  testnet: boolean;
  /** Params for wallet_addEthereumChain, exactly as wallets expect them. */
  addChainParams: {
    chainId: string;
    chainName: string;
    nativeCurrency: { name: string; symbol: string; decimals: number };
    rpcUrls: string[];
    blockExplorerUrls: string[];
  };
}

const X_LAYER_TESTNET: NetworkConfig = {
  chainIdHex: '0x7a0',
  label: 'X Layer Testnet',
  testnet: true,
  addChainParams: {
    chainId: '0x7a0',
    chainName: 'X Layer testnet',
    nativeCurrency: { name: 'OKB', symbol: 'OKB', decimals: 18 },
    rpcUrls: ['https://testrpc.xlayer.tech/terigon'],
    blockExplorerUrls: ['https://www.okx.com/web3/explorer/xlayer-test'],
  },
};

/** The network MIDNAT currently trades on. */
export const NETWORK: NetworkConfig = X_LAYER_TESTNET;

/** Back-compat constant; prefer NETWORK.chainIdHex in new code. */
export const X_LAYER_CHAIN_ID_HEX = NETWORK.chainIdHex;

/** Normalize a wallet-reported chain id (hex or decimal string) to lowercase hex. */
export function normalizeChainId(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return `0x${raw.toString(16)}`;
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const s = raw.trim().toLowerCase();
  if (s.startsWith('0x')) {
    const n = Number.parseInt(s, 16);
    return Number.isFinite(n) ? `0x${n.toString(16)}` : null;
  }
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? `0x${n.toString(16)}` : null;
}

export function isExpectedChain(chainId: string | null): boolean {
  return normalizeChainId(chainId) === NETWORK.chainIdHex;
}

export function explorerAddressUrl(address: string): string {
  return `${NETWORK.addChainParams.blockExplorerUrls[0]}/address/${address}`;
}

export function explorerTxUrl(hash: string): string {
  return `${NETWORK.addChainParams.blockExplorerUrls[0]}/tx/${hash}`;
}
