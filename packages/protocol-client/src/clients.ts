/**
 * viem clients pointed at the deployed protocol.
 *
 * Reads use the deployment's RPC directly: the chain is the read model, so
 * there is no server in the path that could serve a different number than
 * settlement will use. Writes use the wallet's own EIP-1193 provider, so keys
 * never leave the wallet and MIDNAT never holds a trader credential.
 */
import { createPublicClient, createWalletClient, custom, http, type PublicClient, type WalletClient } from 'viem';

import { PROTOCOL, protocolChain, type Address } from './registry';

/** Minimal EIP-1193 surface; matches what browser wallets expose. */
export interface Eip1193Like {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
}

/**
 * The largest JSON-RPC array this deployment's RPC will answer.
 *
 * MEASURED, not assumed. On 2026-08-19 `testrpc.xlayer.tech` answered a batch
 * of 10 calls and refused 11 with `-32014 too many RPC calls in batch
 * request`. That refusal arrives as ONE error object where a batch client
 * expects an array of results, so viem looks for the response to request 0,
 * finds nothing, and throws "Cannot read properties of undefined (reading
 * 'error')". Every multi-read snapshot died on it while single reads kept
 * working, which is why the vault page read UNREADABLE against a healthy
 * chain and the trade surfaces did not.
 *
 * The cap sits two calls below the measured ceiling so the node tightening
 * its own limit by one does not silently repeat that failure. An oversized
 * read set is split across HTTP requests instead: slower by a round trip,
 * never wrong.
 */
export const MAX_BATCH_CALLS = 8;

export interface PublicClientOptions {
  /** Override the manifest RPC (ops scripts, forks, local anvil). */
  readonly rpcUrl?: string;
  /**
   * Batch eligible reads into one JSON-RPC call. On by default, and always
   * capped at MAX_BATCH_CALLS per request. Pass false for a node whose batch
   * support is unproven.
   */
  readonly batch?: boolean;
}

export function createProtocolPublicClient(options: PublicClientOptions = {}): PublicClient {
  const batch = options.batch ?? true;
  return createPublicClient({
    chain: protocolChain,
    transport: http(options.rpcUrl ?? PROTOCOL.rpcUrl, {
      batch: batch ? { wait: 16, batchSize: MAX_BATCH_CALLS } : false,
      retryCount: 2,
      retryDelay: 200,
      timeout: 20_000,
    }),
  });
}

export function createProtocolWalletClient(provider: Eip1193Like, account: Address): WalletClient {
  return createWalletClient({
    account,
    chain: protocolChain,
    transport: custom(provider as { request: (args: never) => Promise<never> }),
  });
}
