import type { Hex } from 'viem';

const ZERO_DIGEST = `0x${'0'.repeat(64)}` as Hex;

export interface LiveFireReleaseState {
  readonly launchEnabled: boolean;
  readonly globalMode: number;
  readonly launchReviewDigest: Hex;
}

export function assertLiveFireActivated(state: LiveFireReleaseState): void {
  if (
    state.launchEnabled !== true ||
    state.launchReviewDigest.toLowerCase() === ZERO_DIGEST
  ) {
    throw new Error(
      `Live fire requires an activated release with a non-zero review digest ` +
        `(launch=${state.launchEnabled}, mode=${state.globalMode}, review=${state.launchReviewDigest}).`,
    );
  }
}

export function assertLiveFireReleaseReady(state: LiveFireReleaseState): void {
  assertLiveFireActivated(state);
  if (state.globalMode !== 0) {
    throw new Error(
      `Live fire risk-increasing writes require NORMAL mode ` +
        `(launch=${state.launchEnabled}, mode=${state.globalMode}, review=${state.launchReviewDigest}).`,
    );
  }
}

export function assertLiveFireWriteAllowed(
  state: LiveFireReleaseState,
  kind: 'risk-increasing' | 'position-close' | 'custody-withdraw',
): void {
  if (kind === 'custody-withdraw') {
    assertLiveFireActivated(state);
    return;
  }
  if (kind === 'position-close') {
    assertLiveFireActivated(state);
    if (state.globalMode === 2) {
      throw new Error(
        'HALTED mode intentionally freezes positions; governance must restore CLOSE_ONLY before close.',
      );
    }
    return;
  }
  assertLiveFireReleaseReady(state);
}

export function assertLiveFirePositionCloseAllowed(
  state: LiveFireReleaseState,
  marketMode: number,
): void {
  assertLiveFireWriteAllowed(state, 'position-close');
  if (marketMode === 2) {
    throw new Error(
      'HALTED market mode intentionally freezes this position; governance must restore CLOSE_ONLY before close.',
    );
  }
}

export function assertDistinctLiveFireActors(lp: string, trader: string): void {
  if (lp.toLowerCase() === trader.toLowerCase()) {
    throw new Error('Live fire requires distinct LP and trader actor addresses.');
  }
}