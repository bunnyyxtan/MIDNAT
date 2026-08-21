#!/usr/bin/env node
/**
 * Verify a deployment against the chain, and reconcile chain state with the
 * manifest and the committed listing config.
 *
 * Four independent things happen here:
 *
 *  1. BYTECODE. The runtime code at each address is compared against what this
 *     repo compiles. Solidity writes constructor arguments into immutable slots
 *     inside the runtime code, so a byte-exact match is not expected: those
 *     slots are masked out of both sides and then every masked value is checked
 *     against what it is supposed to be. Masking without checking would let a
 *     contract with the right code and the wrong scale factor pass.
 *
 *  2. STATE. Roles, globals, every market's risk parameters, custody and NAV are
 *     read back and checked against the manifest and markets.mjs. The reused
 *     anchor's live signer is read from the anchor itself, not from the
 *     manifest: an anchor whose signer has rotated away publishes nothing this
 *     protocol will accept, and no other check here would notice.
 *
 *  3. RECEIPTS. Every transaction the manifest claims is fetched and matched
 *     against its recorded block, gas and, for listings, its own event. This
 *     is what makes a hand-recovered manifest entry trustworthy.
 *
 *  4. EVENTS. Replayed from the deployment block in <=100-block windows, the
 *     hard cap this RPC enforces.
 *
 *   node scripts/verify-chain.mjs [FROM_BLOCK=<n>] [CHAIN_ID=<n>]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AbiCoder, Contract, Interface, JsonRpcProvider, formatUnits, keccak256, toBeHex, toUtf8Bytes } from "ethers";
import { MARKETS, GLOBALS, paramsForTier } from "./markets.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "out");
const LOG_WINDOW = 100; // this RPC rejects wider eth_getLogs ranges outright

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures += 1;
  console.log(`   ${ok ? "ok  " : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
  return ok;
};
const info = (label, value) => console.log(`   ${label.padEnd(26)}: ${value}`);
const artifactOf = (name) => JSON.parse(readFileSync(join(OUT, `${name}.sol`, `${name}.json`), "utf8"));
const word = (v) => toBeHex(v, 32).toLowerCase();
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/**
 * Split the CBOR metadata trailer off a runtime blob. Two identical sources
 * compiled through different toolchains differ only here, and saying so is more
 * useful than a bare mismatch.
 */
const splitMetadata = (hex) => {
  const bytes = Buffer.from(hex.slice(2), "hex");
  if (bytes.length < 2) return { body: bytes.toString("hex"), metadata: "" };
  const len = bytes.readUInt16BE(bytes.length - 2);
  if (len + 2 > bytes.length) return { body: bytes.toString("hex"), metadata: "" };
  const cut = bytes.length - len - 2;
  return { body: bytes.subarray(0, cut).toString("hex"), metadata: bytes.subarray(cut).toString("hex") };
};

/** Zero the immutable ranges and return them, so both can be judged separately. */
const maskImmutables = (hex, refs) => {
  const bytes = Buffer.from(hex.slice(2), "hex");
  const slots = [];
  for (const ranges of Object.values(refs ?? {})) {
    for (const { start, length } of ranges) {
      slots.push({ start, value: "0x" + bytes.subarray(start, start + length).toString("hex") });
      bytes.fill(0, start, start + length);
    }
  }
  return { hex: "0x" + bytes.toString("hex"), slots };
};

/**
 * @param expected  label -> 32-byte value every immutable slot must be one of.
 *                  Null skips the value check (used for contracts this repo did
 *                  not deploy in this run).
 */
const verifyBytecode = async (provider, name, address, expected) => {
  const art = artifactOf(name);
  const onChain = await provider.getCode(address);
  console.log(`\n   ${name} @ ${address}`);
  if (onChain === "0x") return check(`${name} has code`, false);

  const live = maskImmutables(onChain, art.deployedBytecode.immutableReferences);
  const local = maskImmutables(art.deployedBytecode.object, art.deployedBytecode.immutableReferences);
  const a = splitMetadata(live.hex);
  const b = splitMetadata(local.hex);

  if (a.body === b.body && a.metadata === b.metadata) {
    check(`${name} runtime bytecode matches this repo`, true, `(${onChain.length / 2 - 1} bytes, ${live.slots.length} immutable slots)`);
  } else if (a.body === b.body) {
    check(`${name} runtime bytecode matches this repo`, true, "(executable code identical; CBOR metadata trailer differs: different compilation path, same logic)");
  } else {
    check(`${name} runtime bytecode matches this repo`, false, `on-chain body ${a.body.length / 2} bytes vs local ${b.body.length / 2} bytes`);
  }

  const values = new Map(); // value -> slot count
  for (const s of live.slots) values.set(s.value.toLowerCase(), (values.get(s.value.toLowerCase()) ?? 0) + 1);
  if (!expected) {
    for (const [v, n] of values) info(`  immutable (unpinned)`, `${v.slice(0, 26)}…  x${n}`);
    return;
  }
  const wanted = new Map(Object.entries(expected).map(([label, v]) => [word(v), label]));
  const unexpected = [...values.keys()].filter((v) => !wanted.has(v));
  check(
    `${name} immutables are only the expected values`,
    unexpected.length === 0,
    unexpected.length ? `unexpected: ${unexpected.join(", ")}` : "",
  );
  for (const [value, label] of wanted) {
    const n = values.get(value) ?? 0;
    check(`  immutable ${label}`, n > 0, `${n} slot(s) = ${value.replace(/^0x0+/, "0x")}`);
  }
};

/**
 * The reused anchor cannot be checked the same way, and pretending otherwise
 * would be the dishonest part. It was deployed in P0 by a different toolchain:
 * its own metadata trailer records solc 0.8.36 where this repo pins 0.8.26, so
 * byte equality is not expected. Rebuilding this repo's anchor source through
 * the same standard pipeline reproduces its length exactly (3093 body bytes)
 * and differs only in 35 zero-push opcodes, a compiler-patch encoding
 * difference. That is an explanation, not a proof, so what gets checked here is
 * what can be proven: the code has not changed since it was pinned, and the
 * EIP-712 domain it verifies signatures against is the one this protocol signs.
 */
const verifyAnchor = async (provider, manifest) => {
  const rec = manifest.contracts.oracleAnchor;
  const code = await provider.getCode(rec.address);
  const version = rec.version ?? "v1";
  console.log(`\n   ${version === "v2" ? "MidnatOracleAnchorV2" : "MidnatOracleAnchor"} @ ${rec.address}`);
  check(
    "anchor runtime code is unchanged since it was pinned",
    typeof rec.runtimeCodeHash === "string" &&
      same(keccak256(code), rec.runtimeCodeHash) &&
      Number(rec.runtimeCodeBytes) === code.length / 2 - 1,
    `${code.length / 2 - 1} bytes, keccak ${keccak256(code).slice(0, 18)}…`,
  );
  const isV2 = version === "v2";
  const domain = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      isV2
        ? ["bytes32", "bytes32", "bytes32", "uint256", "address"]
        : ["bytes32", "bytes32", "bytes32", "uint256"],
      [
        keccak256(
          toUtf8Bytes(
            isV2
              ? "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
              : "EIP712Domain(string name,string version,uint256 chainId)",
          ),
        ),
        keccak256(toUtf8Bytes("Midnat Oracle")),
        keccak256(toUtf8Bytes(isV2 ? "2" : "1")),
        manifest.chainId,
        ...(isV2 ? [rec.address] : []),
      ],
    ),
  );
  if (isV2) {
    const anchor = new Contract(rec.address, artifactOf("MidnatOracleAnchorV2").abi, provider);
    check(
      "anchor's EIP-712 domain is the one this protocol signs",
      same(await anchor.domainSeparator(), domain),
      domain,
    );
  } else {
    check(
      "anchor's EIP-712 domain is the one this protocol signs",
      code.includes(domain.slice(2)),
      `${domain.slice(0, 18)}…`,
    );
  }
};

const main = async () => {
  const requestedChainId = Number(process.env.CHAIN_ID ?? 1952);
  let manifestPath;
  let manifest;
  if (requestedChainId === 1952) {
    const {
      rejectLegacyManifestOverrides,
      resolveReleaseSelection,
    } = await import("./release-selector.mjs");
    rejectLegacyManifestOverrides();
    const selected = resolveReleaseSelection();
    manifestPath = selected.manifestAbsolutePath;
    manifest = selected.manifest;
  } else {
    manifestPath = join(here, "..", "deployments", `${requestedChainId}.json`);
    if (!existsSync(manifestPath)) throw new Error(`No manifest at ${manifestPath}.`);
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  }
  const provider = new JsonRpcProvider(manifest.rpcUrl, manifest.chainId, { staticNetwork: true });

  const chArt = artifactOf("MidnatClearingHouse");
  const vaultArt = artifactOf("MidnatVault");
  const insuranceArt = artifactOf("MidnatInsuranceFund");
  const reviewGateArt = artifactOf("MidnatReviewGate");
  const anchorArt = artifactOf(
    manifest.contracts.oracleAnchor.version === "v2"
      ? "MidnatOracleAnchorV2"
      : "MidnatOracleAnchor",
  );
  const chAddr = manifest.contracts.clearingHouse.address;
  const vaultAddr = manifest.contracts.vault.address;
  const insuranceAddr = manifest.contracts.insuranceFund.address;
  const reviewGateAddr = manifest.contracts.reviewGate.address;
  const anchorAddr = manifest.contracts.oracleAnchor.address;
  const ch = new Contract(chAddr, chArt.abi, provider);
  const vault = new Contract(vaultAddr, vaultArt.abi, provider);
  const insurance = new Contract(insuranceAddr, insuranceArt.abi, provider);
  const reviewGate = new Contract(reviewGateAddr, reviewGateArt.abi, provider);
  const anchor = new Contract(anchorAddr, anchorArt.abi, provider);
  const token = new Contract(
    manifest.collateral.address,
    ["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"],
    provider,
  );
  const dp = manifest.collateral.decimals;
  const amt = (v) => `${formatUnits(v, dp)} ${manifest.collateral.symbol}`;

  console.log(`\n════ MIDNAT DEPLOYMENT VERIFICATION, chain ${manifest.chainId} ════`);
  info("manifest", manifestPath);
  info("status", manifest.status);
  info("head", await provider.getBlockNumber());

  const tokenDecimals = Number(await token.decimals());
  check("collateral decimals match the manifest", tokenDecimals === dp, `${tokenDecimals}`);
  const scale = 10n ** BigInt(tokenDecimals - 6);

  console.log(`\n── 1. BYTECODE (independent of any explorer)`);
  await verifyBytecode(provider, "MidnatVault", vaultAddr, {
    asset: manifest.collateral.address,
    underlyingDecimals: tokenDecimals,
    assetScaleE6: scale,
  });
  await verifyBytecode(provider, "MidnatClearingHouse", chAddr, {
    collateralToken: manifest.collateral.address,
    anchor: anchorAddr,
    vault: vaultAddr,
    insuranceFund: insuranceAddr,
    reviewGate: reviewGateAddr,
    launchAuthority: manifest.roles.launchAuthority,
    assetScaleE6: scale,
  });
  await verifyBytecode(provider, "MidnatInsuranceFund", insuranceAddr, {
    collateralToken: manifest.collateral.address,
    assetScaleE6: scale,
  });
  await verifyBytecode(provider, "MidnatReviewGate", reviewGateAddr, {
    reviewer: manifest.roles.reviewAuthority,
  });
  if (manifest.contracts.oracleAnchor.version === "v2") {
    // The immutable quorum hash, threshold and domain are checked from getters
    // below; masking them here isolates whether the executable body is this
    // repository's V2 anchor rather than merely code with the same public state.
    await verifyBytecode(provider, "MidnatOracleAnchorV2", anchorAddr, null);
  }
  await verifyAnchor(provider, manifest);

  console.log(`\n── 2. WIRING, SCALES AND ROLES`);
  check("clearing house collateral is the committed asset", same(await ch.collateralToken(), manifest.collateral.address));
  check("clearing house anchor is the reused anchor", same(await ch.anchor(), anchorAddr));
  check("clearing house points at the vault", same(await ch.vault(), vaultAddr));
  check("clearing house points at the insurance fund", same(await ch.insuranceFund(), insuranceAddr));
  check("clearing house points at the review gate", same(await ch.reviewGate(), reviewGateAddr));
  check("vault points back at the clearing house", same(await vault.clearingHouse(), chAddr));
  check("vault asset is the committed collateral", same(await vault.asset(), manifest.collateral.address));
  check("insurance points back at the clearing house", same(await insurance.clearingHouse(), chAddr));
  check("insurance points at the vault", same(await insurance.vault(), vaultAddr));
  check("review gate pins the independent reviewer", same(await reviewGate.reviewer(), manifest.roles.reviewAuthority));
  check("clearing house assetScaleE6 = 10^(decimals-6)", (await ch.assetScaleE6()) === scale, scale.toString());
  check("vault assetScaleE6 = 10^(decimals-6)", (await vault.assetScaleE6()) === scale, scale.toString());
  for (const [role, getter] of [
    ["owner", () => ch.owner()],
    ["pendingOwner", () => ch.pendingOwner()],
    ["riskKeeper", () => ch.riskKeeper()],
    ["fundingKeeper", () => ch.fundingKeeper()],
    ["launchAuthority", () => ch.launchAuthority()],
  ]) {
    const actual = await getter();
    check(`${role} is the recorded address`, same(actual, manifest.roles[role]), actual);
  }
  check("launch remains locked", (await ch.launchEnabled()) === manifest.launch.enabled, String(manifest.launch.enabled));
  check("launch review digest matches the manifest", same(await ch.launchReviewDigest(), manifest.launch.reviewDigest));
  check("global mode matches launch state", Number(await ch.globalMode()) === (manifest.launch.enabled ? 0 : 1));
  if (manifest.contracts.oracleAnchor.version === "v2") {
    const [threshold, signerSetHash, signerCount] = await Promise.all([
      anchor.threshold(),
      anchor.signerSetHash(),
      anchor.signerCount(),
    ]);
    check("anchor threshold matches the manifest", Number(threshold) === Number(manifest.contracts.oracleAnchor.threshold), `${threshold}`);
    check("anchor signer-set hash matches the manifest", same(signerSetHash, manifest.contracts.oracleAnchor.signerSetHash), signerSetHash);
    check("anchor signer count matches the manifest", Number(signerCount) === manifest.contracts.oracleAnchor.signers.length, `${signerCount}`);
    for (let index = 0; index < Number(signerCount); index += 1) {
      const liveSigner = await anchor.signerAt(index);
      check(`anchor signer[${index}] matches the manifest`, same(liveSigner, manifest.contracts.oracleAnchor.signers[index]), liveSigner);
    }
  } else {
    const liveSigner = await anchor.signer();
    check("anchor's LIVE signer is the recorded oracle signer", same(liveSigner, manifest.roles.oracleSigner), liveSigner);
    info("anchor owner", await anchor.owner());
  }

  console.log(`\n── 3. GLOBAL RISK PARAMETERS`);
  check("globalOiFactorBps", Number(await ch.globalOiFactorBps()) === GLOBALS.globalOiFactorBps, String(GLOBALS.globalOiFactorBps));
  check("minCollateralE6", (await ch.minCollateralE6()) === BigInt(GLOBALS.minCollateralE6), amt(GLOBALS.minCollateralE6));
  check("minSizeE6", (await ch.minSizeE6()) === BigInt(GLOBALS.minSizeE6), amt(GLOBALS.minSizeE6));

  console.log(`\n── 4. MARKETS (chain vs committed listing config)`);
  const FIELDS = Object.keys(paramsForTier(MARKETS[0].tier));
  for (const m of MARKETS) {
    const onChain = await ch.getMarket(keccak256(toUtf8Bytes(m.symbol)));
    const want = paramsForTier(m.tier);
    const drift = FIELDS.filter((f) => String(onChain.params[f]) !== String(want[f]));
    check(
      `${m.symbol.padEnd(5)} ${m.tier.padEnd(8)} listed with committed parameters`,
      onChain.listed && onChain.symbol === m.symbol && drift.length === 0,
      drift.length ? `DRIFT: ${drift.join(", ")}` : `mode ${onChain.mode}, lev ${onChain.params.maxLeverageX}x`,
    );
    // A market the anchor has never priced is listed but untradeable.
    const px = await anchor.latestFor(m.symbol);
    check(
      `  ${m.symbol} has an anchored price`,
      px.price > 0n,
      px.price > 0n
        ? `$${formatUnits(px.price, 8)}, anchored ${Math.round(Date.now() / 1000) - Number(px.anchoredAt)}s ago`
        : "never anchored; listed but untradeable",
    );
  }

  console.log(`\n── 5. MANIFEST RECEIPTS (every claimed transaction, re-fetched)`);
  const chIface = new Interface(chArt.abi);
  for (const r of manifest.receipts) {
    const rc = await provider.getTransactionReceipt(r.txHash);
    if (!check(`${r.step.padEnd(26)} mined`, rc !== null && rc.status === 1, r.txHash)) continue;
    check(`  block and gas match the manifest`, rc.blockNumber === r.block && rc.gasUsed.toString() === r.gasUsed, `block ${rc.blockNumber}, gas ${rc.gasUsed}`);
    if (r.step.startsWith("deploy ")) {
      const name = r.step.slice(7);
      const key = {
        MidnatVault: "vault",
        MidnatInsuranceFund: "insuranceFund",
        MidnatClearingHouse: "clearingHouse",
      }[name];
      check(
        `  created the recorded address`,
        Boolean(key) && same(rc.contractAddress, manifest.contracts[key].address),
        key ? manifest.contracts[key].address : `unknown deployment step ${name}`,
      );
    }
    if (r.step.startsWith("listMarket ")) {
      const symbol = r.step.slice(11);
      const listed = rc.logs
        .filter((l) => same(l.address, chAddr))
        .map((l) => {
          try {
            return chIface.parseLog(l);
          } catch {
            return null;
          }
        })
        .find((p) => p?.name === "MarketListed" && p.args[1] === symbol);
      check(`  emitted MarketListed(${symbol})`, Boolean(listed), listed ? `key ${listed.args[0].slice(0, 10)}…` : "no matching event in this receipt");
    }
  }

  console.log(`\n── 6. CUSTODY AND NAV`);
  const [chHeld, vaultHeld, ledger, nav, shares, nextId, totalOi] = await Promise.all([
    token.balanceOf(chAddr),
    token.balanceOf(vaultAddr),
    ch.custodyLedgerE6(),
    vault.totalAssets(),
    vault.totalSupply(),
    ch.nextPositionId(),
    ch.totalOiE6(),
  ]);
  check("clearing house holds exactly what its ledger claims", chHeld === ledger * scale, `held ${amt(chHeld)}, ledger ${amt(ledger * scale)}`);
  info("vault balance", amt(vaultHeld));
  info("vault totalAssets (NAV)", amt(nav));
  info("vault shares", shares.toString());
  info("open interest", amt(totalOi * scale));
  info("next position id", nextId.toString());

  // Smallest NAV that admits one minimum position, with the contract's integer
  // floors applied in the same order the contract applies them.
  const ceilDiv = (a, b) => (a + b - 1n) / b;
  const minSize = BigInt(GLOBALS.minSizeE6);
  const worst = MARKETS.map((m) => {
    const p = paramsForTier(m.tier);
    const marketCap = ceilDiv(minSize * 10000n, BigInt(p.sideOiFactorBps));
    return { symbol: m.symbol, nav: ceilDiv(marketCap * 10000n, BigInt(p.marketOiFactorBps)) };
  });
  info("NAV for one min position", worst.map((w) => `${w.symbol} ${formatUnits(w.nav, 6)}`).join("  "));

  console.log(`\n── 7. EVENT REPLAY (${LOG_WINDOW}-block windows, the cap this RPC enforces)`);
  // The replay is resumable: this RPC caps getLogs at 100 blocks, so a full
  // replay from deployment is thousands of windows, more than one shell
  // budget. Progress (last verified block + running event totals) persists in a
  // checkpoint next to the manifest; repeated runs walk the range to head, and
  // only a run that reaches head prints the reconciliation as PASS. A partial
  // run says exactly which range it verified and counts as a failure.
  const from = Number(process.env.FROM_BLOCK ?? manifest.contracts.vault.deploymentBlock);
  const head = await provider.getBlockNumber();
  const ckptPath = join(here, "..", "deployments", `replay-checkpoint-${manifest.chainId}.json`);
  const iface = new Interface([...chArt.abi, ...vaultArt.abi.filter((f) => f.type !== "constructor")]);

  let cursor = from;
  const counts = new Map();
  if (existsSync(ckptPath)) {
    try {
      const ck = JSON.parse(readFileSync(ckptPath, "utf8"));
      if (ck.chainId !== manifest.chainId || ck.from !== from || !Number.isInteger(ck.lastVerifiedBlock) || ck.lastVerifiedBlock < from) {
        info("checkpoint ignored", `covers a different range (from ${ck.from}); restarting at ${from}`);
      } else if (ck.lastVerifiedBlock > head) {
        // A checkpoint ahead of the sampled head means this RPC is behind the
        // node that served the previous run (or a reorg happened). Trusting it
        // would report a "full" replay without a single getLogs call.
        info("checkpoint ignored", `claims block ${ck.lastVerifiedBlock} but this RPC's head is ${head}; restarting at ${from}`);
      } else {
        // Anchor the checkpoint to the canonical chain: the block it claims to
        // have verified must still carry the hash it was verified under.
        const anchor = await provider.getBlock(ck.lastVerifiedBlock);
        if (!ck.lastVerifiedBlockHash || anchor?.hash !== ck.lastVerifiedBlockHash) {
          info("checkpoint ignored", `block ${ck.lastVerifiedBlock} hash ${anchor?.hash?.slice(0, 18)}… no longer matches the checkpoint's ${String(ck.lastVerifiedBlockHash).slice(0, 18)}… (reorg or different chain); restarting at ${from}`);
        } else {
          cursor = ck.lastVerifiedBlock + 1;
          for (const [name, n] of Object.entries(ck.counts ?? {})) counts.set(name, n);
          info("checkpoint resumed", `${from} → ${ck.lastVerifiedBlock} already verified, hash-anchored (${ckptPath})`);
        }
      }
    } catch {
      info("checkpoint ignored", "unreadable; restarting from the deployment block");
    }
  }

  const CONCURRENCY = Number(process.env.REPLAY_CONCURRENCY ?? 6);
  const BUDGET_MS = Number(process.env.REPLAY_BUDGET_MS ?? 240_000); // stop cleanly inside the ~300s shell budget
  const startedAt = Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fetchWindow = async (start, end) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await provider.getLogs({ address: [chAddr, vaultAddr], fromBlock: start, toBlock: end });
      } catch (e) {
        if (attempt >= 5) throw new Error(`getLogs ${start}-${end} failed after ${attempt} attempts: ${e.message}`);
        await sleep(500 * attempt); // rate limiting and transient RPC errors back off, they do not restart the replay
      }
    }
  };

  let windows = 0;
  let ranOutOfBudget = false;
  while (cursor <= head) {
    if (Date.now() - startedAt > BUDGET_MS) {
      ranOutOfBudget = true;
      break;
    }
    // A contiguous batch of windows, fetched concurrently; the checkpoint only
    // advances once the whole batch has been counted, so an interrupt can never
    // record blocks it did not read.
    const batch = [];
    for (let i = 0; i < CONCURRENCY && cursor + i * LOG_WINDOW <= head; i += 1) {
      const start = cursor + i * LOG_WINDOW;
      batch.push({ start, end: Math.min(start + LOG_WINDOW - 1, head) });
    }
    const results = await Promise.all(batch.map((w) => fetchWindow(w.start, w.end)));
    for (const logs of results) {
      for (const l of logs) {
        let name = "unrecognised";
        try {
          name = iface.parseLog(l)?.name ?? "unrecognised";
        } catch {
          /* an event from the other contract's ABI */
        }
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    windows += batch.length;
    cursor = batch[batch.length - 1].end + 1;
    const endBlock = await provider.getBlock(cursor - 1);
    writeFileSync(
      ckptPath,
      JSON.stringify(
        {
          chainId: manifest.chainId,
          from,
          lastVerifiedBlock: cursor - 1,
          lastVerifiedBlockHash: endBlock?.hash ?? null,
          counts: Object.fromEntries(counts),
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
  }

  info("blocks verified this run", `${windows} window(s) of ≤${LOG_WINDOW} blocks`);
  for (const [name, n] of [...counts].sort()) info(`  ${name}`, n);
  if (counts.size === 0) info("  (no events)", "nothing has happened on these contracts yet");

  if (ranOutOfBudget || cursor <= head) {
    check(
      "event replay reached chain head",
      false,
      `PARTIAL: verified ${from} → ${cursor - 1} of ${head} (${head - cursor + 1} blocks remain); checkpoint saved, re-run to continue`,
    );
  } else {
    check("event replay reached chain head", true, `full range ${from} → ${head} verified`);
    // Reconcile the replayed history against the same state sections 5 and 6
    // read: every manifest receipt must sit inside the verified range, the
    // listings the receipts claim must all have been seen as events, and the
    // clearing house's own position counter must equal the openings replayed.
    const outOfRange = manifest.receipts.filter((r) => r.block < from || r.block > head);
    check("every manifest receipt is inside the verified range", outOfRange.length === 0, outOfRange.map((r) => r.step).join(", ") || `${manifest.receipts.length} receipts`);
    const listedSeen = counts.get("MarketListed") ?? 0;
    check("MarketListed events match the manifest's markets", listedSeen === manifest.markets.length, `${listedSeen} on chain vs ${manifest.markets.length} in the manifest`);
    const opened = counts.get("PositionOpened") ?? 0;
    check("PositionOpened events match nextPositionId", BigInt(opened) === nextId - 1n, `${opened} openings vs nextPositionId ${nextId}`);
    const closed = (counts.get("PositionClosed") ?? 0) + (counts.get("PositionLiquidated") ?? 0);
    check("closures never exceed openings", closed <= opened, `${closed} closed/liquidated of ${opened} opened`);
  }

  console.log(`\n════ ${failures === 0 ? "VERIFIED: chain matches the manifest and the committed config" : `${failures} CHECK(S) FAILED`} ════\n`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error(`\nVERIFICATION FAILED: ${e.message}\n`);
  process.exit(1);
});
