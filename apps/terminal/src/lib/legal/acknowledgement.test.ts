import { describe, expect, it } from 'vitest';
import {
  ACKNOWLEDGEMENT_POINTS,
  evaluateAcknowledgement,
  newAcknowledgement,
  parseAcknowledgement,
  serializeAcknowledgement,
  writeGate,
  type AcknowledgementTarget,
} from './acknowledgement';
import { ACKNOWLEDGEMENT_TARGET } from './documents';

const TARGET: AcknowledgementTarget = {
  termsVersion: '2026-08-19',
  riskVersion: '2026-08-19',
  testnetVersion: '2026-08-19',
  network: '0xc3',
};

const NOW = Date.UTC(2026, 7, 19, 12, 0, 0);

describe('parseAcknowledgement', () => {
  it('round-trips a record', () => {
    const record = newAcknowledgement(TARGET, NOW);
    expect(parseAcknowledgement(serializeAcknowledgement(record))).toEqual(record);
  });

  it('records the browser scope and no wallet address', () => {
    const record = newAcknowledgement(TARGET, NOW);
    expect(record.scope).toBe('browser');
    expect(JSON.stringify(record)).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });

  it.each([
    ['empty', ''],
    ['not json', 'accepted'],
    ['missing versions', JSON.stringify({ acceptedAt: NOW, scope: 'browser' })],
    [
      'wallet scope',
      JSON.stringify({ ...newAcknowledgement(TARGET, NOW), scope: 'wallet' }),
    ],
    [
      'no timestamp',
      JSON.stringify({ ...newAcknowledgement(TARGET, NOW), acceptedAt: 0 }),
    ],
  ])('rejects %s', (_label, raw) => {
    expect(parseAcknowledgement(raw)).toBeNull();
  });
});

describe('evaluateAcknowledgement', () => {
  it('requires an acknowledgement when none was ever made', () => {
    const result = evaluateAcknowledgement({ record: null, target: TARGET });
    expect(result.status).toBe('REQUIRED');
    expect(result.reason).toBe('never-accepted');
  });

  it('distinguishes unreadable storage from a first visit', () => {
    const result = evaluateAcknowledgement({
      record: null,
      target: TARGET,
      unreadable: true,
    });
    expect(result.reason).toBe('unreadable');
    expect(result.status).toBe('REQUIRED');
  });

  it('accepts a matching record', () => {
    const record = newAcknowledgement(TARGET, NOW);
    const result = evaluateAcknowledgement({ record, target: TARGET });
    expect(result.status).toBe('ACCEPTED');
    expect(result.reason).toBeNull();
  });

  it.each([
    ['terms-updated', { termsVersion: '2026-09-01' }],
    ['risk-updated', { riskVersion: '2026-09-01' }],
    ['testnet-updated', { testnetVersion: '2026-09-01' }],
    ['network-changed', { network: '0x1' }],
  ])('asks again on %s', (reason, change) => {
    const record = newAcknowledgement(TARGET, NOW);
    const result = evaluateAcknowledgement({
      record,
      target: { ...TARGET, ...change },
    });
    expect(result.status).toBe('REQUIRED');
    expect(result.reason).toBe(reason);
  });

  it('does not expire an acknowledgement with time alone', () => {
    // Nothing changed but the clock: a person who accepted the same documents
    // on the same network is not asked again a year later.
    const record = newAcknowledgement(TARGET, NOW - 10 * 365 * 24 * 3600 * 1000);
    expect(evaluateAcknowledgement({ record, target: TARGET }).status).toBe('ACCEPTED');
  });
});

describe('writeGate', () => {
  it('opens only for an accepted acknowledgement', () => {
    expect(writeGate('ACCEPTED')).toBe('ALLOW');
    expect(writeGate('REQUIRED')).toBe('REQUIRE_ACKNOWLEDGEMENT');
  });

  it('takes nothing but the acknowledgement status', () => {
    // The gate's signature is the guarantee: no consent value, no theme, no
    // analytics flag can be plumbed into a trading decision without changing
    // this line and the test that pins it.
    expect(writeGate.length).toBe(1);
  });
});

describe('acknowledgement points', () => {
  it('asks for each risk separately, so one tick cannot cover all of them', () => {
    expect(ACKNOWLEDGEMENT_POINTS.length).toBeGreaterThanOrEqual(4);
    const ids = ACKNOWLEDGEMENT_POINTS.map((point) => point.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('states each point in the first person, as a statement the person makes', () => {
    for (const point of ACKNOWLEDGEMENT_POINTS) {
      expect(point.text.startsWith('I ')).toBe(true);
    }
  });

  it('never uses an em dash, per the interface copy contract', () => {
    for (const point of ACKNOWLEDGEMENT_POINTS) {
      expect(point.text).not.toMatch(/\u2014/);
    }
  });
});

describe('acknowledgement target', () => {
  it('carries a chain id, so an acknowledgement cannot silently follow a network move', () => {
    expect(ACKNOWLEDGEMENT_TARGET.network).toMatch(/^0x[0-9a-f]+$/i);
  });
});
