/**
 * Regenerate src/abi.generated.ts from the Foundry build output of the
 * DEPLOYED sources in contracts.
 *
 * The app must never carry a hand-copied ABI: a hand edit is how a client
 * silently starts encoding a call the contract does not have, or stops
 * decoding an error the contract does throw. The generated file records the
 * compiler and the source hash of every artifact it was built from, and
 * abi.generated.test.ts re-derives the file and fails on any drift.
 *
 *   pnpm --filter @midnat/contracts run forge:build
 *   pnpm --filter @midnat/protocol-client run gen:abi
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const OUT_DIR = new URL("../../protocol/out/", import.meta.url);
const TARGET = new URL("../src/abi.generated.ts", import.meta.url);

/** [exported const name, forge artifact path, why the app needs it] */
const SOURCES = [
  [
    "clearingHouseAbi",
    "MidnatClearingHouse.sol/MidnatClearingHouse.json",
    "trader custody, positions, settlement, liquidation, funding",
  ],
  ["vaultAbi", "MidnatVault.sol/MidnatVault.json", "ERC-4626 LP vault"],
  [
    "oracleAnchorAbi",
    "MidnatOracleAnchor.sol/MidnatOracleAnchor.json",
    "legacy single-signer price anchor (deployed baseline compatibility)",
  ],
  [
    "oracleAnchorV2Abi",
    "MidnatOracleAnchorV2.sol/MidnatOracleAnchorV2.json",
    "contract-bound threshold-quorum price anchor",
  ],
  [
    "insuranceFundAbi",
    "MidnatInsuranceFund.sol/MidnatInsuranceFund.json",
    "ring-fenced shortfall reserve and bad-debt ledger",
  ],
  [
    "reviewGateAbi",
    "MidnatReviewGate.sol/MidnatReviewGate.json",
    "independent reviewed-release authorization gate",
  ],
  [
    "erc20Abi",
    "IERC20Metadata.sol/IERC20Metadata.json",
    "collateral token (USD\u20ae0) balance, allowance, approve",
  ],
];

export function buildAbiModule() {
  const parts = [];
  const provenance = [];
  for (const [name, artifactPath, why] of SOURCES) {
    let raw;
    try {
      raw = readFileSync(new URL(artifactPath, OUT_DIR), "utf8");
    } catch {
      throw new Error(
        `Missing forge artifact ${artifactPath}. Run: pnpm --filter @midnat/contracts run forge:build`,
      );
    }
    const artifact = JSON.parse(raw);
    if (!Array.isArray(artifact.abi) || artifact.abi.length === 0) {
      throw new Error(`Artifact ${artifactPath} has no abi`);
    }
    const abi = JSON.stringify(artifact.abi, null, 2)
      .split("\n")
      .map((line, i) => (i === 0 ? line : `  ${line}`))
      .join("\n");
    const compiler = artifact.metadata?.compiler?.version ?? "unknown";
    const digest = createHash("sha256").update(JSON.stringify(artifact.abi)).digest("hex").slice(0, 16);
    provenance.push(` *   ${name.padEnd(16)} ${artifactPath}  solc ${compiler}  abi-sha256:${digest}`);
    parts.push(`/** ${why} */\nexport const ${name} = ${abi} as const;`);
  }

  return `/**
 * GENERATED FILE - DO NOT EDIT.
 *
 * Source of truth: the Foundry build of contracts/src, i.e. the exact
 * sources deployed to X Layer testnet. Regenerate with:
 *
 *   pnpm --filter @midnat/contracts run forge:build
 *   pnpm --filter @midnat/protocol-client run gen:abi
 *
${provenance.join("\n")}
 */

${parts.join("\n\n")}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const module = buildAbiModule();
  writeFileSync(TARGET, module);
  console.log(`wrote ${fileURLToPath(TARGET)} (${module.length} bytes)`);
}
