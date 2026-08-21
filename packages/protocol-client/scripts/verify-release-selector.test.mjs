import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  PROTOCOL_CLIENT_MANIFEST,
  verifyProtocolClientRelease,
} from "./verify-release-selector.mjs";

const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "midnat-client-release-"));
  const deployments = join(root, "contracts", "deployments");
  mkdirSync(deployments, { recursive: true });
  const manifestBytes = Buffer.from(
    `${JSON.stringify({ chainId: 1952 }, null, 2)}\n`,
  );
  writeFileSync(
    join(deployments, PROTOCOL_CLIENT_MANIFEST),
    manifestBytes,
  );
  writeFileSync(
    join(deployments, "1952-release.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        chainId: 1952,
        manifest: PROTOCOL_CLIENT_MANIFEST,
        manifestSha256: sha256(manifestBytes),
      },
      null,
      2,
    )}\n`,
  );
  return { root, deployments, manifestBytes };
}

test("client build boundary resolves and hash-verifies its exact manifest", () => {
  const f = fixture();
  try {
    const selected = verifyProtocolClientRelease(f.root);
    expect(selected.selector.manifest).toBe(PROTOCOL_CLIENT_MANIFEST);
    expect(selected.manifestSha256).toBe(sha256(f.manifestBytes));
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("client build boundary rejects changed manifest bytes", () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.deployments, PROTOCOL_CLIENT_MANIFEST),
      Buffer.concat([f.manifestBytes, Buffer.from(" ")]),
    );
    expect(() => verifyProtocolClientRelease(f.root)).toThrow(/hash mismatch/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});