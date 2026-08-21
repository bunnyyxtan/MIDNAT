/**
 * The launch-gate decision, as a pure function.
 *
 * Live clearing-house launch state is the honest source for whether this
 * release is open, NOT the deployment manifest: launch can be activated on
 * chain after deploy, so the manifest's deploy-time value is historical
 * evidence, not current truth. While the chain reports launch disabled, the
 * clearing house and vault revert LaunchLocked() on deposit, openPosition,
 * placeLimitOrder and vault deposit. This decides, from the live launch state
 * and the intents alone, whether the single write path must refuse before any
 * provider call or wallet prompt.
 *
 * It is deliberately conservative in two directions and permissive in one:
 *  - it refuses when ANY intent in a run is launch-gated and launch is
 *    disabled (an approval + deposit pair is refused as a unit);
 *  - it FAILS CLOSED when the live launch state is unknown -- the chain could
 *    not be read -- refusing launch-gated intents rather than opening exposure
 *    on a guess. Unknown is reported honestly as unavailable, never as locked;
 *  - it never refuses a run made only of custody exits (close, withdraw,
 *    claim, cancel), whatever the launch state, because the contracts do not
 *    launch-gate those and a released-locked, emergency or unreadable
 *    deployment must still let custody out. Executing a resting order is gated
 *    because it opens a new position.
 *
 * The gate lives here as a pure function so it can be tested without a browser,
 * a wallet, or a chain; the hook wires it to real state.
 */
import { isLaunchGatedKind, type WriteIntent } from '@midnat/protocol-client';

/**
 * Live launch status as the gate sees it.
 *  - 'OPEN'        live clearing house reports launchEnabled true
 *  - 'LOCKED'      live clearing house reports launchEnabled false
 *  - 'UNAVAILABLE' live launch state could not be read from the chain
 * There is no manifest-derived value here on purpose: the gate never consults
 * deploy-time launch state as current truth.
 */
export type LaunchStatus = 'OPEN' | 'LOCKED' | 'UNAVAILABLE';

/** What the write path must do about a run's launch state, and why. */
export type LaunchGateDecision = 'PROCEED' | 'LOCKED' | 'UNAVAILABLE';

export interface LaunchGateInput {
  /** Live launch status read from the clearing house, never from the manifest. */
  readonly status: LaunchStatus;
  readonly intents: readonly WriteIntent[];
}

/**
 * The gate decision for a run.
 *
 * PROCEED means the run may go to simulation and signing exactly as before; if
 * the chain then races and reverts LaunchLocked(), the write path decodes and
 * reports that revert with the identical locked copy.
 *
 * LOCKED means the live chain says launch is disabled and this run holds a
 * launch-gated intent: refuse with the calm release-locked copy.
 *
 * UNAVAILABLE means live launch state could not be read and this run holds a
 * launch-gated intent: refuse fail-closed with honest chain-unavailable copy.
 * Never conflated with LOCKED -- unknown is not locked.
 *
 * A run made only of custody exits always returns PROCEED, whatever the status.
 */
export function launchGateDecision({ status, intents }: LaunchGateInput): LaunchGateDecision {
  if (status === 'OPEN') return 'PROCEED';
  const gated = intents.some((intent) => isLaunchGatedKind(intent.kind));
  if (!gated) return 'PROCEED';
  return status === 'LOCKED' ? 'LOCKED' : 'UNAVAILABLE';
}

/**
 * True when this run must be refused up front for launch state, for any
 * reason (locked or unreadable). Kept as a thin predicate over
 * launchGateDecision so the write path can branch on the reason for its copy.
 */
export function isLaunchBlocked(input: LaunchGateInput): boolean {
  return launchGateDecision(input) !== 'PROCEED';
}
