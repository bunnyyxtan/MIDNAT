/**
 * Midnat runtime mode.
 *
 * MIDNAT_RUNTIME selects how strictly the server is allowed to talk about
 * money. It is deliberately NOT derived from NODE_ENV: a developer may want
 * production-grade truth enforcement locally, and a hosted preview must never
 * silently relax it.
 *
 *   production-testnet  Public, judged, user-facing. Every user-visible
 *                       financial number must have a real source: settled
 *                       on-chain state, a live external reference, or the
 *                       protocol's own database of real user activity.
 *                       Fabricated liquidity, invented APR, seeded volume and
 *                       seeded open interest are FORBIDDEN and are treated as
 *                       boot-time faults, not warnings.
 *
 *   development         Same code paths, same truth surfaces. Violations are
 *                       reported loudly but do not halt boot, so a developer
 *                       can iterate on a half-wired feature.
 *
 * There is no "demo" mode and there is never going to be one. The absence of a
 * mode that permits invented numbers is the point: a number is either sourced
 * or it is not shown.
 */

export type RuntimeMode = "production-testnet" | "development";

const RAW = (process.env.MIDNAT_RUNTIME ?? "").trim().toLowerCase();

function resolveMode(): RuntimeMode {
  if (RAW === "production-testnet") return "production-testnet";
  if (RAW === "development" || RAW === "") return "development";
  throw new Error(
    `MIDNAT_RUNTIME="${RAW}" is not a recognised runtime mode. ` +
      `Use "production-testnet" or "development".`,
  );
}

export const RUNTIME_MODE: RuntimeMode = resolveMode();

/** True when the server is serving a public, judged, truth-enforced surface. */
export const IS_PRODUCTION_TESTNET = RUNTIME_MODE === "production-testnet";

/**
 * Raised when code tries to publish a financial number that has no real
 * source. Callers should prefer returning an explicit UNAVAILABLE state over
 * throwing; this exists for the cases where a fabricated value would otherwise
 * reach a user unnoticed.
 */
export class FabricatedValueError extends Error {
  constructor(what: string, detail: string) {
    super(
      `Fabricated financial value blocked: ${what}. ${detail} ` +
        `In production-testnet, show zero when the real value is zero and ` +
        `UNAVAILABLE when there is no source. Never invent activity.`,
    );
    this.name = "FabricatedValueError";
  }
}

/**
 * Assert that a user-visible financial number is sourced.
 *
 * In production-testnet this throws; in development it logs and continues so
 * that partially wired features remain iterable. Use it at the boundary where
 * a number becomes user-visible, not deep inside a calculation.
 */
export function assertSourced(
  condition: boolean,
  what: string,
  detail: string,
): void {
  if (condition) return;
  const err = new FabricatedValueError(what, detail);
  if (IS_PRODUCTION_TESTNET) throw err;
  // eslint-disable-next-line no-console
  console.warn(`[truth] ${err.message}`);
}
