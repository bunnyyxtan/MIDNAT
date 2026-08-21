#!/usr/bin/env node
/**
 * ADVERSARIAL WITHDRAWAL PROBE against the DEPLOYED contracts, read-only.
 *
 * The Foundry suite proves the guard against a locally compiled vault. This
 * proves the same guard on the vault that is actually live: every attack is
 * an eth_call simulated FROM a real share holder, so the node executes the
 * deployed bytecode and returns the deployed revert selector. No key is
 * touched and no transaction is sent.
 *
 * EVERY call here is pinned to one block. NAV drifts upward second by second
 * while a position pays funding, so an unpinned boundary test reads a ceiling
 * that has already moved by the time it is attacked, and reports a hole that
 * does not exist.
 *
 * READ THE REVERT, NOT JUST THE REFUSAL. Every real holder on this deployment
 * is smaller than free liquidity, so their refusals are the share-value bound
 * and would happen identically in a vault with no floor at all. Section 3b
 * therefore attacks the floor from a holder large enough to reach it, created
 * by an eth_call state override for the duration of one simulated call, and
 * asserts that the maximum named in the revert payload IS free liquidity.
 * That override is a synthetic storage state, not a reachable distribution:
 * balances no longer sum to totalSupply, so it proves which branch of the
 * deployed limit logic fires, and nothing about the economics.
 *
 * What it checks:
 *   1. freeLiquidity() equals min(NAV - requiredBacking, held - claims)
 *      recomputed independently from live reads.
 *   2. The ceiling a whole-vault holder would face is free liquidity itself,
 *      and the gap to NAV is exactly the capital backing open interest.
 *   3. maxWithdraw(holder) == min(value of their shares, free liquidity),
 *      and withdraw / redeem are refused past it (the share bound here).
 *   3b. With an overridden whale balance: maxWithdraw collapses to exactly
 *      freeLiquidity, withdraw(free) is clean, withdraw(free + 1) reverts
 *      naming free as the max, and the share path refuses too (the floor).
 *   4. settleToClearingHouse(1) from an EOA reverts NotClearingHouse.
 *
 *   node scripts/withdraw-guard-probe.mjs [holderAddress ...]
 */
import { readFileSync } from "node:fs";
import { AbiCoder, Contract, Interface, JsonRpcProvider, formatUnits, keccak256, toBeHex } from "ethers";

const here = (p) => new URL(p, import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(here(p), "utf8"));
const abiOf = (artifact) => readJson(`../out/${artifact}`).abi;

const reg = readJson("../deployments/1952.json");
const provider = new JsonRpcProvider(reg.rpcUrl, reg.chainId, { staticNetwork: true });

const vaultAbi = abiOf("MidnatVault.sol/MidnatVault.json");
const chAbi = abiOf("MidnatClearingHouse.sol/MidnatClearingHouse.json");
const vault = new Contract(reg.contracts.vault.address, vaultAbi, provider);
const ch = new Contract(reg.contracts.clearingHouse.address, chAbi, provider);
const token = new Contract(reg.collateral.address, abiOf("IERC20Metadata.sol/IERC20Metadata.json"), provider);
const iface = new Interface(vaultAbi);
const chIface = new Interface(chAbi);

const u6 = (v) => `${formatUnits(v, 6)} ${reg.collateral.symbol}`;
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures += 1;
  console.log(`   ${ok ? "ok  " : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
  return ok;
};

/** Decode a revert into "ErrorName(args)" using either contract's ABI. */
const nameRevert = (err) => {
  const data = err?.data ?? err?.info?.error?.data ?? err?.error?.data;
  if (!data || data === "0x") return err?.shortMessage ?? String(err?.message ?? err);
  for (const i of [iface, chIface]) {
    const parsed = i.parseError(data);
    if (parsed) {
      const args = parsed.args.map((a) => (typeof a === "bigint" ? a.toString() : String(a)));
      return `${parsed.name}(${args.join(", ")})`;
    }
  }
  return `unknown revert ${String(data).slice(0, 18)}…`;
};

/** eth_call a state-changing function at a pinned block, without sending it. */
const simulate = async (contract, fn, args, from, blockTag, overrides) => {
  try {
    if (overrides) {
      const data = iface.encodeFunctionData(fn, args);
      await provider.send("eth_call", [
        { to: reg.contracts.vault.address, from, data },
        `0x${blockTag.toString(16)}`,
        overrides,
      ]);
      return { reverted: false };
    }
    await contract[fn].staticCall(...args, { from, blockTag });
    return { reverted: false };
  } catch (err) {
    return { reverted: true, reason: nameRevert(err) };
  }
};

/** eth_call a view at a pinned block with a state override, decoded. */
const readWith = async (fn, args, blockTag, overrides) => {
  const raw = await provider.send("eth_call", [
    { to: reg.contracts.vault.address, data: iface.encodeFunctionData(fn, args) },
    `0x${blockTag.toString(16)}`,
    overrides,
  ]);
  return iface.decodeFunctionResult(fn, raw)[0];
};

/**
 * Locate the ERC-20 balances mapping in the deployed vault's storage, by
 * finding the slot whose keccak(holder, slot) entry equals the holder's real
 * balance. Discovered rather than assumed: a hardcoded layout would silently
 * stop matching if the contract were recompiled with different inheritance.
 */
const findBalancesSlot = async (holder, balance, blockTag) => {
  if (balance === 0n) return null;
  const coder = AbiCoder.defaultAbiCoder();
  for (let slot = 0; slot < 14; slot += 1) {
    const key = keccak256(coder.encode(["address", "uint256"], [holder, slot]));
    const raw = await provider.getStorage(reg.contracts.vault.address, key, blockTag);
    if (BigInt(raw) === balance) return key;
  }
  return null;
};

const main = async () => {
  const blockTag = await provider.getBlockNumber();
  const at = { blockTag };
  console.log(`\n════ MIDNAT DEPLOYED WITHDRAWAL-GUARD PROBE · chain ${reg.chainId} ════`);
  console.log(`   vault          : ${reg.contracts.vault.address}`);
  console.log(`   clearing house : ${reg.contracts.clearingHouse.address}`);
  console.log(`   pinned block   : ${blockTag}  (every read and every simulated call)\n`);

  // ---- 1. the live numbers, and the formula recomputed from them ----
  const [held, nav, free, required, claims, supply, oi, insolvent] = await Promise.all([
    token.balanceOf(reg.contracts.vault.address, at),
    vault.totalAssets(at),
    vault.freeLiquidity(at),
    ch.requiredBackingE6(at),
    ch.totalUnpaidClaimE6(at),
    vault.totalSupply(at),
    ch.totalOiE6(at),
    vault.isInsolvent(at),
  ]);

  console.log("── LIVE VAULT STATE");
  console.log(`   tokens held        : ${u6(held)}`);
  console.log(`   NAV (totalAssets)  : ${u6(nav)}`);
  console.log(`   required backing   : ${u6(required)}   (open interest ${u6(oi)})`);
  console.log(`   deferred claims    : ${u6(claims)}`);
  console.log(`   freeLiquidity      : ${u6(free)}`);
  console.log(`   shares outstanding : ${supply.toString()}   insolvent=${insolvent}\n`);

  const cash = held > claims ? held - claims : 0n;
  const aboveFloor = nav > required ? nav - required : 0n;
  const expected = aboveFloor < cash ? aboveFloor : cash;
  console.log("── 1. THE ADVERTISED CEILING IS THE FORMULA, RECOMPUTED INDEPENDENTLY");
  check("freeLiquidity == min(NAV - requiredBacking, held - claims)", free === expected, `${u6(free)}`);
  check("free liquidity never exceeds tokens actually held", free <= held);
  check("LP liquidity does not overlap a senior claim", free + claims <= held);

  // ---- 2. what the whole vault could take out ----
  const wholeVault = await vault.convertToAssets(supply, at);
  console.log("\n── 2. THE FLOOR, SEEN FROM THE WHOLE VAULT");
  console.log(`   every share is worth : ${u6(wholeVault)}`);
  // Share conversion floors, so redeeming every share yields marginally less
  // than NAV. The floor itself is defined against NAV, so that is where the
  // reservation has to be exact.
  check("share conversion never rounds in the LPs' favour", wholeVault <= nav, `${u6(wholeVault)} <= ${u6(nav)}`);
  if (aboveFloor <= cash) {
    check(
      "capital reserved against open interest is exactly requiredBacking",
      nav - free === required,
      `${u6(nav)} - ${u6(free)} = ${u6(required)}`,
    );
  } else {
    check("the cash term binds: free liquidity is held minus claims", free === cash, `${u6(free)} = ${u6(cash)}`);
  }

  // ---- 3. find a real share holder to attack from ----
  const candidates = [
    ...process.argv.slice(2),
    reg.roles.owner,
    reg.deployer,
    "0x9CDfa6f47CEC94f51E9AB72BFE10f8aa8c2967c8",
    "0xEa01946282AB374fca21242bBCC43f5f0C51FA6b",
  ].filter((a) => /^0x[0-9a-fA-F]{40}$/.test(a));

  let holder = null;
  let holderShares = 0n;
  for (const a of [...new Set(candidates.map((c) => c.toLowerCase()))]) {
    const bal = await vault.balanceOf(a, at);
    if (bal > holderShares) {
      holder = a;
      holderShares = bal;
    }
  }

  console.log("\n── 3. ATTACKS, SIMULATED AGAINST THE DEPLOYED BYTECODE");
  if (!holder) {
    console.log("   no share holder among the known addresses; pass one as an argument to probe the LP paths");
  } else {
    const [maxW, maxR, shareValue] = await Promise.all([
      vault.maxWithdraw(holder, at),
      vault.maxRedeem(holder, at),
      vault.convertToAssets(holderShares, at),
    ]);
    console.log(`   holder             : ${holder}`);
    console.log(`   shares             : ${holderShares.toString()}  worth ${u6(shareValue)}`);
    console.log(`   maxWithdraw        : ${u6(maxW)}`);
    console.log(`   maxRedeem          : ${maxR.toString()} shares\n`);

    const ownBound = shareValue < free ? shareValue : free;
    check(
      "maxWithdraw == min(value of their shares, free liquidity)",
      maxW === ownBound,
      shareValue < free ? "their own stake binds here" : "the free-liquidity floor binds here",
    );

    const atCeiling = await simulate(vault, "withdraw", [maxW, holder, holder], holder, blockTag);
    check("withdraw(maxWithdraw) simulates clean", maxW === 0n || !atCeiling.reverted, atCeiling.reason ?? "");

    const overCeiling = await simulate(vault, "withdraw", [maxW + 1n, holder, holder], holder, blockTag);
    check("withdraw(maxWithdraw + 1) is refused", overCeiling.reverted, overCeiling.reason ?? "NOT REFUSED");

    const overFree = await simulate(vault, "withdraw", [free + 1n, holder, holder], holder, blockTag);
    check("withdraw(freeLiquidity + 1) is refused", overFree.reverted, overFree.reason ?? "NOT REFUSED");

    if (nav > maxW) {
      const wholeNav = await simulate(vault, "withdraw", [nav, holder, holder], holder, blockTag);
      check("withdraw(entire NAV) is refused", wholeNav.reverted, wholeNav.reason ?? "NOT REFUSED");
    }

    const overShares = await simulate(vault, "redeem", [maxR + 1n, holder, holder], holder, blockTag);
    check("redeem(maxRedeem + 1) is refused on the share path", overShares.reverted, overShares.reason ?? "NOT REFUSED");
  }

  // ---- 3b. the floor itself, attacked by a holder big enough to reach it ----
  //
  // Section 3 attacks from a real holder, and that holder's ceiling is the
  // value of their own shares (10.04) rather than free liquidity (12.54). Its
  // refusals therefore prove the share bound, NOT the free-liquidity floor:
  // every one of them would also be refused by a vault with no floor at all.
  //
  // To attack the floor itself the node has to execute the deployed bytecode
  // for a holder large enough to reach it, and no such holder exists on chain.
  // An eth_call state override mints shares for the duration of the simulated
  // call only: still read-only, still the deployed bytecode, nothing signed
  // and nothing written.
  console.log("\n── 3b. THE FLOOR ITSELF, VIA AN eth_call STATE OVERRIDE");
  const slotKey = holder ? await findBalancesSlot(holder, holderShares, blockTag) : null;
  if (!slotKey) {
    check("balances slot located, so the floor can be attacked directly", false, "not found: section skipped");
  } else {
    const whaleShares = supply * 10n;
    const overrides = {
      [reg.contracts.vault.address]: { stateDiff: { [slotKey]: toBeHex(whaleShares, 32) } },
    };
    const [whaleValue, whaleMaxW, whaleMaxR] = await Promise.all([
      readWith("convertToAssets", [whaleShares], blockTag, overrides),
      readWith("maxWithdraw", [holder], blockTag, overrides),
      readWith("maxRedeem", [holder], blockTag, overrides),
    ]);
    console.log(`   simulated stake    : ${whaleShares.toString()} shares worth ${u6(whaleValue)}`);
    console.log(`   maxWithdraw        : ${u6(whaleMaxW)}   (freeLiquidity ${u6(free)})\n`);

    check("the simulated stake is larger than the floor, so the floor is what binds", whaleValue > free);
    check(
      "maxWithdraw collapses to freeLiquidity, not to the stake",
      whaleMaxW === free,
      `${u6(whaleMaxW)} == ${u6(free)}`,
    );

    const atFloor = await simulate(vault, "withdraw", [free, holder, holder], holder, blockTag, overrides);
    check("withdraw(freeLiquidity) simulates clean", !atFloor.reverted, atFloor.reason ?? "");

    const overFloor = await simulate(vault, "withdraw", [free + 1n, holder, holder], holder, blockTag, overrides);
    check("withdraw(freeLiquidity + 1) is refused", overFloor.reverted, overFloor.reason ?? "NOT REFUSED");
    check(
      "and it is refused BY THE FLOOR: the advertised max in the revert is freeLiquidity",
      (overFloor.reason ?? "").startsWith("ERC4626ExceededMaxWithdraw") && (overFloor.reason ?? "").endsWith(`${free})`),
      overFloor.reason ?? "",
    );

    const overShareFloor = await simulate(
      vault,
      "redeem",
      [whaleMaxR + 1n, holder, holder],
      holder,
      blockTag,
      overrides,
    );
    check("redeem(maxRedeem + 1) is refused on the share path too", overShareFloor.reverted, overShareFloor.reason ?? "NOT REFUSED");
  }

  // ---- 4. the only other exit ----
  const intruder = "0x000000000000000000000000000000000000dEaD";
  const side = await simulate(vault, "settleToClearingHouse", [1n], intruder, blockTag);
  check("settleToClearingHouse from an EOA is refused", side.reverted, side.reason ?? "NOT REFUSED");

  console.log(`\n════ ${failures === 0 ? "ALL DEPLOYED-PATH CHECKS PASSED" : `${failures} CHECK(S) FAILED`} ════\n`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
