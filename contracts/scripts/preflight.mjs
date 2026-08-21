#!/usr/bin/env node
/**
 * Preflight for a real X Layer Testnet deployment.
 *
 * Reads the chain and reports everything the deploy and the live fire depend
 * on: wallet gas, collateral identity and balances, the anchor's signer set,
 * and whether every market has a price fresh enough to trade against. It writes
 * nothing and spends nothing, strictly read-only.
 *
 * The current deployment reuses the quorum oracle V2. This preflight defaults
 * to V2 and proves the keyfile oracle signer is a *member* of the on-chain
 * signer set (it never assumes a sole signer). V1 remains selectable:
 *
 *   node scripts/preflight.mjs                         # v2 (default)
 *   ORACLE_ANCHOR_VERSION=v1 node scripts/preflight.mjs # legacy single signer
 */
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, Wallet, formatEther, formatUnits } from "ethers";
import { MARKETS } from "./markets.mjs";
import {
  anchorGateClear,
  defaultAnchorAddress,
  evaluateV1Signer,
  evaluateV2Quorum,
  findPrivateKeyLeaks,
  isLocalChain,
  redactPrivateKeys,
  resolveAnchorVersion,
} from "./preflight-lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(here, "..", "..", "..");
const DEPLOYMENTS_DIR = join(here, "..", "deployments");

const releaseSelector = JSON.parse(
  readFileSync(join(DEPLOYMENTS_DIR, "1952-release.json"), "utf8"),
);
if (
  releaseSelector.chainId !== 1952 ||
  typeof releaseSelector.manifest !== "string" ||
  basename(releaseSelector.manifest) !== releaseSelector.manifest
) {
  throw new Error("Invalid chain-1952 release selector.");
}
const releaseManifestBytes = readFileSync(
  join(DEPLOYMENTS_DIR, releaseSelector.manifest),
);
const releaseManifestSha256 = createHash("sha256")
  .update(releaseManifestBytes)
  .digest("hex");
if (releaseManifestSha256 !== releaseSelector.manifestSha256) {
  throw new Error(
    `Release selector hash mismatch: expected ${releaseSelector.manifestSha256}, got ${releaseManifestSha256}.`,
  );
}
const releaseManifest = JSON.parse(releaseManifestBytes.toString("utf8"));

const CHAIN_ID = Number(process.env.CHAIN_ID ?? 1952);
const RPC_URL = process.env.RPC_URL ?? "https://testrpc.xlayer.tech/terigon";
const COLLATERAL = process.env.COLLATERAL_ADDRESS ?? releaseManifest.collateral.address;

const ANCHOR_VERSION = resolveAnchorVersion(process.env.ORACLE_ANCHOR_VERSION);
const releaseAnchor = releaseManifest.contracts.oracleAnchor.address;
const releaseClearingHouse = releaseManifest.contracts.clearingHouse.address;
const ANCHOR =
  process.env.ANCHOR_ADDRESS ??
  (ANCHOR_VERSION === "v2" ? releaseAnchor : defaultAnchorAddress(ANCHOR_VERSION));
const CLEARING_HOUSE =
  process.env.CLEARING_HOUSE_ADDRESS ?? releaseClearingHouse;
const EXPECTED_SIGNER_SET_HASH =
  process.env.ORACLE_SIGNER_SET_HASH ??
  (ANCHOR_VERSION === "v2"
    ? releaseManifest.contracts.oracleAnchor.signerSetHash
    : null);
const EXPECTED_THRESHOLD = process.env.ORACLE_THRESHOLD
  ? Number(process.env.ORACLE_THRESHOLD)
  : ANCHOR_VERSION === "v2"
    ? Number(releaseManifest.contracts.oracleAnchor.threshold)
    : null;

if (
  ANCHOR_VERSION === "v2" &&
  (ANCHOR.toLowerCase() !== releaseAnchor.toLowerCase() ||
    CLEARING_HOUSE.toLowerCase() !== releaseClearingHouse.toLowerCase())
) {
  throw new Error(
    "V2 preflight addresses must match the manifest selected by 1952-release.json.",
  );
}

const ERC20_ABI = [
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
];
const ANCHOR_V1_ABI = [
  "function signer() view returns (address)",
  "function owner() view returns (address)",
  "function latestFor(string symbol) view returns (tuple(uint256 price,uint256 confidenceBps,uint256 timestamp,uint256 anchoredAt))",
];
// V2 is a quorum oracle: it has no single owner(), so that selector is absent.
const ANCHOR_V2_ABI = [
  "function threshold() view returns (uint8)",
  "function signerSetHash() view returns (bytes32)",
  "function signerCount() view returns (uint256)",
  "function signerAt(uint256) view returns (address)",
  "function latestFor(string symbol) view returns (tuple(uint256 price,uint256 confidenceBps,uint256 timestamp,uint256 anchoredAt))",
];
const CLEARING_HOUSE_ABI = [
  "function anchor() view returns (address)",
  "function collateralToken() view returns (address)",
];

// All console output flows through here so a private key can never be printed,
// even if a future edit accidentally routes one into a log line. Labels that
// legitimately carry a public bytes32 (a signer-set hash) are exempt from the
// value redaction, because a hash and a key share the same 0x+64-hex shape.
const HASH_LABEL = /hash|digest/i;
const say = (text = "") => console.log(redactPrivateKeys(String(text)));
const line = (label, value) => {
  const rendered = HASH_LABEL.test(label) ? `   ${label.padEnd(22)}: ${value}` : redactPrivateKeys(`   ${label.padEnd(22)}: ${value}`);
  console.log(rendered);
};

const main = async () => {
  const keyfile = process.env.KEYFILE ?? join(REPO_ROOT, "services", "api", ".keys", "xlayer-testnet.json");
  if (!existsSync(keyfile)) throw new Error(`No keyfile at ${keyfile}.`);
  const keys = JSON.parse(readFileSync(keyfile, "utf8"));
  const roleAddressesPath =
    process.env.ROLE_ADDRESSES_FILE ??
    join(REPO_ROOT, "services", "api", ".keys", "role-addresses.json");
  const roleAddresses = existsSync(roleAddressesPath)
    ? JSON.parse(readFileSync(roleAddressesPath, "utf8")).roles ?? {}
    : {};

  const provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true });
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== CHAIN_ID) throw new Error(`RPC is chain ${net.chainId}, expected ${CHAIN_ID}.`);

  // Addresses only. The keys themselves never leave this process.
  const roles = {
    deployer:
      roleAddresses.deploymentDeployer ??
      new Wallet(keys.deployerPrivateKey).address,
    oracleSigner: new Wallet(keys.oracleSignerPrivateKey).address,
    lp:
      roleAddresses.lp ??
      (keys.lpPrivateKey ? new Wallet(keys.lpPrivateKey).address : null),
    trader:
      roleAddresses.trader ??
      (keys.traderPrivateKey ? new Wallet(keys.traderPrivateKey).address : null),
  };

  const block = await provider.getBlock("latest");
  const feeData = await provider.getFeeData();

  say(`\n── CHAIN`);
  line("rpc", RPC_URL);
  line("chain id", CHAIN_ID);
  line("head", `${block.number} at ${new Date(block.timestamp * 1000).toISOString()}`);
  line("gas price", `${formatUnits(feeData.gasPrice ?? 0n, "gwei")} gwei`);

  say(`\n── WALLETS (gas)`);
  const gas = {};
  for (const [role, address] of Object.entries(roles)) {
    if (!address) {
      line(role, "absent from keyfile");
      continue;
    }
    const bal = await provider.getBalance(address);
    gas[role] = bal;
    line(role, `${address}  ${formatEther(bal)} OKB`);
  }

  say(`\n── COLLATERAL (identity is the address, never the ticker)`);
  const token = new Contract(COLLATERAL, ERC20_ABI, provider);
  const [symbol, decimals, supply] = await Promise.all([token.symbol(), token.decimals(), token.totalSupply()]);
  line("address", COLLATERAL);
  line("symbol", `${symbol}  (bytes ${Buffer.from(symbol, "utf8").toString("hex")})`);
  line("decimals", decimals);
  line("total supply", formatUnits(supply, decimals));
  const held = {};
  for (const [role, address] of Object.entries(roles)) {
    if (!address) continue;
    held[role] = await token.balanceOf(address);
    line(`held by ${role}`, formatUnits(held[role], decimals));
  }

  say(`\n── RELEASE SELECTOR`);
  line("selector", "1952-release.json");
  line("manifest", releaseSelector.manifest);
  line("manifest sha256", releaseManifestSha256);

  say(`\n── ORACLE ANCHOR (${ANCHOR_VERSION}, release-selected)`);
  const abi = ANCHOR_VERSION === "v2" ? ANCHOR_V2_ABI : ANCHOR_V1_ABI;
  const anchor = new Contract(ANCHOR, abi, provider);
  const code = await provider.getCode(ANCHOR);
  line("address", ANCHOR);
  line("version", ANCHOR_VERSION);
  line("bytecode", `${(code.length - 2) / 2} bytes`);

  let anchorEval;
  if (ANCHOR_VERSION === "v2") {
    const [threshold, signerSetHash, signerCount] = await Promise.all([
      anchor.threshold(),
      anchor.signerSetHash(),
      anchor.signerCount(),
    ]);
    const signers = await Promise.all(
      Array.from({ length: Number(signerCount) }, (_, i) => anchor.signerAt(i)),
    );
    anchorEval = evaluateV2Quorum({
      chainId: CHAIN_ID,
      threshold,
      signerSetHash,
      signerCount,
      signers,
      keyfileSigner: roles.oracleSigner,
      expectedSignerSetHash: EXPECTED_SIGNER_SET_HASH,
      expectedThreshold: EXPECTED_THRESHOLD,
    });
    line("threshold", `${anchorEval.threshold}-of-${anchorEval.signerCount}`);
    line("signer-set hash", anchorEval.signerSetHash);
    line("expected hash", EXPECTED_SIGNER_SET_HASH ?? "(none supplied)");
    line("hash matches", anchorEval.hashSupplied ? (anchorEval.hashMatches ? "yes" : "NO. STOP") : "n/a");
    anchorEval.signers.forEach((s, i) => line(`signer[${i}]`, s));
    line("keyfile signer", roles.oracleSigner);
    line("keyfile is member", anchorEval.isMember ? "yes" : "NO. STOP");
  } else {
    const onChainSigner = await anchor.signer();
    anchorEval = evaluateV1Signer({ onChainSigner, keyfileSigner: roles.oracleSigner });
    line("on-chain signer", onChainSigner);
    line("keyfile signer", roles.oracleSigner);
    line("signers match", anchorEval.match ? "yes" : "NO. STOP");
    line("anchor owner", await anchor.owner());
  }

  const graphProblems = [];
  if (ANCHOR_VERSION === "v2") {
    say(`\n── RELEASE GRAPH LINKAGE`);
    const clearing = new Contract(
      CLEARING_HOUSE,
      CLEARING_HOUSE_ABI,
      provider,
    );
    const [boundAnchor, boundCollateral] = await Promise.all([
      clearing.anchor(),
      clearing.collateralToken(),
    ]);
    line("clearing house", CLEARING_HOUSE);
    line("bound anchor", boundAnchor);
    line("bound collateral", boundCollateral);
    if (String(boundAnchor).toLowerCase() !== ANCHOR.toLowerCase()) {
      graphProblems.push(
        `clearing house is bound to ${boundAnchor}, expected selected anchor ${ANCHOR}`,
      );
    }
    if (String(boundCollateral).toLowerCase() !== COLLATERAL.toLowerCase()) {
      graphProblems.push(
        `clearing house collateral is ${boundCollateral}, expected selected collateral ${COLLATERAL}`,
      );
    }
  }

  say(`\n── ANCHORED PRICES (a market cannot trade without a fresh one)`);
  const now = BigInt(block.timestamp);
  const stale = [];
  for (const m of MARKETS) {
    const a = await anchor.latestFor(m.symbol);
    if (a.timestamp === 0n) {
      stale.push(m.symbol);
      line(m.symbol, "never anchored");
      continue;
    }
    const age = now - a.timestamp;
    if (age > 120n) stale.push(m.symbol);
    line(m.symbol, `${formatUnits(a.price, 8)}  conf ${a.confidenceBps}bps  age ${age}s${age > 120n ? "  STALE" : ""}`);
  }

  say(`\n── VERDICT`);
  const problems = [];
  problems.push(...graphProblems);
  if (gas.deployer < 2_000_000n * (feeData.gasPrice ?? 0n)) problems.push("deployer gas is thin for a full deploy");
  if (!anchorGateClear(anchorEval)) problems.push(...anchorEval.problems);
  if (!roles.lp || !roles.trader) problems.push("no lp/trader key for the live fire");
  if (held.lp === 0n) problems.push("lp holds no collateral");
  if (held.trader === 0n) problems.push("trader holds no collateral");
  if (stale.length) problems.push(`no fresh price for ${stale.join(", ")}`);

  // Defensive: never let a private key escape through the result surface.
  const leaks = findPrivateKeyLeaks({ roles, gas: {}, anchorEval, problems });
  if (leaks.length) throw new Error(`refusing to print: private key material at ${leaks.join(", ")}`);

  if (problems.length === 0) say("   clear for deployment and live fire\n");
  else {
    problems.forEach((p) => say(`   ! ${p}`));
    process.exitCode = 1;
  }
  say();
};

main().catch((e) => {
  console.error(redactPrivateKeys(`\nPREFLIGHT FAILED: ${e.message}\n`));
  process.exit(1);
});
