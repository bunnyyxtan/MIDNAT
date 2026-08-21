import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  RELEASE_SELECTOR_PATH,
  rejectLegacyManifestOverrides,
  resolveLiveFireRelease,
  resolveReleaseSelection,
} from "./release-selector.mjs";

const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "midnat-release-selector-"));
  const deployments = join(root, "contracts", "deployments");
  mkdirSync(deployments, { recursive: true });
  const address = (digit) => `0x${digit.repeat(40)}`;
  const manifestBytes = Buffer.from(
    `${JSON.stringify(
      {
        status: "complete",
        chainId: 1952,
        rpcUrl: "https://rpc.example.invalid",
        collateral: { address: address("1"), decimals: 6 },
        contracts: {
          oracleAnchor: { address: address("2"), version: "v2" },
          vault: { address: address("3") },
          clearingHouse: { address: address("4") },
        },
        markets: [{ symbol: "AAPL" }],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(deployments, "candidate.json"), manifestBytes);
  const selector = {
    schemaVersion: 1,
    chainId: 1952,
    state: "candidate-locked",
    manifest: "candidate.json",
    manifestSha256: sha256(manifestBytes),
  };
  writeFileSync(
    join(root, RELEASE_SELECTOR_PATH),
    `${JSON.stringify(selector, null, 2)}\n`,
  );
  return { root, deployments, manifestBytes, selector };
}

test("release selector resolves and hash-verifies its manifest", () => {
  const f = fixture();
  try {
    const selected = resolveReleaseSelection(f.root);
    assert.equal(selected.manifestRepoPath, "contracts/deployments/candidate.json");
    assert.equal(selected.manifestSha256, f.selector.manifestSha256);
    assert.equal(selected.manifest.chainId, 1952);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("release selector rejects manifest tampering", () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.deployments, "candidate.json"),
      Buffer.concat([f.manifestBytes, Buffer.from(" ")]),
    );
    assert.throws(
      () => resolveReleaseSelection(f.root),
      /hash mismatch/,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("release selector rejects traversal and chain drift", () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.root, RELEASE_SELECTOR_PATH),
      `${JSON.stringify({ ...f.selector, manifest: "../candidate.json" }, null, 2)}\n`,
    );
    assert.throws(
      () => resolveReleaseSelection(f.root),
      /Invalid chain-1952 release selector/,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("release-sensitive tooling rejects legacy manifest overrides", () => {
  assert.throws(
    () =>
      rejectLegacyManifestOverrides({
        DEPLOYMENT_MANIFEST_PATH: "deployments/1952.json",
      }),
    /not supported.*1952-release\.json is authoritative/is,
  );
  assert.doesNotThrow(() => rejectLegacyManifestOverrides({}));
});

test("live fire resolves only the hash-pinned complete V2 release", () => {
  const f = fixture();
  try {
    const selected = resolveLiveFireRelease(f.root, {});
    assert.equal(selected.manifest.status, "complete");
    assert.equal(selected.manifest.contracts.oracleAnchor.version, "v2");
    assert.equal(selected.manifestSha256, f.selector.manifestSha256);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("live fire rejects chain overrides, incomplete releases and V1 anchors", () => {
  const f = fixture();
  try {
    assert.throws(
      () => resolveLiveFireRelease(f.root, { CHAIN_ID: "1" }),
      /pinned to selector chain 1952/,
    );

    const original = JSON.parse(f.manifestBytes.toString("utf8"));
    for (const change of [
      { status: "pending" },
      {
        contracts: {
          ...original.contracts,
          oracleAnchor: {
            ...original.contracts.oracleAnchor,
            version: "v1",
          },
        },
      },
    ]) {
      const manifestBytes = Buffer.from(
        `${JSON.stringify({ ...original, ...change }, null, 2)}\n`,
      );
      writeFileSync(join(f.deployments, "candidate.json"), manifestBytes);
      writeFileSync(
        join(f.root, RELEASE_SELECTOR_PATH),
        `${JSON.stringify(
          { ...f.selector, manifestSha256: sha256(manifestBytes) },
          null,
          2,
        )}\n`,
      );
      assert.throws(
        () => resolveLiveFireRelease(f.root, {}),
        /not a complete V2 release/,
      );
    }
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("live fire rejects legacy path overrides before reading a release", () => {
  const f = fixture();
  try {
    assert.throws(
      () =>
        resolveLiveFireRelease(f.root, {
          REVIEW_DEPLOYMENT_MANIFEST_PATH: "deployments/1952.json",
        }),
      /not supported.*1952-release\.json is authoritative/is,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});