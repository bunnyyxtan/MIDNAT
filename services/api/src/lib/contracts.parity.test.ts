import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COLLATERAL,
  CONTRACTS,
  X_LAYER_TESTNET,
  X_LAYER_TESTNET_CHAIN_ID,
} from "./contracts";

/**
 * Two registries name the same deployment.
 *
 * The public site derives every address, block and collateral fact from
 * the manifest pinned by `contracts/deployments/1952-release.json`. The API server keeps its own committed
 * registry in `contracts.ts`, deliberately: an indexer must be able to answer
 * "what is deployed, and where" without a manifest import at runtime.
 *
 * Both are correct today, and nothing stopped them drifting apart. A drift is
 * silent and nasty: the site would describe one clearing house while the API
 * read another, and every figure served would be about a contract the reader
 * was not looking at.
 */

const here = dirname(fileURLToPath(import.meta.url));
const deployments = join(here, "..", "..", "..", "..", "contracts", "deployments");
const release = JSON.parse(
  readFileSync(join(deployments, "1952-release.json"), "utf8"),
) as { chainId: number; manifest: string; manifestSha256: string };
const manifestBytes = readFileSync(join(deployments, release.manifest));
const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
const manifest = JSON.parse(
  manifestBytes.toString("utf8"),
) as {
  chainId: number;
  rpcUrl: string;
  contracts: Record<string, { address: string; deploymentBlock: number | null }>;
  collateral: { address: string; symbol: string; decimals: number; mock: boolean };
};

/**
 * Addresses are compared by value, not by checksum casing.
 *
 * Both sides must actually be an address. Coercing a missing value to "" would
 * make two absent fields "agree", which is the one answer a drift test must
 * never give.
 */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const sameAddress = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (!ADDRESS_RE.test(a) || !ADDRESS_RE.test(b)) return false;
  return a.toLowerCase() === b.toLowerCase();
};

describe("the API registry and the deployment manifest name one deployment", () => {
  it("loads the exact manifest pinned by the release selector", () => {
    expect(release.chainId).toBe(manifest.chainId);
    expect(release.manifest).toMatch(/^[^/\\]+\.json$/);
    expect(manifestSha256).toBe(release.manifestSha256);
  });
  it("agrees on the chain", () => {
    expect(X_LAYER_TESTNET_CHAIN_ID).toBe(manifest.chainId);
    expect(X_LAYER_TESTNET.chainId).toBe(manifest.chainId);
  });

  it("agrees on the RPC endpoint", () => {
    expect(X_LAYER_TESTNET.rpcUrl).toBe(manifest.rpcUrl);
  });

  /**
   * A drift test that passes because there was nothing to compare is worse than
   * no test: it reports agreement it never checked. Everything below is
   * parameterised on the manifest's own key set, so this is the assertion that
   * stops the whole file going vacuous if that set is ever empty.
   */
  it("has a non-empty deployment to compare in the first place", () => {
    expect(Object.keys(manifest.contracts).length).toBeGreaterThan(0);
    expect(Object.keys(CONTRACTS).length).toBeGreaterThan(0);
  });

  it("covers every economic contract the manifest deployed, and claims no others", () => {
    const mine = Object.keys(CONTRACTS).sort();
    const theirs = Object.keys(manifest.contracts).sort();
    // Both directions. A contract the API knows about and the manifest does not
    // is drift too: it is an address no deployment record accounts for.
    expect(mine).toEqual(theirs);
  });

  it.each(Object.keys(manifest.contracts))("agrees on the address of %s", (key) => {
    const mine = CONTRACTS[key];
    const theirs = manifest.contracts[key];
    expect(mine).toBeDefined();
    expect(theirs).toBeDefined();
    expect(
      sameAddress(mine!.address, theirs!.address),
      `contracts.ts has ${mine!.address}, manifest has ${theirs!.address}`,
    ).toBe(true);
  });

  it.each(Object.keys(manifest.contracts))("agrees on the deployment block of %s", (key) => {
    const mine = CONTRACTS[key]!.deploymentBlock;
    const theirs = manifest.contracts[key]!.deploymentBlock;
    // Each side must hold a real answer before the two are compared. `undefined`
    // is not one, and two undefineds would otherwise "agree" -- a field that
    // quietly stopped existing would read as parity.
    for (const [side, value] of [["contracts.ts", mine], ["manifest", theirs]] as const) {
      expect(
        value === null || (typeof value === "number" && Number.isInteger(value) && value > 0),
        `${side} has a deployment block of ${String(value)} for ${key}`,
      ).toBe(true);
    }
    // null is meaningful on this deployment: the oracle anchor was reused and
    // its deployment transaction was never recorded. It must stay null in both
    // places rather than being quietly filled in with a plausible number.
    expect(mine).toBe(theirs);
  });

  it("agrees on the collateral asset", () => {
    expect(sameAddress(COLLATERAL.address, manifest.collateral.address)).toBe(true);
    expect(COLLATERAL.decimals).toBe(manifest.collateral.decimals);
    // U+20AE, not ASCII. Three contracts on this chain answer symbol() with a
    // USD-stablecoin ticker, so the string has to match exactly.
    expect(COLLATERAL.symbol).toBe(manifest.collateral.symbol);
  });

  it("does not treat a real deployed token as a mock", () => {
    expect(manifest.collateral.mock).toBe(false);
    expect(COLLATERAL.usable).toBe(true);
  });
});
