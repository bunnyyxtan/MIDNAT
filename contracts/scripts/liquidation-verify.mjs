/**
 * Liquidation verification probe: what the DEPLOYED clearing house says about
 * every currently-open position, in raw integers.
 *
 * Read-only. No key, no transaction. Every number here comes from an eth_call
 * against the canonical contract named in the deployment manifest -- never
 * from the API, never from the UI. This is the authority the other three
 * surfaces are reconciled against.
 *
 * ABIs come from the Foundry build output, never hand-written: a hand-typed
 * tuple that swaps two struct fields decodes into plausible garbage.
 *
 *   pnpm --filter @midnat/contracts run forge:build
 *   node scripts/liquidation-verify.mjs [positionId ...]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Contract, JsonRpcProvider, formatUnits, keccak256, toUtf8Bytes } from "ethers";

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

const e6 = (v) => formatUnits(v, 6);
const e8 = (v) => formatUnits(v, 8);

/* symbolKey is keccak256(symbol); build the reverse map from the chain's own
   key list crossed with the manifest's listed symbols. */
/* Pin every read to ONE block. Without this each call independently resolves
   "latest", so a position's collateral can come from a different block than
   its liquidation price and the recording is a blend that never existed. */
const block = await provider.getBlockNumber();
const at = { blockTag: block };

const keys = await ch.symbolKeys(at);
/* The manifest records markets as an array of {symbol, symbolKey}. Trust its
   recorded key, and cross-check it against keccak256(symbol) so a manifest
   typo cannot silently relabel a position. */
const symbolOf = new Map();
for (const m of reg.markets ?? []) {
  const derived = keccak256(toUtf8Bytes(m.symbol)).toLowerCase();
  const recorded = (m.symbolKey ?? derived).toLowerCase();
  if (recorded !== derived) throw new Error(`manifest symbolKey mismatch for ${m.symbol}`);
  symbolOf.set(recorded, m.symbol);
}
for (const k of keys) if (!symbolOf.has(k.toLowerCase())) symbolOf.set(k.toLowerCase(), `<unknown ${k.slice(0, 10)}>`);

const nextId = await ch.nextPositionId(at);
console.log(`chain ${reg.chainId} block ${block} @ ${new Date().toISOString()}`);
console.log(`clearingHouse ${reg.contracts.clearingHouse.address}`);
console.log(`nextPositionId ${nextId}  (ids 1..${nextId - 1n} have ever existed)\n`);

const wanted = process.argv.slice(2).map((a) => BigInt(a));
const ids = wanted.length ? wanted : Array.from({ length: Number(nextId) - 1 }, (_, i) => BigInt(i + 1));

const STATUS = { 0: "NONE", 1: "OPEN", 2: "CLOSED", 3: "LIQUIDATED" };
const openRecords = [];

for (const id of ids) {
  const p = await ch.getPosition(id, at);
  const status = STATUS[Number(p.status)] ?? `?${p.status}`;
  const sym = symbolOf.get(p.symbolKey.toLowerCase()) ?? p.symbolKey;
  if (status !== "OPEN") {
    console.log(`#${id}  ${status.padEnd(10)} ${sym} ${p.isLong ? "LONG " : "SHORT"} size ${e6(p.sizeE6)}`);
    continue;
  }

  const market = await ch.getMarket(p.symbolKey, at);
  const [equity, liqPx, funding, mm, mark, cum] = await Promise.all([
    ch.equityE6(id, at),
    ch.liquidationPriceE8(id, at),
    ch.fundingOwedE6(id, at),
    ch.maintenanceMarginE6(id, at),
    ch.markPriceE8(p.symbolKey, at),
    ch.pendingCumFundingMilliBpsSec(p.symbolKey, at),
  ]);

  const rec = {
    id: id.toString(),
    owner: p.owner,
    symbol: sym,
    side: p.isLong ? "LONG" : "SHORT",
    sizeE6: p.sizeE6.toString(),
    collateralE6: p.collateralE6.toString(),
    unitsE6: p.unitsE6.toString(),
    entryPriceE8: p.entryPriceE8.toString(),
    entryFundingMilliBpsSec: p.entryFundingMilliBpsSec.toString(),
    markE8: mark.toString(),
    pendingCumFundingMilliBpsSec: cum.toString(),
    maintenanceMarginBps: Number(market.params.maintenanceMarginBps),
    liqFeeBps: Number(market.params.liqFeeBps),
    maintenanceMarginE6: mm.toString(),
    fundingOwedE6: funding.toString(),
    equityE6: equity.toString(),
    liquidationPriceE8: liqPx.toString(),
    openedAt: p.openedAt?.toString?.() ?? null,
  };
  openRecords.push(rec);

  console.log(`#${id}  OPEN  ${sym} ${rec.side}   owner ${p.owner}`);
  console.log(`     collateralE6 ${rec.collateralE6}  ($${e6(p.collateralE6)})`);
  console.log(`     sizeE6       ${rec.sizeE6}  ($${e6(p.sizeE6)})  <- notional fixed at open`);
  console.log(`     unitsE6      ${rec.unitsE6}  (${e6(p.unitsE6)} units)`);
  console.log(`     entryPriceE8 ${rec.entryPriceE8}  ($${e8(p.entryPriceE8)})`);
  console.log(`     markE8       ${rec.markE8}  ($${e8(mark)})`);
  console.log(`     mmBps        ${rec.maintenanceMarginBps}   liqFeeBps ${rec.liqFeeBps}`);
  console.log(`     maintenance  ${rec.maintenanceMarginE6}  ($${e6(mm)})`);
  console.log(`     fundingOwed  ${rec.fundingOwedE6}  ($${e6(funding)})   (positive = trader owes)`);
  console.log(`     equity       ${rec.equityE6}  ($${e6(equity)})`);
  console.log(`     LIQ PRICE E8 ${rec.liquidationPriceE8}  ($${e8(liqPx)})  <- contract authority`);
  console.log(`     leverage     ${(Number(p.sizeE6) / Number(p.collateralE6)).toFixed(4)}x  (sizeE6/collateralE6)`);
  console.log("");
}

console.log("=== MACHINE READABLE (open positions) ===");
console.log(JSON.stringify(openRecords, null, 2));

/*
 * Commit the recording so the off-chain surfaces can be reconciled against the
 * contract's own answer without a network. It is a SNAPSHOT at a block, not a
 * live proof: re-run this script to refresh it. The positions it names may
 * since have closed, which is why the suites that read it reconcile the
 * recorded integers among themselves rather than asserting the chain still
 * holds these positions.
 */
const evidence = {
  note:
    "Recorded by contracts/scripts/liquidation-verify.mjs. Every field is an " +
    "eth_call against the deployed ClearingHouse at atBlock -- no API, no UI. " +
    "api-server/src/lib/liquidation.recorded-parity.test.ts and " +
    "app/src/lib/position-display.test.ts must reproduce liquidationPriceE8 " +
    "from the other fields with no network.",
  chainId: Number(reg.chainId),
  atBlock: block,
  clearingHouse: reg.contracts.clearingHouse.address,
  recordedAt: new Date().toISOString(),
  positions: openRecords,
};
const evidencePath = fileURLToPath(here(`../deployments/liquidation-open-positions-${reg.chainId}.json`));
writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`\nrecorded ${openRecords.length} open position(s) to ${evidencePath}`);
