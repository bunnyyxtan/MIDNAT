/**
 * The client half of the freshness law must mirror the server evaluator
 * verbatim (api-server intelligence/freshness.ts): same reason names, same
 * comparison strictness, same emission order. These tests pin that mirror.
 */
import { describe, expect, it } from 'vitest';
import {
  analysisAgeSec,
  sameReasons,
  staleReasonsLabel,
  worldFreshnessReasons,
  type AnalysisSnapshotLike,
  type LiveWorld,
} from './intelligence-freshness';

const T0 = 1_750_000_000; // snapshot birth, unix seconds

const SNAP: AnalysisSnapshotLike = {
  generatedAt: T0,
  markAtAnalysis: 200,
  driftThresholdBps: 25,
  referenceState: 'CURRENT',
  referenceSourceKind: 'TOKENIZED_24_7',
  quality: 'HIGH',
  sentinel: 'NORMAL',
  regime: 'WEEKEND',
  effectiveMaxLeverage: 5,
  canOpen: true,
};

/** A live world identical to the snapshot: nothing is stale. */
const SAME: LiveWorld = {
  markPrice: 200,
  referenceState: 'CURRENT',
  referenceSourceKind: 'TOKENIZED_24_7',
  quality: 'HIGH',
  sentinel: 'NORMAL',
  regime: 'WEEKEND',
  effectiveMaxLeverage: 5,
  canOpen: true,
};

const atSec = (sec: number) => (T0 + sec) * 1000;

describe('worldFreshnessReasons', () => {
  it('reports nothing when the world matches the snapshot', () => {
    expect(worldFreshnessReasons(SNAP, 150, SAME, atSec(30))).toEqual([]);
  });

  it('age wall is strict >: at the wall is CURRENT, past it is not', () => {
    expect(worldFreshnessReasons(SNAP, 150, SAME, atSec(150))).toEqual([]);
    expect(worldFreshnessReasons(SNAP, 150, SAME, atSec(151))).toEqual([
      'AGE_LIMIT',
    ]);
  });

  it('drift is strict > the snapshot threshold', () => {
    // 25 bps of 200 = 0.5; exactly at threshold stays CURRENT.
    const at = { ...SAME, markPrice: 200.5 };
    expect(worldFreshnessReasons(SNAP, 150, at, atSec(10))).toEqual([]);
    const past = { ...SAME, markPrice: 200.51 };
    expect(worldFreshnessReasons(SNAP, 150, past, atSec(10))).toEqual([
      'PRICE_DRIFT',
    ]);
    // Drift is absolute: downside moves count identically.
    const down = { ...SAME, markPrice: 199.49 };
    expect(worldFreshnessReasons(SNAP, 150, down, atSec(10))).toEqual([
      'PRICE_DRIFT',
    ]);
  });

  it('each context flip yields its own named reason', () => {
    const flips: [Partial<LiveWorld>, string][] = [
      [{ quality: 'LOW' }, 'QUALITY_CHANGED'],
      [{ sentinel: 'ALERT' }, 'SENTINEL_CHANGED'],
      [{ regime: 'LIVE' }, 'REGIME_CHANGED'],
      [{ referenceSourceKind: 'EQUITY_SESSION' }, 'SOURCE_CHANGED'],
      [{ referenceState: 'STALE' }, 'REFERENCE_STATE_CHANGED'],
      [{ effectiveMaxLeverage: 3 }, 'CAP_CHANGED'],
      [{ canOpen: false }, 'TRADABILITY_CHANGED'],
    ];
    for (const [patch, reason] of flips) {
      expect(
        worldFreshnessReasons(SNAP, 150, { ...SAME, ...patch }, atSec(10)),
      ).toEqual([reason]);
    }
  });

  it('unknown live fields are skipped, never treated as changed', () => {
    // A poll gap must not fake staleness: an empty world at a young age
    // reads CURRENT even though nothing can be compared.
    expect(worldFreshnessReasons(SNAP, 150, {}, atSec(30))).toEqual([]);
    // ...but the age wall still applies without any live data.
    expect(worldFreshnessReasons(SNAP, 150, {}, atSec(200))).toEqual([
      'AGE_LIMIT',
    ]);
  });

  it('skips drift when the snapshot mark is unusable', () => {
    const noMark = { ...SNAP, markAtAnalysis: 0 };
    expect(
      worldFreshnessReasons(noMark, 150, { ...SAME, markPrice: 500 }, atSec(10)),
    ).toEqual([]);
  });

  it('emits in the server order when everything moved at once', () => {
    const everything: LiveWorld = {
      markPrice: 500,
      referenceState: 'STALE',
      referenceSourceKind: 'EQUITY_SESSION',
      quality: 'LOW',
      sentinel: 'ALERT',
      regime: 'LIVE',
      effectiveMaxLeverage: 2,
      canOpen: false,
    };
    expect(worldFreshnessReasons(SNAP, 150, everything, atSec(500))).toEqual([
      'AGE_LIMIT',
      'PRICE_DRIFT',
      'QUALITY_CHANGED',
      'SENTINEL_CHANGED',
      'REGIME_CHANGED',
      'SOURCE_CHANGED',
      'REFERENCE_STATE_CHANGED',
      'CAP_CHANGED',
      'TRADABILITY_CHANGED',
    ]);
  });
});

describe('analysisAgeSec', () => {
  it('floors and never goes negative', () => {
    expect(analysisAgeSec(T0, atSec(32) + 900)).toBe(32);
    expect(analysisAgeSec(T0, atSec(-5))).toBe(0);
  });
});

describe('labels and equality', () => {
  it('joins reason labels for the OUTDATED badge', () => {
    expect(staleReasonsLabel(['PRICE_DRIFT', 'SENTINEL_CHANGED'])).toBe(
      'price moved \u00b7 sentinel changed',
    );
    expect(staleReasonsLabel([])).toBe('');
  });

  it('sameReasons is order-sensitive (evaluator order is deterministic)', () => {
    expect(sameReasons(['AGE_LIMIT'], ['AGE_LIMIT'])).toBe(true);
    expect(sameReasons(['AGE_LIMIT', 'PRICE_DRIFT'], ['PRICE_DRIFT', 'AGE_LIMIT'])).toBe(
      false,
    );
    expect(sameReasons([], [])).toBe(true);
  });
});
