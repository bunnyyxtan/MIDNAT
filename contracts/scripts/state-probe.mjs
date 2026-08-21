/**
 * Read-only snapshot of the deployed Midnat protocol on the chain named by
 * the deployment manifest. Operational tool: it answers "what does the chain
 * actually say right now" without touching a key or sending a transaction.
 *
 * ABIs are loaded from the Foundry build output, never hand-written: a
 * hand-typed tuple that swaps two struct fields decodes into plausible
 * garbage, which is worse than a crash.
 *
 *   pnpm --filter @midnat/contracts run forge:build
 *   node scripts/state-probe.mjs [address ...]
 */
import { readFileSync } from "node:fs";
import { Contract, JsonRpcProvider, Wallet, formatUnits } from "ethers";

const here = (p) => new URL(p, import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(here(p), "utf8"));
const abiOf = (artifact) => {
  try {
    return readJson(`../out/${artifact}`).abi;
  } catch {
    throw new Error(`Missing forge artifact ${artifact}. Run: pnpm --filter @midnat/contracts run forge:build`);
  }
};

const reg = readJson("../deployments/1952.json");
const provider = new JsonRpcProvider(reg.rpcUrl, reg.chainId, { staticNetwork: true });

const ch = new Contract(
  reg.contracts.clearingHouse.address,
  abiOf("MidnatClearingHouse.sol/MidnatClearingHouse.json"),
  provider,
);
const vault = new Contract(reg.contracts.vault.address, abiOf("MidnatVault.sol/MidnatVault.json"), provider);
const anchor = new Contract(
  reg.contracts.oracleAnchor.address,
  abiOf("MidnatOracleAnchor.sol/MidnatOracleAnchor.json"),
  provider,
);
const token = new Contract(reg.collateral.address, abiOf("IERC20Metadata.sol/IERC20Metadata.json"), provider);

const e6 = (v) => formatUnits(v, 6);
const e8 = (v) => formatUnits(v, 8);

const block = await provider.getBlockNumber();
console.log(`chain ${reg.chainId} block ${block}  ${new Date().toISOString()}`);

const [minC, minS, gof, gmode, totalOi, custody, required, netPnl, unpaid, nextId] = await Promise.all([
  ch.minCollateralE6(),
  ch.minSizeE6(),
  ch.globalOiFactorBps(),
  ch.globalMode(),
  ch.totalOiE6(),
  ch.custodyLedgerE6(),
  ch.requiredBackingE6(),
  ch.netTraderPnlMinusFundingE6(),
  ch.totalUnpaidClaimE6(),
  ch.nextPositionId(),
]);
console.log(
  `CH   mode=${gmode} minCollateral=${e6(minC)} minSize=${e6(minS)} globalOiFactorBps=${gof} ` +
    `totalOi=${e6(totalOi)} custody=${e6(custody)} requiredBacking=${e6(required)} ` +
    `netTraderPnlMinusFunding=${e6(netPnl)} unpaidClaims=${e6(unpaid)} nextPositionId=${nextId}`,
);

const [assets, supply, free, insolvent] = await Promise.all([
  vault.totalAssets(),
  vault.totalSupply(),
  vault.freeLiquidity(),
  vault.isInsolvent(),
]);
const navE6 = assets / 10n ** BigInt(reg.collateral.decimals - 6);
console.log(
  `VAULT totalAssets=${e6(assets)} navE6=${e6(navE6)} shares=${formatUnits(supply, 12)} ` +
    `freeLiquidity=${e6(free)} insolvent=${insolvent}`,
);
console.log(`      globalCapacity=${e6((navE6 * BigInt(gof)) / 10000n)} (global OI cap at this NAV)`);

const now = Math.floor(Date.now() / 1000);
for (const m of reg.markets) {
  const [mkt, agg, an] = await Promise.all([ch.getMarket(m.symbolKey), ch.getAgg(m.symbolKey), anchor.latestFor(m.symbol)]);
  const p = mkt.params;
  const marketCap = (navE6 * BigInt(p.marketOiFactorBps)) / 10000n;
  const sideCap = (marketCap * BigInt(p.sideOiFactorBps)) / 10000n;
  const age = an.timestamp > 0n ? now - Number(an.timestamp) : null;
  let mark = "n/a";
  try {
    mark = e8(await ch.markPriceE8(m.symbolKey));
  } catch (err) {
    mark = `REVERT ${(err.shortMessage ?? err.message).slice(0, 40)}`;
  }
  console.log(
    `${m.symbol.padEnd(6)} listed=${mkt.listed} mode=${mkt.mode} maxLev=${p.maxLeverageX}x mm=${p.maintenanceMarginBps}bps ` +
      `fees(open/close/liq)=${p.openFeeBps}/${p.closeFeeBps}/${p.liqFeeBps}bps spread=${p.baseSpreadBps}bps ` +
      `impact=${p.impactScaleBps}/${p.impactMaxBps}bps oi(mkt/side)=${p.marketOiFactorBps}/${p.sideOiFactorBps}bps ` +
      `conf<=${p.maxConfidenceBps}bps age<=${p.maxPriceAgeSec}s`,
  );
  console.log(
    `       caps: market=${e6(marketCap)} side=${e6(sideCap)} | oi long=${e6(agg.longOiE6)} short=${e6(agg.shortOiE6)} | ` +
      `funding=${agg.fundingRateMilliBpsPerHour} mbps/h cum=${agg.cumFundingMilliBpsSec} lastAccrual=${
        agg.lastFundingAccrualAt > 0n ? `${now - Number(agg.lastFundingAccrualAt)}s ago` : "never"
      }`,
  );
  console.log(
    `       anchor: price=${e8(an.price)} conf=${an.confidenceBps}bps age=${age === null ? "none" : `${age}s`} | markPriceE8=${mark}`,
  );
}

console.log(`roles owner=${await ch.owner()} riskKeeper=${await ch.riskKeeper()} fundingKeeper=${await ch.fundingKeeper()}`);
console.log(`anchor signer=${await anchor.signer()}`);

const accounts = new Map();
const add = (label, address) => accounts.set(address.toLowerCase(), `${label} ${address}`);
add("deployer", reg.deployer);
try {
  const keys = JSON.parse(readFileSync(here("../../services/api/.keys/xlayer-testnet.json"), "utf8"));
  for (const [name, value] of Object.entries(keys)) {
    if (typeof value === "string" && value.startsWith("0x") && value.length === 66) {
      add(name.replace(/PrivateKey$/, ""), new Wallet(value).address);
    }
  }
} catch {
  console.log("(no local key file; skipping its addresses)");
}
for (const extra of process.argv.slice(2)) add("arg", extra);

for (const label of accounts.values()) {
  const address = label.split(" ").pop();
  const [bal, gas, avail, allowance, ids, claim] = await Promise.all([
    token.balanceOf(address),
    provider.getBalance(address),
    ch.availableE6(address),
    token.allowance(address, reg.contracts.clearingHouse.address),
    ch.positionIdsOf(address),
    ch.unpaidClaimE6(address),
  ]);
  console.log(
    `${label}  ${reg.collateral.symbol}=${e6(bal)} OKB=${formatUnits(gas, 18)} chAvailable=${e6(avail)} ` +
      `allowance=${allowance === 2n ** 256n - 1n ? "unlimited" : e6(allowance)} positions=${ids.length} unpaidClaim=${e6(claim)}`,
  );
  for (const id of ids) {
    const pos = await ch.getPosition(id);
    if (pos.status !== 1n) continue;
    const [equity, liq, funding] = await Promise.all([ch.equityE6(id), ch.liquidationPriceE8(id), ch.fundingOwedE6(id)]);
    const sym = reg.markets.find((m) => m.symbolKey === pos.symbolKey)?.symbol ?? pos.symbolKey;
    console.log(
      `    #${id} ${sym} ${pos.isLong ? "LONG" : "SHORT"} size=${e6(pos.sizeE6)} collateral=${e6(pos.collateralE6)} ` +
        `entry=${e8(pos.entryPriceE8)} equity=${e6(equity)} liq=${e8(liq)} fundingOwed=${e6(funding)}`,
    );
  }
}
