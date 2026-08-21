/**
 * The api-server's read client for the deployed protocol.
 *
 * One client, built from the deployment manifest through
 * @midnat/protocol-client, so the server reads the same contracts at the
 * same addresses the app and the ops scripts do. No address, ABI or RPC URL
 * is written down here.
 *
 * Reads only. Writes stay with the keepers, which hold their own signer.
 */
import { createProtocolPublicClient, PROTOCOL } from "@midnat/protocol-client";
import type { PublicClient } from "viem";

/** Operator override, honoured by every chain worker in this server. */
const RPC_URL = process.env["XLAYER_RPC_URL"]?.trim() || PROTOCOL.rpcUrl;

let client: PublicClient | null = null;

export function protocolReadClient(): PublicClient {
  client ??= createProtocolPublicClient({ rpcUrl: RPC_URL });
  return client;
}

export const PROTOCOL_RPC_URL = RPC_URL;
