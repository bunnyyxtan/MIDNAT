import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(here, "..", "..");

export const RELEASE_SELECTOR_PATH =
  "contracts/deployments/1952-release.json";

const sha256 = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * Resolve the one chain-1952 release selected for review, verification, clients,
 * and activation. The selector is deliberately tiny and hash-pins the manifest
 * bytes, so no release-sensitive tool needs its own path override or default.
 */
export function resolveReleaseSelection(repoRoot = DEFAULT_REPO_ROOT) {
  const selectorAbsolutePath = join(repoRoot, RELEASE_SELECTOR_PATH);
  const selectorBytes = readFileSync(selectorAbsolutePath);
  const selector = JSON.parse(selectorBytes.toString("utf8"));
  if (
    selector?.schemaVersion !== 1 ||
    selector?.chainId !== 1952 ||
    typeof selector?.manifest !== "string" ||
    basename(selector.manifest) !== selector.manifest ||
    typeof selector?.manifestSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(selector.manifestSha256)
  ) {
    throw new Error(
      `Invalid chain-1952 release selector at ${selectorAbsolutePath}.`,
    );
  }

  const manifestRepoPath =
    `contracts/deployments/${selector.manifest}`;
  const manifestAbsolutePath = join(repoRoot, manifestRepoPath);
  const manifestBytes = readFileSync(manifestAbsolutePath);
  const actualManifestSha256 = sha256(manifestBytes);
  if (actualManifestSha256 !== selector.manifestSha256) {
    throw new Error(
      `Release selector hash mismatch for ${manifestRepoPath}: expected ` +
        `${selector.manifestSha256}, got ${actualManifestSha256}.`,
    );
  }
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest?.chainId !== selector.chainId) {
    throw new Error(
      `Selected manifest chain ${String(manifest?.chainId)} does not match selector chain ${selector.chainId}.`,
    );
  }

  return {
    selector,
    selectorBytes,
    selectorSha256: sha256(selectorBytes),
    selectorAbsolutePath,
    selectorRepoPath: RELEASE_SELECTOR_PATH,
    manifest,
    manifestBytes,
    manifestSha256: actualManifestSha256,
    manifestAbsolutePath,
    manifestRepoPath,
  };
}

/** Old path overrides are forbidden on release-sensitive commands. */
export function rejectLegacyManifestOverrides(env = process.env) {
  for (const name of [
    "DEPLOYMENT_MANIFEST_PATH",
    "REVIEW_DEPLOYMENT_MANIFEST_PATH",
  ]) {
    if (typeof env[name] === "string" && env[name].trim() !== "") {
      throw new Error(
        `${name} is not supported for release review or activation; ` +
          `${RELEASE_SELECTOR_PATH} is authoritative.`,
      );
    }
  }
}

/**
 * Resolve the exact release the funded live-fire runner is allowed to touch.
 * The generic selector resolver proves byte identity; this narrower boundary
 * also proves the selected manifest has every field the value-moving runner
 * depends on and is the V2 release this certification is designed for.
 */
export function resolveLiveFireRelease(
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
) {
  rejectLegacyManifestOverrides(env);
  const selected = resolveReleaseSelection(repoRoot);
  const requestedChain =
    typeof env.CHAIN_ID === "string" && env.CHAIN_ID.trim() !== ""
      ? Number(env.CHAIN_ID)
      : selected.selector.chainId;
  if (
    !Number.isSafeInteger(requestedChain) ||
    requestedChain !== selected.selector.chainId
  ) {
    throw new Error(
      `Live fire is pinned to selector chain ${selected.selector.chainId}; ` +
        `CHAIN_ID requested ${String(env.CHAIN_ID)}.`,
    );
  }

  const manifest = selected.manifest;
  const address = /^0x[0-9a-fA-F]{40}$/;
  const requiredAddresses = [
    ["collateral", manifest?.collateral?.address],
    ["oracle anchor", manifest?.contracts?.oracleAnchor?.address],
    ["vault", manifest?.contracts?.vault?.address],
    ["clearing house", manifest?.contracts?.clearingHouse?.address],
  ];
  const invalidAddress = requiredAddresses.find(
    ([, value]) => typeof value !== "string" || !address.test(value),
  );
  if (
    manifest?.status !== "complete" ||
    manifest?.contracts?.oracleAnchor?.version !== "v2" ||
    typeof manifest?.rpcUrl !== "string" ||
    !/^https?:\/\//.test(manifest.rpcUrl) ||
    !Number.isSafeInteger(manifest?.collateral?.decimals) ||
    manifest.collateral.decimals < 6 ||
    !Array.isArray(manifest?.markets) ||
    manifest.markets.length === 0 ||
    invalidAddress
  ) {
    throw new Error(
      `Selected live-fire manifest is not a complete V2 release` +
        (invalidAddress ? `: invalid ${invalidAddress[0]} address` : "."),
    );
  }
  return selected;
}