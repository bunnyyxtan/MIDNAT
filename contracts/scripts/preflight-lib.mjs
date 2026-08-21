/**
 * Pure, offline-testable logic for the deployment preflight.
 *
 * Everything here is deterministic and free of network or filesystem access so
 * it can be exercised by `node --test`. The RPC reads live in preflight.mjs;
 * this module decides how to interpret them, consistent with deploy.mjs.
 *
 * Nothing here accepts, stores, or emits a private key. Callers pass in the
 * public address already derived from the keyfile; that address is the only
 * secret-derived value that touches this code, and it is public by definition.
 */

export const LOCAL_DEV_CHAIN_IDS = new Set([31337, 1337]);
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** The release-selected X Layer testnet quorum oracle V2. */
export const CURRENT_ANCHOR_V2_ADDRESS = "0xBFC74097D7A356410281e281223D30d362fBdA23";
/** The legacy single-signer V1 anchor, kept selectable but no longer default. */
export const LEGACY_ANCHOR_V1_ADDRESS = "0xD2D95fC530b579ae63Ea1E16c8a247a611859Cdb";

/**
 * Resolve the anchor version to read against. Defaults to v2 for the current
 * deployment; v1 remains available only when explicitly selected. Any other
 * value is a hard error so a typo never silently decodes V1 through a V2 ABI or
 * vice versa.
 *
 * @param {string|undefined} raw value of ORACLE_ANCHOR_VERSION
 * @returns {"v1"|"v2"}
 */
export function resolveAnchorVersion(raw) {
  if (raw === undefined || raw === null || raw === "") return "v2";
  const v = String(raw).trim().toLowerCase();
  if (v === "v1" || v === "v2") return v;
  throw new Error(
    `ORACLE_ANCHOR_VERSION must be "v1" or "v2" (default v2 for the current deployment); got "${raw}".`,
  );
}

/**
 * The default anchor address for a version when ANCHOR_ADDRESS is not supplied.
 * v2 → the release-selected current anchor; v1 → the legacy single-signer anchor.
 *
 * @param {"v1"|"v2"} version
 * @returns {string}
 */
export function defaultAnchorAddress(version) {
  return version === "v1" ? LEGACY_ANCHOR_V1_ADDRESS : CURRENT_ANCHOR_V2_ADDRESS;
}

/** @param {number} chainId */
export function isLocalChain(chainId) {
  return LOCAL_DEV_CHAIN_IDS.has(Number(chainId));
}

const norm = (address) => String(address ?? "").toLowerCase();

/**
 * Evaluate a V1 anchor read. The keyfile signer must be the on-chain signer,
 * because a V1 anchor publishes for exactly one key and prices signed by any
 * other key are rejected on chain.
 *
 * @param {{ onChainSigner: string, keyfileSigner: string }} args
 * @returns {{ version: "v1", match: boolean, onChainSigner: string,
 *   keyfileSigner: string, problems: string[] }}
 */
export function evaluateV1Signer({ onChainSigner, keyfileSigner }) {
  const problems = [];
  if (norm(onChainSigner) === norm(ZERO_ADDRESS)) {
    problems.push("anchor has no registered signer");
  }
  const match = norm(onChainSigner) !== norm(ZERO_ADDRESS) && norm(onChainSigner) === norm(keyfileSigner);
  if (!match && norm(onChainSigner) !== norm(ZERO_ADDRESS)) {
    problems.push("anchor signer is not the keyfile signer");
  }
  return { version: "v1", match, onChainSigner, keyfileSigner, problems };
}

/**
 * Evaluate a V2 quorum anchor read. This proves the keyfile oracle signer is a
 * *member* of the on-chain signer set, it never assumes a sole signer. It also
 * validates the signer-set hash against an expected value when one is supplied,
 * and, for a non-local deployment, fails closed when the expected hash is
 * absent or mismatched, consistent with deploy.mjs.
 *
 * @param {{
 *   chainId: number,
 *   threshold: number|bigint,
 *   signerSetHash: string,
 *   signerCount: number|bigint,
 *   signers: string[],
 *   keyfileSigner: string,
 *   expectedSignerSetHash?: string|null,
 *   expectedThreshold?: number|null,
 * }} args
 * @returns {{
 *   version: "v2", chainId: number, threshold: number, signerCount: number,
 *   signerSetHash: string, signers: string[], keyfileSigner: string,
 *   isMember: boolean, hashSupplied: boolean, hashMatches: boolean|null,
 *   thresholdMatches: boolean|null, problems: string[]
 * }}
 */
export function evaluateV2Quorum({
  chainId,
  threshold,
  signerSetHash,
  signerCount,
  signers,
  keyfileSigner,
  expectedSignerSetHash = null,
  expectedThreshold = null,
}) {
  const problems = [];
  const thresholdNum = Number(threshold);
  const countNum = Number(signerCount);
  const set = (signers ?? []).map((address) => String(address));

  if (set.length !== countNum) {
    problems.push(`signerCount ${countNum} does not match ${set.length} readable signers`);
  }
  if (!(thresholdNum >= 1) || thresholdNum > countNum) {
    problems.push(`threshold ${thresholdNum} is out of range for ${countNum} signers`);
  }

  const isMember = set.some((address) => norm(address) === norm(keyfileSigner));
  if (!isMember) {
    problems.push("keyfile oracle signer is not a member of the on-chain signer set");
  }

  const local = isLocalChain(chainId);
  const hashSupplied = Boolean(expectedSignerSetHash);
  let hashMatches = null;
  if (hashSupplied) {
    hashMatches = norm(signerSetHash) === norm(expectedSignerSetHash);
    if (!hashMatches) {
      problems.push(
        `anchor signer-set hash ${signerSetHash} does not match expected ${expectedSignerSetHash}`,
      );
    }
  } else if (!local) {
    // Fail closed: a non-local V2 preflight must pin the signer set by hash.
    problems.push("expected signer-set hash is required for a non-local V2 preflight (fail closed)");
  }

  let thresholdMatches = null;
  if (expectedThreshold !== null && expectedThreshold !== undefined) {
    thresholdMatches = thresholdNum === Number(expectedThreshold);
    if (!thresholdMatches) {
      problems.push(`threshold ${thresholdNum} does not match expected ${Number(expectedThreshold)}`);
    }
  }

  return {
    version: "v2",
    chainId: Number(chainId),
    threshold: thresholdNum,
    signerCount: countNum,
    signerSetHash: String(signerSetHash),
    signers: set,
    keyfileSigner,
    isMember,
    hashSupplied,
    hashMatches,
    thresholdMatches,
    problems,
  };
}

/**
 * Whether a V1/V2 anchor evaluation clears the anchor-signer gate. This is the
 * gate that must NOT trip on the V1 selector when reading the live V2 anchor.
 *
 * @param {{version:"v1",match:boolean}|{version:"v2",problems:string[]}} evalResult
 */
export function anchorGateClear(evalResult) {
  if (evalResult.version === "v1") return evalResult.match === true;
  return evalResult.problems.length === 0;
}

/**
 * Redact any 0x-prefixed 64-hex-char value (a private key) from a string. Used
 * as a defensive guard on printed output so a key can never leak even if a
 * future edit accidentally routes one through a log helper.
 *
 * @param {string} text
 * @returns {string}
 */
export function redactPrivateKeys(text) {
  return String(text).replace(/0x[0-9a-fA-F]{64}\b/g, "0x<redacted-key>");
}

/**
 * True if a value looks like a raw private key (0x + 64 hex). Addresses are
 * 0x + 40 hex and never match, so a normal result shape passes cleanly.
 *
 * @param {unknown} value
 */
export function looksLikePrivateKey(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

// A private key and a bytes32 hash share the exact 0x+64-hex shape, so a shape
// check alone cannot tell them apart. Fields that legitimately hold a bytes32
// digest (e.g. a signer-set hash or code hash) are exempted by name; every
// other 0x+64-hex value is treated as a suspected key.
const HASH_FIELD = /(hash|digest|root|commit|salt)$/i;

/**
 * Deep-scan an object/array/string for anything that looks like a private key.
 * Returns the JSON paths where a leak was found; an empty array means clean.
 * Values reached through a hash-named field are not treated as keys.
 *
 * @param {unknown} value
 * @param {string} [path]
 * @param {string|null} [key] the immediate field name, if any
 * @returns {string[]}
 */
export function findPrivateKeyLeaks(value, path = "$", key = null) {
  const hits = [];
  if (looksLikePrivateKey(value)) {
    if (!(key && HASH_FIELD.test(key))) hits.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => hits.push(...findPrivateKeyLeaks(item, `${path}[${i}]`, key)));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) hits.push(...findPrivateKeyLeaks(v, `${path}.${k}`, k));
  }
  return hits;
}
