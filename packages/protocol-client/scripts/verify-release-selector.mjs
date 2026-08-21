import {
  resolveReleaseSelection,
} from "../../../contracts/scripts/release-selector.mjs";

export const PROTOCOL_CLIENT_MANIFEST = "1952-production.json";

export function verifyProtocolClientRelease(repoRoot) {
  const selected = resolveReleaseSelection(repoRoot);
  if (selected.selector.manifest !== PROTOCOL_CLIENT_MANIFEST) {
    throw new Error(
      `protocol-client registry imports ${PROTOCOL_CLIENT_MANIFEST} but the release selector names ${selected.selector.manifest}`,
    );
  }
  return selected;
}

const invokedDirectly =
  process.argv[1] && process.argv[1].endsWith("verify-release-selector.mjs");
if (invokedDirectly) {
  const selected = verifyProtocolClientRelease();
  console.log(
    `protocol-client release selector verified: ${selected.manifestRepoPath} ${selected.manifestSha256}`,
  );
}