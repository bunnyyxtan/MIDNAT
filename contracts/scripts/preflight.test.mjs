import assert from "node:assert/strict";
import test from "node:test";
import {
  CURRENT_ANCHOR_V2_ADDRESS,
  LEGACY_ANCHOR_V1_ADDRESS,
  ZERO_ADDRESS,
  anchorGateClear,
  defaultAnchorAddress,
  evaluateV1Signer,
  evaluateV2Quorum,
  findPrivateKeyLeaks,
  looksLikePrivateKey,
  redactPrivateKeys,
  resolveAnchorVersion,
} from "./preflight-lib.mjs";

const SIGNER_A = "0x8b46293B513C46fcC0AC7fc9A6D52Ce2642B3b33";
const SIGNER_B = "0xd40196c1b4AC8BD14A00c685E00c9A7B63e62d55"; // the keyfile oracle signer
const SIGNER_C = "0xFEBf78b068153c0cc736124B54DCd2a2A5918352";
const V2_SIGNERS = [SIGNER_A, SIGNER_B, SIGNER_C];
const V2_HASH = "0x7a43e52d79c77301991d37717d68cea78ae4852eaaf7fe7ae2f1c6d7d43212a7";
const OUTSIDER = "0x1111111111111111111111111111111111111111";
const A_KEY = "0x732e80e463567365fecf3dbedd68bcd41bfc257c0ce879e5d0997ad7df6bfb90";

test("version defaults to v2 and accepts explicit v1/v2, rejects malformed", () => {
  assert.equal(resolveAnchorVersion(undefined), "v2");
  assert.equal(resolveAnchorVersion(""), "v2");
  assert.equal(resolveAnchorVersion("v1"), "v1");
  assert.equal(resolveAnchorVersion("V2"), "v2");
  assert.equal(resolveAnchorVersion(" v1 "), "v1");
  assert.throws(() => resolveAnchorVersion("v3"), /must be "v1" or "v2"/);
  assert.throws(() => resolveAnchorVersion("2"), /must be "v1" or "v2"/);
});

test("default anchor address is V2 for current deployment, V1 when selected", () => {
  assert.equal(defaultAnchorAddress("v2"), CURRENT_ANCHOR_V2_ADDRESS);
  assert.equal(defaultAnchorAddress("v1"), LEGACY_ANCHOR_V1_ADDRESS);
});

test("V1 signer match clears the gate", () => {
  const r = evaluateV1Signer({ onChainSigner: SIGNER_B, keyfileSigner: SIGNER_B.toLowerCase() });
  assert.equal(r.match, true);
  assert.deepEqual(r.problems, []);
  assert.equal(anchorGateClear(r), true);
});

test("V1 signer mismatch trips the gate", () => {
  const r = evaluateV1Signer({ onChainSigner: SIGNER_A, keyfileSigner: SIGNER_B });
  assert.equal(r.match, false);
  assert.ok(r.problems.includes("anchor signer is not the keyfile signer"));
  assert.equal(anchorGateClear(r), false);
});

test("V1 zero signer is reported and never matches", () => {
  const r = evaluateV1Signer({ onChainSigner: ZERO_ADDRESS, keyfileSigner: SIGNER_B });
  assert.equal(r.match, false);
  assert.ok(r.problems.includes("anchor has no registered signer"));
  assert.equal(anchorGateClear(r), false);
});

test("V2 proves membership of the keyfile signer, not sole signer", () => {
  const r = evaluateV2Quorum({
    chainId: 1952,
    threshold: 2,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: V2_HASH,
    expectedThreshold: 2,
  });
  assert.equal(r.isMember, true);
  assert.equal(r.hashMatches, true);
  assert.equal(r.thresholdMatches, true);
  assert.deepEqual(r.problems, []);
  assert.equal(anchorGateClear(r), true);
});

test("V2 flags a keyfile signer absent from the on-chain set", () => {
  const r = evaluateV2Quorum({
    chainId: 1952,
    threshold: 2,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: OUTSIDER,
    expectedSignerSetHash: V2_HASH,
  });
  assert.equal(r.isMember, false);
  assert.ok(r.problems.includes("keyfile oracle signer is not a member of the on-chain signer set"));
  assert.equal(anchorGateClear(r), false);
});

test("V2 fails closed on a mismatched signer-set hash", () => {
  const r = evaluateV2Quorum({
    chainId: 1952,
    threshold: 2,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: "0x" + "0".repeat(64),
  });
  assert.equal(r.hashMatches, false);
  assert.ok(r.problems.some((p) => p.includes("signer-set hash")));
  assert.equal(anchorGateClear(r), false);
});

test("V2 non-local fails closed when no expected hash is supplied", () => {
  const r = evaluateV2Quorum({
    chainId: 1952,
    threshold: 2,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: null,
  });
  assert.equal(r.hashSupplied, false);
  assert.ok(r.problems.some((p) => p.includes("fail closed")));
  assert.equal(anchorGateClear(r), false);
});

test("V2 local without an expected hash does not force a hash", () => {
  const r = evaluateV2Quorum({
    chainId: 31337,
    threshold: 2,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: null,
  });
  assert.ok(!r.problems.some((p) => p.includes("fail closed")));
  assert.equal(anchorGateClear(r), true);
});

test("V2 flags a threshold that differs from the expected", () => {
  const r = evaluateV2Quorum({
    chainId: 1952,
    threshold: 3,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: V2_HASH,
    expectedThreshold: 2,
  });
  assert.equal(r.thresholdMatches, false);
  assert.ok(r.problems.some((p) => p.includes("does not match expected")));
  assert.equal(anchorGateClear(r), false);
});

test("V2 flags an out-of-range threshold and a count mismatch", () => {
  const r = evaluateV2Quorum({
    chainId: 1952,
    threshold: 5,
    signerSetHash: V2_HASH,
    signerCount: 4,
    signers: V2_SIGNERS, // only 3 readable
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: V2_HASH,
  });
  assert.ok(r.problems.some((p) => p.includes("does not match")));
  assert.ok(r.problems.some((p) => p.includes("out of range")));
  assert.equal(anchorGateClear(r), false);
});

test("private-key detection and redaction", () => {
  assert.equal(looksLikePrivateKey(A_KEY), true);
  assert.equal(looksLikePrivateKey(SIGNER_B), false); // an address is not a key
  assert.equal(redactPrivateKeys(`key ${A_KEY} end`), "key 0x<redacted-key> end");
  assert.equal(redactPrivateKeys(`addr ${SIGNER_B}`), `addr ${SIGNER_B}`);
});

test("normal result shapes carry no private key material", () => {
  const v1 = evaluateV1Signer({ onChainSigner: SIGNER_B, keyfileSigner: SIGNER_B });
  const v2 = evaluateV2Quorum({
    chainId: 1952,
    threshold: 2,
    signerSetHash: V2_HASH,
    signerCount: 3,
    signers: V2_SIGNERS,
    keyfileSigner: SIGNER_B,
    expectedSignerSetHash: V2_HASH,
  });
  assert.deepEqual(findPrivateKeyLeaks(v1), []);
  assert.deepEqual(findPrivateKeyLeaks(v2), []);
  // The scanner does catch a leak if one is ever introduced.
  assert.deepEqual(findPrivateKeyLeaks({ nested: { k: A_KEY } }), ["$.nested.k"]);
});
