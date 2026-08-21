/**
 * The app's single write path to the protocol.
 *
 * Laws this enforces for every signature the product ever asks for:
 *  - simulate first, so a transaction that cannot succeed is never signed;
 *  - never fall back to an off-chain write when the chain path fails;
 *  - a submitted transaction that cannot be observed is UNKNOWN, not failed;
 *  - after a confirmed write, chain queries are refetched, never patched
 *    optimistically.
 */
import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  awaitOutcome,
  classifyWriteError,
  isLaunchGatedKind,
  launchLockedError,
  launchStatusUnavailableError,
  NO_ACCOUNT_ERROR,
  prepareWrite,
  readLaunchEnabled,
  submitWrite,
  WRONG_NETWORK_ERROR,
  type ProtocolError,
  type TxPhase,
  type WriteContext,
  type WriteIntent,
} from '@midnat/protocol-client';
import { useAcknowledgementGate } from '@/lib/legal/use-acknowledgement';
import { useSession } from '@/lib/session';
import { launchGateDecision, type LaunchStatus } from './launch-gate';
import { chainKeys } from './queries';
import { protocolPublicClient, protocolWalletClient, type Address } from './clients';

export interface StepState {
  readonly intent: WriteIntent;
  readonly phase: TxPhase | 'IDLE' | 'SIGNING';
  readonly hash: `0x${string}` | null;
  readonly error: ProtocolError | null;
}

export interface WriteRunState {
  /** Steps in submission order; empty until a run starts. */
  readonly steps: readonly StepState[];
  readonly activeIndex: number;
  readonly running: boolean;
  /** Set when the run ended without every step confirming. */
  readonly error: ProtocolError | null;
  /**
   * True when a transaction was submitted but its outcome could not be
   * observed. The product must not claim success or failure in this state.
   */
  readonly unknown: boolean;
  readonly done: boolean;
}

const IDLE: WriteRunState = {
  steps: [],
  activeIndex: -1,
  running: false,
  error: null,
  unknown: false,
  done: false,
};

export interface RunResult {
  readonly ok: boolean;
  readonly unknown: boolean;
  readonly error: ProtocolError | null;
  readonly hashes: readonly `0x${string}`[];
  /**
   * True when the run never started because the acknowledgement screen was
   * raised instead. It is not a failure and it carries no error: nothing was
   * prepared, nothing was signed, and the caller must say nothing at all. It
   * is a field on the result rather than a thrown value so the compiler makes
   * every call site decide what to do with it.
   */
  readonly blocked: boolean;
}

export interface RunOptions {
  /**
   * The visible label of the control the trader pressed, quoted back to them
   * on the acknowledgement screen so they know what to press afterwards.
   */
  readonly actionLabel?: string;
}

/**
 * Runs one or more intents in order, stopping at the first step that does not
 * confirm. Returns the outcome rather than throwing, because "the user
 * rejected the signature" is a normal product state, not an exception.
 */
export function useProtocolWrite() {
  const { address, wrongNetwork, getProvider } = useSession();
  const requireAcknowledgement = useAcknowledgementGate();
  const qc = useQueryClient();
  const [state, setState] = useState<WriteRunState>(IDLE);
  const runningRef = useRef(false);

  const reset = useCallback(() => {
    if (runningRef.current) return;
    setState(IDLE);
  }, []);

  const context = useCallback((): WriteContext | ProtocolError => {
    if (!address) return NO_ACCOUNT_ERROR;
    if (wrongNetwork) return WRONG_NETWORK_ERROR;
    const provider = getProvider();
    if (!provider) return NO_ACCOUNT_ERROR;
    const account = address as Address;
    return {
      publicClient: protocolPublicClient(),
      walletClient: protocolWalletClient(provider, account),
      account,
    };
  }, [address, wrongNetwork, getProvider]);

  const invalidate = useCallback(() => {
    void qc.invalidateQueries({ queryKey: chainKeys.all });
  }, [qc]);

  const run = useCallback(
    async (
      intents: readonly WriteIntent[],
      options?: RunOptions,
    ): Promise<RunResult> => {
      if (runningRef.current) {
        return { ok: false, unknown: false, error: null, hashes: [], blocked: false };
      }
      // Launch gate: the LIVE clearing house is the honest source for whether
      // this release is open, not the deploy-time manifest -- launch can be
      // activated on chain after deployment. When the chain reports launch
      // disabled, the contracts revert LaunchLocked() on deposit, open and
      // limit placement, so this refuses those intents here, before the
      // acknowledgement screen, any provider call or any wallet prompt, and
      // shows the same release-locked explanation the chain would give. It is
      // checked ahead of the acknowledgement gate because launch state does not
      // depend on the trader: there is no reason to ask them to acknowledge
      // terms only to refuse them. Custody exits (close, withdraw, claim,
      // cancel) are not launch-gated and pass straight through, even in an
      // emergency mode or when the chain cannot be read.
      //
      // Fail closed: launch state is read live for any run carrying a
      // launch-gated intent, and if that read fails the run is refused with
      // honest chain-unavailable copy -- unknown is never described as locked.
      // Custody-only runs skip the read entirely so an unreadable chain never
      // blocks getting money out. If the chain later races and locks anyway,
      // prepareWrite below decodes the real LaunchLocked() and reports it
      // identically.
      let status: LaunchStatus = 'OPEN';
      const needsLaunchTruth = intents.some((intent) => isLaunchGatedKind(intent.kind));
      if (needsLaunchTruth) {
        try {
          status = (await readLaunchEnabled(protocolPublicClient())) ? 'OPEN' : 'LOCKED';
        } catch {
          status = 'UNAVAILABLE';
        }
      }
      const decision = launchGateDecision({ status, intents });
      if (decision !== 'PROCEED') {
        const error = decision === 'LOCKED' ? launchLockedError() : launchStatusUnavailableError();
        setState({ ...IDLE, error, done: true });
        return { ok: false, unknown: false, error, hashes: [], blocked: false };
      }
      // The acknowledgement gate stands before the wallet, not after it: no
      // simulation, no provider call, nothing for a trader to sign until the
      // terms and risks have been acknowledged in this browser. It is checked
      // here, in the one write path, so a new caller cannot forget it.
      if (!requireAcknowledgement(options?.actionLabel)) {
        return { ok: false, unknown: false, error: null, hashes: [], blocked: true };
      }
      const ctx = context();
      if (!('publicClient' in ctx)) {
        setState({ ...IDLE, error: ctx });
        return { ok: false, unknown: false, error: ctx, hashes: [], blocked: false };
      }

      runningRef.current = true;
      const steps: StepState[] = intents.map((intent) => ({
        intent,
        phase: 'IDLE',
        hash: null,
        error: null,
      }));
      const patch = (index: number, next: Partial<StepState>) => {
        steps[index] = { ...steps[index]!, ...next };
        setState((prev) => ({ ...prev, steps: [...steps], activeIndex: index }));
      };
      setState({ steps: [...steps], activeIndex: 0, running: true, error: null, unknown: false, done: false });

      const hashes: `0x${string}`[] = [];
      let failure: ProtocolError | null = null;
      let unknown = false;

      for (let i = 0; i < intents.length; i += 1) {
        const intent = intents[i]!;

        patch(i, { phase: 'SIGNING' });
        const prepared = await prepareWrite(ctx, intent);
        if (!prepared.ok) {
          failure = prepared.error;
          patch(i, { phase: 'BLOCKED', error: prepared.error });
          break;
        }

        let hash: `0x${string}`;
        try {
          hash = await submitWrite(ctx, intent);
        } catch (err) {
          const error = classifyWriteError(err);
          failure = error;
          patch(i, { phase: 'REJECTED', error });
          break;
        }
        hashes.push(hash);
        patch(i, { phase: 'PENDING', hash });

        const outcome = await awaitOutcome(ctx.publicClient, hash);
        if (outcome.phase === 'CONFIRMED') {
          patch(i, { phase: 'CONFIRMED' });
          // Each step's reads must reflect it before the next one simulates.
          invalidate();
          continue;
        }
        if (outcome.phase === 'UNKNOWN') {
          unknown = true;
          patch(i, { phase: 'UNKNOWN', error: outcome.error });
          failure = outcome.error;
          break;
        }
        failure = outcome.error;
        patch(i, { phase: outcome.phase, error: outcome.error });
        break;
      }

      runningRef.current = false;
      const ok = !failure && hashes.length === intents.length;
      setState((prev) => ({
        ...prev,
        running: false,
        done: true,
        error: failure,
        unknown,
        activeIndex: prev.activeIndex,
      }));
      invalidate();
      return { ok, unknown, error: failure, hashes, blocked: false };
    },
    [context, invalidate, requireAcknowledgement],
  );

  return { ...state, run, reset, ready: !!address && !wrongNetwork };
}
