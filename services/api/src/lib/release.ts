/**
 * What this running process was built from.
 *
 * WHY THIS EXISTS. A deployed service is otherwise unable to answer the first
 * question any live audit asks: is the code I am looking at the code that is
 * running? Without a stamp, "we pushed the fix" and "the fix is live" are the
 * same sentence, and a stale build passes every test that was written against
 * the new source.
 *
 * build.mjs substitutes __MIDNAT_RELEASE__ at bundle time. Under vitest, or any
 * other runner that executes this TypeScript directly, that substitution never
 * happened, so the guard below reports an unbuilt process honestly instead of
 * throwing a ReferenceError on a field nobody was thinking about.
 */
declare const __MIDNAT_RELEASE__: BuildStamp | undefined;

export interface BuildStamp {
  /** Commit the bundle was built from, null when git was unavailable at build time. */
  commit: string | null;
  /** Author/commit date of that commit, ISO 8601, null when unknown. */
  commitAt: string | null;
  /** When the bundle was built, ISO 8601, null when this process was never bundled. */
  builtAt: string | null;
}

const UNBUILT: BuildStamp = { commit: null, commitAt: null, builtAt: null };

const BUILD: BuildStamp =
  typeof __MIDNAT_RELEASE__ === "undefined" ? UNBUILT : __MIDNAT_RELEASE__;

const STARTED_AT = new Date().toISOString();

export interface ReleaseStamp extends BuildStamp {
  service: "api";
  /** When this process started, ISO 8601. Distinguishes a redeploy from a restart. */
  startedAt: string;
  uptimeSec: number;
  node: string;
  runtimeMode: string;
}

export function releaseStamp(): ReleaseStamp {
  return {
    service: "api",
    ...BUILD,
    startedAt: STARTED_AT,
    uptimeSec: Math.floor(process.uptime()),
    node: process.version,
    runtimeMode: process.env["NODE_ENV"] ?? "unknown",
  };
}
