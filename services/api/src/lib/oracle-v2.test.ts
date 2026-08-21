import { describe, expect, it } from "vitest";
import { TypedDataEncoder, Wallet, keccak256, AbiCoder, getAddress } from "ethers";
import {
  V2,
  V2_REPORT_TYPES,
  V2_REPORT_TYPE_STRING,
  aggregateQuorum,
  buildV2Report,
  rehearsalSigner,
  signReportV2,
  v2Digest,
  v2Domain,
  validateV2Report,
  V2QuorumError,
  V2ReportError,
  type V2AnchorConfig,
  type V2MarkInput,
  type V2Report,
} from "./oracle-v2";

/**
 * The V2 report/signing model must reproduce MidnatOracleAnchorV2 exactly.
 * These tests pin the parts the contract verifies on chain: the EIP-712 digest
 * (domain + type layout), the strict-ascending signature order, the exact
 * per-market sequence, the expiry window, and -- above all -- that a missing
 * quorum fails closed instead of emitting a partial batch.
 *
 * No secret is read here: wallets are created in-process purely to exercise the
 * sort/threshold logic, which is exactly what the rehearsal mode is for.
 */

const CONTRACT = "0x00000000000000000000000000000000000000C2";
const CHAIN_ID = 1952;

/** Reproduce the contract's signerSetHash: keccak256(abi.encode(signers, threshold)). */
function signerSetHashOf(signers: string[], threshold: number): string {
  return keccak256(
    AbiCoder.defaultAbiCoder().encode(["address[]", "uint8"], [signers, threshold]),
  );
}

/** Build a config from wallets sorted ascending, as the contract constructor requires. */
function configFor(wallets: Wallet[], threshold: number): V2AnchorConfig {
  const signers = wallets
    .map((w) => getAddress(w.address))
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  return {
    contractAddress: CONTRACT,
    chainId: CHAIN_ID,
    threshold,
    signerSetHash: signerSetHashOf(signers, threshold),
    signers,
  };
}

function markFor(symbol: string, observedAt: number): V2MarkInput {
  return { symbol, priceE8: "22500000000", confidenceBps: 12, observedAt };
}

describe("report shape and the contract-bound digest", () => {
  const wallets = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
  const config = configFor(wallets as unknown as Wallet[], 2);

  it("builds a report carrying every field the contract hashes", () => {
    const observedAt = Math.floor(Date.now() / 1000);
    const report = buildV2Report(config, markFor("NVDA", observedAt), 1, 120);
    expect(report).toMatchObject({
      symbol: "NVDA",
      price: "22500000000",
      confidenceBps: "12",
      observedAt: String(observedAt),
      sequence: "1",
      signerSetHash: config.signerSetHash,
    });
    expect(report.validUntil).toBe(String(observedAt + 120));
  });

  it("clamps the validity window to the contract's MAX_REPORT_VALIDITY", () => {
    const observedAt = 1_000_000;
    const report = buildV2Report(config, markFor("NVDA", observedAt), 1, 10_000);
    expect(Number(report.validUntil) - observedAt).toBe(V2.MAX_REPORT_VALIDITY);
  });

  it("binds the digest to the exact contract via the EIP-712 domain", () => {
    const report = buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120);
    const domain = v2Domain(config);
    expect(domain).toMatchObject({
      name: "Midnat Oracle",
      version: "2",
      chainId: CHAIN_ID,
      verifyingContract: getAddress(CONTRACT),
    });
    // A different verifyingContract yields a different digest: no cross-contract replay.
    const other = v2Digest({ contractAddress: "0x" + "11".repeat(20), chainId: CHAIN_ID }, report);
    expect(v2Digest(config, report)).not.toBe(other);
  });

  it("reproduces the contract's digestOf byte for byte", () => {
    // Recompute the digest exactly as MidnatOracleAnchorV2 does, from raw
    // abi.encode, and require the module's TypedDataEncoder path to match. This
    // is the whole trust: if this drifts, every signature stops verifying.
    const report = buildV2Report(config, markFor("NVDA", 1_000_000), 4, 120);
    const abi = AbiCoder.defaultAbiCoder();
    const DOMAIN_TYPEHASH = keccak256(
      new TextEncoder().encode(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
      ),
    );
    const domainSeparator = keccak256(
      abi.encode(
        ["bytes32", "bytes32", "bytes32", "uint256", "address"],
        [
          DOMAIN_TYPEHASH,
          keccak256(new TextEncoder().encode("Midnat Oracle")),
          keccak256(new TextEncoder().encode("2")),
          CHAIN_ID,
          getAddress(CONTRACT),
        ],
      ),
    );
    const REPORT_TYPEHASH = keccak256(
      new TextEncoder().encode(
        "PriceReport(string symbol,uint256 price,uint256 confidenceBps,uint64 observedAt,uint64 validUntil,uint64 sequence,bytes32 signerSetHash)",
      ),
    );
    const structHash = keccak256(
      abi.encode(
        ["bytes32", "bytes32", "uint256", "uint256", "uint64", "uint64", "uint64", "bytes32"],
        [
          REPORT_TYPEHASH,
          keccak256(new TextEncoder().encode(report.symbol)),
          BigInt(report.price),
          BigInt(report.confidenceBps),
          BigInt(report.observedAt),
          BigInt(report.validUntil),
          BigInt(report.sequence),
          report.signerSetHash,
        ],
      ),
    );
    const expected = keccak256(
      new Uint8Array([
        0x19,
        0x01,
        ...Buffer.from(domainSeparator.slice(2), "hex"),
        ...Buffer.from(structHash.slice(2), "hex"),
      ]),
    );
    expect(v2Digest(config, report)).toBe(expected);
  });

  it("published type string matches the encoder's type hash input", () => {
    // The human-readable string and the structured types must describe the same struct.
    const encoded = TypedDataEncoder.from(V2_REPORT_TYPES).encodeType("PriceReport");
    expect(encoded.replace(/\s/g, "")).toBe(V2_REPORT_TYPE_STRING.replace(/\s/g, ""));
  });
});

describe("quorum aggregation: ordering, threshold and authorization", () => {
  it("sorts signatures strictly ascending by recovered signer address", async () => {
    const wallets = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
    const config = configFor(wallets as unknown as Wallet[], 3);
    const signed = await signReportV2(
      config,
      buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120),
      (wallets as unknown as Wallet[]).map((w) => rehearsalSigner(w)),
      1_000_000,
    );
    // Recovered signers strictly ascending, matching MidnatOracleAnchorV2.verify.
    for (let i = 1; i < signed.signers.length; i++) {
      expect(signed.signers[i]!.toLowerCase() > signed.signers[i - 1]!.toLowerCase()).toBe(true);
    }
    // Signatures line up with the sorted signers.
    expect(signed.signatures.length).toBe(3);
    expect(signed.signers.length).toBe(3);
  });

  it("meets the threshold with fewer than all signers, still sorted", async () => {
    const wallets = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
    const config = configFor(wallets as unknown as Wallet[], 2);
    const twoOfThree = (wallets as unknown as Wallet[]).slice(0, 2).map((w) => rehearsalSigner(w));
    const signed = await signReportV2(
      config,
      buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120),
      twoOfThree,
      1_000_000,
    );
    expect(signed.signatures.length).toBe(2);
    expect(signed.signers[0]!.toLowerCase() < signed.signers[1]!.toLowerCase()).toBe(true);
  });

  it("FAILS CLOSED when the quorum is short: no partial batch", async () => {
    const wallets = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()];
    const config = configFor(wallets as unknown as Wallet[], 3);
    const onlyOne = [rehearsalSigner(wallets[0] as unknown as Wallet)];
    await expect(
      signReportV2(config, buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120), onlyOne, 1_000_000),
    ).rejects.toBeInstanceOf(V2QuorumError);
  });

  it("fails closed with no signatures at all", async () => {
    const wallets = [Wallet.createRandom(), Wallet.createRandom()];
    const config = configFor(wallets as unknown as Wallet[], 1);
    await expect(
      aggregateQuorum(config, buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120), []),
    ).rejects.toMatchObject({ detail: { reason: "empty" } });
  });

  it("rejects a signature from an unapproved signer", async () => {
    const approved = [Wallet.createRandom(), Wallet.createRandom()];
    const config = configFor(approved as unknown as Wallet[], 1);
    const intruder = Wallet.createRandom() as unknown as Wallet;
    const report = buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120);
    await expect(
      signReportV2(config, report, [rehearsalSigner(intruder)], 1_000_000),
    ).rejects.toMatchObject({ detail: { reason: "unauthorized-signer" } });
  });

  it("rejects a duplicated signer, matching the contract's strict order", async () => {
    const wallets = [Wallet.createRandom(), Wallet.createRandom()];
    const config = configFor(wallets as unknown as Wallet[], 2);
    const w0 = wallets[0] as unknown as Wallet;
    const report = buildV2Report(config, markFor("NVDA", 1_000_000), 1, 120);
    // Same wallet signs twice -> two identical recovered addresses.
    await expect(
      aggregateQuorum(config, report, [
        await w0.signTypedData(v2Domain(config), V2_REPORT_TYPES, {
          symbol: report.symbol,
          price: BigInt(report.price),
          confidenceBps: BigInt(report.confidenceBps),
          observedAt: BigInt(report.observedAt),
          validUntil: BigInt(report.validUntil),
          sequence: BigInt(report.sequence),
          signerSetHash: report.signerSetHash,
        }),
        await w0.signTypedData(v2Domain(config), V2_REPORT_TYPES, {
          symbol: report.symbol,
          price: BigInt(report.price),
          confidenceBps: BigInt(report.confidenceBps),
          observedAt: BigInt(report.observedAt),
          validUntil: BigInt(report.validUntil),
          sequence: BigInt(report.sequence),
          signerSetHash: report.signerSetHash,
        }),
      ]),
    ).rejects.toMatchObject({ detail: { reason: "duplicate-signer" } });
  });
});

describe("report validation: sequence, expiry and bounds", () => {
  const wallets = [Wallet.createRandom(), Wallet.createRandom()];
  const config = configFor(wallets as unknown as Wallet[], 1);
  const now = 2_000_000;

  const base: V2Report = {
    symbol: "NVDA",
    price: "22500000000",
    confidenceBps: "12",
    observedAt: String(now),
    validUntil: String(now + 120),
    sequence: "5",
    signerSetHash: config.signerSetHash,
  };

  it("accepts a well-formed report", () => {
    expect(() => validateV2Report(base, config, now)).not.toThrow();
  });

  it("rejects a report whose signerSetHash is not this anchor's", () => {
    expect(() =>
      validateV2Report({ ...base, signerSetHash: "0x" + "00".repeat(32) }, config, now),
    ).toThrow(V2ReportError);
  });

  it("rejects an expired report (validUntil before now)", () => {
    expect(() => validateV2Report({ ...base, validUntil: String(now - 1) }, config, now)).toThrow(
      /expired/,
    );
  });

  it("rejects observedAt too far ahead of chain time", () => {
    expect(() =>
      validateV2Report({ ...base, observedAt: String(now + V2.MAX_FUTURE_SKEW + 5) }, config, now),
    ).toThrow(/too far ahead/);
  });

  it("rejects a validity window longer than MAX_REPORT_VALIDITY", () => {
    const observedAt = now;
    const tooLong = observedAt + V2.MAX_REPORT_VALIDITY + 60;
    expect(() =>
      validateV2Report(
        { ...base, observedAt: String(observedAt), validUntil: String(tooLong) },
        config,
        now,
      ),
    ).toThrow(/validity window/);
  });

  it("rejects a zero price and an out-of-range confidence", () => {
    expect(() => validateV2Report({ ...base, price: "0" }, config, now)).toThrow(/price/);
    expect(() =>
      validateV2Report({ ...base, confidenceBps: String(V2.MAX_CONFIDENCE_BPS + 1) }, config, now),
    ).toThrow(/confidenceBps/);
  });

  it("requires sequence >= 1 (exact per-market sequence is the caller's job)", () => {
    expect(() => validateV2Report({ ...base, sequence: "0" }, config, now)).toThrow(/sequence/);
  });

  it("rejects an over-long symbol (contract caps at 32 bytes)", () => {
    const longSymbol = "X".repeat(V2.MAX_SYMBOL_BYTES + 1);
    expect(() => validateV2Report({ ...base, symbol: longSymbol }, config, now)).toThrow(/symbol/);
  });
});
