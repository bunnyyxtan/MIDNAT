/**
 * Midnat oracle V2 report/signing model.
 *
 * This is the production, value-bearing path. It mirrors MidnatOracleAnchorV2
 * (contracts/src/MidnatOracleAnchorV2.sol) EXACTLY -- the contract is the
 * authority for every field, bound, and hash, and this module is only correct
 * insofar as it reproduces what the contract verifies on chain:
 *
 *  - EIP-712 domain bound to the EXACT deployed contract: name "Midnat Oracle",
 *    version "2", the deployment chainId, and verifyingContract = the anchor
 *    address. A signature made for one contract cannot be replayed against
 *    another, because the domain separator differs.
 *  - PriceReport carries observedAt, validUntil, an EXACT per-market sequence
 *    (previous + 1), and the contract's own signerSetHash. A report that does
 *    not name the deployed signer set is rejected on chain (BadSignerSetHash).
 *  - Anchoring requires a QUORUM: at least `threshold` signatures from distinct
 *    approved signers, and the contract requires them SORTED STRICTLY ASCENDING
 *    by recovered signer address (SignaturesNotSorted otherwise).
 *
 * THE TRUST BOUNDARY THIS MODULE DRAWS.
 *
 * A production anchor has independent signers. One API process is NOT expected
 * to hold every signer key -- that would defeat the point of a threshold. So
 * the signing input here is EXPLICIT and pluggable: this module builds the
 * report and the digest, and accepts signatures produced elsewhere (an HSM, a
 * co-signer service, an offline ceremony). It aggregates them, checks each
 * against the report digest and the approved signer set, sorts them the way the
 * contract demands, and enforces the threshold.
 *
 * If the quorum is not present, it FAILS CLOSED: no partially-signed report is
 * ever emitted, because the contract would reject it and a fail-open path would
 * burn gas on a guaranteed revert while claiming to be anchoring.
 *
 * A single-process multi-key mode exists ONLY for test and rehearsal, where one
 * process legitimately holds several keys to exercise the sort/threshold logic
 * end to end. It is gated behind an explicit configuration and is never the
 * production path.
 *
 * This module does not read, log, or expose any secret. Keys enter only through
 * the caller-supplied signing function or the explicit rehearsal wallets, and
 * neither the reports nor the errors it produces carry key material.
 */
import {
  TypedDataEncoder,
  Wallet,
  getAddress,
  isAddress,
  verifyTypedData,
  type TypedDataDomain,
  type TypedDataField,
} from "ethers";

/** Contract constants, copied from MidnatOracleAnchorV2. Bounds are re-checked
 * here so a bad report is caught before it costs gas, not only on chain. */
export const V2 = {
  // brand-contract: allow-invalid-name:start
  // Immutable EIP-712 domain deployed on chain; changing its case invalidates signatures.
  DOMAIN_NAME: "Midnat Oracle",
  // brand-contract: allow-invalid-name:end
  DOMAIN_VERSION: "2",
  MAX_SIGNERS: 16,
  MAX_BATCH_SIZE: 32,
  /** seconds observedAt may lead chain time (MAX_FUTURE_SKEW). */
  MAX_FUTURE_SKEW: 60,
  /** seconds validUntil may lead observedAt (MAX_REPORT_VALIDITY = 5 minutes). */
  MAX_REPORT_VALIDITY: 5 * 60,
  MAX_SYMBOL_BYTES: 32,
  MAX_CONFIDENCE_BPS: 10_000,
} as const;

/**
 * EIP-712 PriceReport type. Field order and types are byte-for-byte the
 * REPORT_TYPEHASH the contract hashes; changing either changes the digest and
 * every signature stops verifying on chain.
 */
export const V2_REPORT_TYPES: Record<string, TypedDataField[]> = {
  PriceReport: [
    { name: "symbol", type: "string" },
    { name: "price", type: "uint256" }, // 1e8 fixed point
    { name: "confidenceBps", type: "uint256" },
    { name: "observedAt", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "sequence", type: "uint64" },
    { name: "signerSetHash", type: "bytes32" },
  ],
};

/** Human-readable type string, published alongside status for verifiers. */
export const V2_REPORT_TYPE_STRING =
  "PriceReport(string symbol,uint256 price,uint256 confidenceBps," +
  "uint64 observedAt,uint64 validUntil,uint64 sequence,bytes32 signerSetHash)";

/**
 * The report as signed. Numeric fields are strings so an exact uint256/uint64
 * value survives JSON and equals what the contract abi.encodes; a JS number
 * would silently lose precision on price (1e8 fixed point).
 */
export interface V2Report {
  symbol: string;
  /** 1e8 fixed point, decimal string. */
  price: string;
  confidenceBps: string;
  /** source observation time, unix seconds. */
  observedAt: string;
  /** last chain second the report may be anchored, unix seconds. */
  validUntil: string;
  /** exactly previous on-chain sequence + 1 for this symbol. */
  sequence: string;
  /** the deployed contract's signerSetHash, bytes32 hex. */
  signerSetHash: string;
}

/** A quorum-signed report ready to submit to anchorReports([...], [[...]]). */
export interface V2SignedReport {
  report: V2Report;
  /** EIP-712 digest of `report` under the contract-bound domain. */
  digest: string;
  /**
   * Signatures sorted strictly ascending by recovered signer address, exactly
   * as MidnatOracleAnchorV2.verify requires. Length >= threshold.
   */
  signatures: string[];
  /** The signer addresses recovered from `signatures`, in the same order. */
  signers: string[];
}

/**
 * The deployed anchor's identity. Every field here is read from the contract
 * or its deployment record, never guessed: the digest is meaningless unless it
 * is bound to the real address, chain, threshold, and signer set.
 */
export interface V2AnchorConfig {
  /** verifyingContract: the deployed MidnatOracleAnchorV2 address. */
  contractAddress: string;
  chainId: number;
  /** contract.threshold(). */
  threshold: number;
  /** contract.signerSetHash(), bytes32 hex. */
  signerSetHash: string;
  /**
   * The approved signer addresses, contract order (strictly ascending). Used to
   * authorize recovered signers off chain before spending gas. This must match
   * what the contract holds; a mismatch is an operator error, not a fallback.
   */
  signers: string[];
}

export class V2QuorumError extends Error {
  constructor(
    message: string,
    readonly detail: {
      have: number;
      need: number;
      reason: "below-threshold" | "unauthorized-signer" | "duplicate-signer" | "empty";
    },
  ) {
    super(message);
    this.name = "V2QuorumError";
  }
}

export class V2ReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "V2ReportError";
  }
}

/** The contract-bound EIP-712 domain. */
export function v2Domain(config: Pick<V2AnchorConfig, "contractAddress" | "chainId">): TypedDataDomain {
  if (!isAddress(config.contractAddress)) {
    throw new V2ReportError("v2Domain: contractAddress is not a valid address");
  }
  return {
    name: V2.DOMAIN_NAME,
    version: V2.DOMAIN_VERSION,
    chainId: config.chainId,
    verifyingContract: getAddress(config.contractAddress),
  };
}

/** The EIP-712 digest the contract computes in digestOf(report). */
export function v2Digest(
  config: Pick<V2AnchorConfig, "contractAddress" | "chainId">,
  report: V2Report,
): string {
  return TypedDataEncoder.hash(v2Domain(config), V2_REPORT_TYPES, reportForSigning(report));
}

/** ethers wants bigints for the integer fields; the interface keeps them as
 * strings so callers never lose precision in transit. */
function reportForSigning(report: V2Report): Record<string, unknown> {
  return {
    symbol: report.symbol,
    price: BigInt(report.price),
    confidenceBps: BigInt(report.confidenceBps),
    observedAt: BigInt(report.observedAt),
    validUntil: BigInt(report.validUntil),
    sequence: BigInt(report.sequence),
    signerSetHash: report.signerSetHash,
  };
}

/**
 * Validate a report against every bound the contract enforces, BEFORE signing
 * or submitting. Rejecting here turns a guaranteed on-chain revert into a
 * caught error that never costs gas. `nowSec` is the reference clock (chain
 * time in production); it defaults to the local wall clock.
 */
export function validateV2Report(
  report: V2Report,
  config: Pick<V2AnchorConfig, "signerSetHash">,
  nowSec: number = Math.floor(Date.now() / 1000),
): void {
  const symbolBytes = Buffer.byteLength(report.symbol, "utf8");
  if (symbolBytes === 0 || symbolBytes > V2.MAX_SYMBOL_BYTES) {
    throw new V2ReportError(`report symbol must be 1..${V2.MAX_SYMBOL_BYTES} bytes`);
  }

  let price: bigint;
  let confidenceBps: bigint;
  let observedAt: bigint;
  let validUntil: bigint;
  let sequence: bigint;
  try {
    price = BigInt(report.price);
    confidenceBps = BigInt(report.confidenceBps);
    observedAt = BigInt(report.observedAt);
    validUntil = BigInt(report.validUntil);
    sequence = BigInt(report.sequence);
  } catch {
    throw new V2ReportError("report numeric fields must be integer strings");
  }

  if (price <= 0n) throw new V2ReportError("report price must be > 0");
  if (confidenceBps > BigInt(V2.MAX_CONFIDENCE_BPS)) {
    throw new V2ReportError(`report confidenceBps must be <= ${V2.MAX_CONFIDENCE_BPS}`);
  }
  if (sequence <= 0n) throw new V2ReportError("report sequence must be >= 1");
  if (report.signerSetHash.toLowerCase() !== config.signerSetHash.toLowerCase()) {
    throw new V2ReportError("report signerSetHash does not match the anchor's signer set");
  }

  const now = BigInt(nowSec);
  if (observedAt > now + BigInt(V2.MAX_FUTURE_SKEW)) {
    throw new V2ReportError("report observedAt is too far ahead of chain time");
  }
  if (validUntil < now || validUntil < observedAt) {
    throw new V2ReportError("report has already expired");
  }
  if (validUntil > observedAt + BigInt(V2.MAX_REPORT_VALIDITY)) {
    throw new V2ReportError("report validity window exceeds MAX_REPORT_VALIDITY");
  }
}

/**
 * A signing function the caller supplies. It receives the contract-bound domain,
 * the EIP-712 types, and the report, and returns one or more signatures over the
 * digest. Each independent production signer provides its own implementation
 * (HSM, co-signer service, offline ceremony); this module never sees a key.
 *
 * Returning an empty array is a legitimate answer ("this signer declined / is
 * offline"), and is handled as a missing signature, not an error.
 */
export type V2SignFn = (input: {
  domain: TypedDataDomain;
  types: typeof V2_REPORT_TYPES;
  report: V2Report;
  digest: string;
}) => Promise<string[]> | string[];

/**
 * Aggregate quorum signatures for one report and produce a submission-ready
 * V2SignedReport, or throw.
 *
 * WHAT IT ENFORCES, matching the contract's verify():
 *  - every signature recovers to an address in the approved signer set;
 *  - no signer is counted twice (the contract's strict-ascending sort forbids
 *    duplicates, and so do we, explicitly);
 *  - at least `threshold` distinct approved signers signed;
 *  - the output is sorted strictly ascending by recovered signer address.
 *
 * FAIL CLOSED. If the quorum is not met, this throws V2QuorumError and returns
 * nothing. There is no partial or best-effort path.
 */
export async function aggregateQuorum(
  config: V2AnchorConfig,
  report: V2Report,
  signatures: string[],
): Promise<V2SignedReport> {
  const digest = v2Digest(config, report);
  const approved = new Set(config.signers.map((a) => getAddress(a)));

  if (signatures.length === 0) {
    throw new V2QuorumError("no signatures provided for report", {
      have: 0,
      need: config.threshold,
      reason: "empty",
    });
  }

  // Recover once, authorize, and reject duplicates. A signature that recovers
  // to an unapproved address is a hard error: it means the wrong key signed, or
  // the digest was computed against the wrong contract -- either way anchoring
  // it would revert.
  const bySigner = new Map<string, string>();
  const domain = v2Domain(config);
  const message = reportForSigning(report);
  for (const signature of signatures) {
    let recovered: string;
    try {
      recovered = verifyTypedData(domain, V2_REPORT_TYPES, message, signature);
    } catch {
      throw new V2QuorumError("a signature could not be recovered", {
        have: bySigner.size,
        need: config.threshold,
        reason: "unauthorized-signer",
      });
    }
    const addr = getAddress(recovered);
    if (!approved.has(addr)) {
      throw new V2QuorumError(`signature from ${addr} is not an approved signer`, {
        have: bySigner.size,
        need: config.threshold,
        reason: "unauthorized-signer",
      });
    }
    if (bySigner.has(addr)) {
      throw new V2QuorumError(`duplicate signature from ${addr}`, {
        have: bySigner.size,
        need: config.threshold,
        reason: "duplicate-signer",
      });
    }
    bySigner.set(addr, signature);
  }

  if (bySigner.size < config.threshold) {
    throw new V2QuorumError(
      `quorum not met: ${bySigner.size} of ${config.threshold} required signatures`,
      { have: bySigner.size, need: config.threshold, reason: "below-threshold" },
    );
  }

  // Strict ascending by recovered address, exactly as the contract requires.
  const sortedSigners = [...bySigner.keys()].sort((a, b) =>
    a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0,
  );

  return {
    report,
    digest,
    signatures: sortedSigners.map((addr) => bySigner.get(addr)!),
    signers: sortedSigners,
  };
}

/**
 * Collect signatures for a report from a set of caller-supplied signing
 * functions, then aggregate them into a quorum. This is the production entry
 * point: each `signFns` entry is an independent signer boundary.
 *
 * Individual signer failures are tolerated (an offline co-signer must not fail
 * the whole batch), but the quorum threshold is not: if too few return, this
 * fails closed via aggregateQuorum.
 */
export async function signReportV2(
  config: V2AnchorConfig,
  report: V2Report,
  signFns: V2SignFn[],
  nowSec?: number,
): Promise<V2SignedReport> {
  validateV2Report(report, config, nowSec);
  const domain = v2Domain(config);
  const digest = v2Digest(config, report);

  const collected: string[] = [];
  for (const signFn of signFns) {
    try {
      const produced = await signFn({ domain, types: V2_REPORT_TYPES, report, digest });
      for (const sig of produced) collected.push(sig);
    } catch {
      // A signer boundary that throws is treated as "did not sign", never as a
      // reason to leak its error (which could carry endpoint or key detail).
    }
  }

  return aggregateQuorum(config, report, collected);
}

/** One market's raw mark, everything a V2 report needs except the chain-read
 * sequence. observedAt is the source observation time, not the local clock. */
export interface V2MarkInput {
  symbol: string;
  /** 1e8 fixed point, decimal string. */
  priceE8: string;
  confidenceBps: number;
  /** source observation time, unix seconds. */
  observedAt: number;
}

/**
 * Turn one mark into a V2Report bound to the anchor's signer set.
 *
 * `nextSequence` is EXACTLY previous-on-chain + 1 for this symbol; the caller
 * reads the previous sequence from latestMeta(symbolKey) and the contract
 * rejects anything else with BadSequence. `validitySec` is clamped to the
 * contract's MAX_REPORT_VALIDITY so a too-long window is caught before gas.
 */
export function buildV2Report(
  config: Pick<V2AnchorConfig, "signerSetHash">,
  mark: V2MarkInput,
  nextSequence: number | bigint,
  validitySec: number,
): V2Report {
  const validity = Math.max(0, Math.min(validitySec, V2.MAX_REPORT_VALIDITY));
  return {
    symbol: mark.symbol,
    price: BigInt(mark.priceE8).toString(),
    confidenceBps: BigInt(Math.max(0, Math.round(mark.confidenceBps))).toString(),
    observedAt: BigInt(mark.observedAt).toString(),
    validUntil: (BigInt(mark.observedAt) + BigInt(validity)).toString(),
    sequence: BigInt(nextSequence).toString(),
    signerSetHash: config.signerSetHash,
  };
}

/**
 * TEST / REHEARSAL ONLY. Build a V2SignFn from a single in-process wallet.
 *
 * This exists so one process can hold several keys and drive the sort/threshold
 * path end to end in a test or a rehearsal against a throwaway anchor. It is
 * NEVER the production quorum: production signers are independent processes, and
 * concentrating their keys in one runtime is exactly the trust concentration
 * the threshold contract is designed to remove.
 *
 * Callers pass wallets they constructed themselves; this module does not read,
 * generate, or persist any key.
 */
export function rehearsalSigner(wallet: Wallet): V2SignFn {
  return async ({ domain, types, report }) => {
    const signature = await wallet.signTypedData(domain, types, reportForSigning(report));
    return [signature];
  };
}
