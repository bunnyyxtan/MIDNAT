import { describe, expect, it } from 'vitest';

import {
  assertDistinctLiveFireActors,
  assertLiveFireActivated,
  assertLiveFirePositionCloseAllowed,
  assertLiveFireReleaseReady,
  assertLiveFireWriteAllowed,
} from './live-fire-safety';

const digest = `0x${'1'.repeat(64)}` as const;
const zeroDigest = `0x${'0'.repeat(64)}` as const;

describe('live-fire safety boundary', () => {
  it('accepts only an activated NORMAL release with a signed review digest', () => {
    expect(() =>
      assertLiveFireReleaseReady({
        launchEnabled: true,
        globalMode: 0,
        launchReviewDigest: digest,
      }),
    ).not.toThrow();
    for (const state of [
      { launchEnabled: false, globalMode: 0, launchReviewDigest: digest },
      { launchEnabled: true, globalMode: 1, launchReviewDigest: digest },
      { launchEnabled: true, globalMode: 0, launchReviewDigest: zeroDigest },
    ]) {
      expect(() => assertLiveFireReleaseReady(state)).toThrow(
        /activated release|NORMAL mode/,
      );
    }
  });

  it('matches CLOSE_ONLY and HALTED exit policy exactly', () => {
    const closeOnly = {
      launchEnabled: true,
      globalMode: 1,
      launchReviewDigest: digest,
    };
    expect(() => assertLiveFireActivated(closeOnly)).not.toThrow();
    expect(() =>
      assertLiveFireWriteAllowed(closeOnly, 'position-close'),
    ).not.toThrow();
    expect(() =>
      assertLiveFireWriteAllowed(closeOnly, 'custody-withdraw'),
    ).not.toThrow();
    expect(() =>
      assertLiveFireWriteAllowed(closeOnly, 'risk-increasing'),
    ).toThrow(/NORMAL mode/);

    const halted = { ...closeOnly, globalMode: 2 };
    expect(() =>
      assertLiveFireWriteAllowed(halted, 'custody-withdraw'),
    ).not.toThrow();
    expect(() =>
      assertLiveFireWriteAllowed(halted, 'position-close'),
    ).toThrow(/HALTED mode intentionally freezes positions/);
    expect(() =>
      assertLiveFirePositionCloseAllowed(closeOnly, 2),
    ).toThrow(/HALTED market mode intentionally freezes/);

    expect(() =>
      assertLiveFireWriteAllowed(
        {
          launchEnabled: false,
          globalMode: 1,
          launchReviewDigest: zeroDigest,
        },
        'custody-withdraw',
      ),
    ).toThrow(/activated release/);
  });

  it('refuses one key reused for both actors', () => {
    expect(() =>
      assertDistinctLiveFireActors(
        '0x1111111111111111111111111111111111111111',
        '0x2222222222222222222222222222222222222222',
      ),
    ).not.toThrow();
    expect(() =>
      assertDistinctLiveFireActors(
        '0x1111111111111111111111111111111111111111',
        '0X1111111111111111111111111111111111111111',
      ),
    ).toThrow(/distinct LP and trader/);
  });
});