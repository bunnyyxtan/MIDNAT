/**
 * The app's connection to the deployed protocol.
 *
 * Reads go through one shared public client so every surface sees the same
 * chain at the same cost. Writes go through a wallet client built from the
 * live session provider, never from a re-detected wallet, so the account that
 * signs is the account the user connected.
 */
import {
  createProtocolPublicClient,
  createProtocolWalletClient,
  PROTOCOL,
  type Address,
} from '@midnat/protocol-client';
import { NETWORK, normalizeChainId } from '@/lib/wallet/chain';

/** One client for the whole app: batched multicall, shared cache. */
let publicClientSingleton: ReturnType<typeof createProtocolPublicClient> | null = null;

export function protocolPublicClient() {
  publicClientSingleton ??= createProtocolPublicClient();
  return publicClientSingleton;
}

export type ProtocolPublicClient = ReturnType<typeof protocolPublicClient>;

export interface Eip1193Like {
  request: (args: { method: string; params?: unknown[] | object }) => Promise<unknown>;
}

export function protocolWalletClient(provider: Eip1193Like, account: Address) {
  return createProtocolWalletClient(provider, account);
}

/**
 * The deployment and the app's network config must describe the same chain.
 * If they ever disagree, the UI would send a user to the wrong network with
 * confident copy, so this is checked once at module load and loudly.
 */
const configuredChainId = normalizeChainId(NETWORK.chainIdHex);
if (configuredChainId !== `0x${PROTOCOL.chainId.toString(16)}`) {
  throw new Error(
    `Network config (${NETWORK.chainIdHex}) does not match the protocol deployment (chain ${PROTOCOL.chainId}). ` +
      'One of contracts/deployments or src/lib/wallet/chain.ts is wrong.',
  );
}

export { PROTOCOL };
export type { Address };
