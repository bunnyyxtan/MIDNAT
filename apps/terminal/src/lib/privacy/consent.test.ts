import { describe, expect, it } from 'vitest';
import {
  ALL_OPTIONAL_CONSENT,
  CONSENT_CLOCK_SKEW_MS,
  DEFAULT_OPTIONAL_CONSENT,
  CONSENT_LIFETIME_MS,
  CONSENT_POLICY_VERSION,
  NO_OPTIONAL_CONSENT,
  OPTIONAL_CATEGORIES,
  evaluateConsent,
  newConsentRecord,
  parseConsentRecord,
  serializeConsentRecord,
  stateOf,
  type ConsentRecord,
  type OptionalCategory,
} from './consent';

const NOW = Date.UTC(2026, 7, 19, 12, 0, 0);

function accepted(overrides: Partial<ConsentRecord> = {}): ConsentRecord {
  return {
    policyVersion: CONSENT_POLICY_VERSION,
    choices: ALL_OPTIONAL_CONSENT,
    decidedAt: NOW - 1000,
    source: 'notice',
    ...overrides,
  };
}

describe('consent categories', () => {
  it('declares no category the product cannot honour', () => {
    // Guards the directive's central rule: a toggle that governs nothing is a
    // lie. Analytics and marketing categories may only appear here when the
    // technology does.
    expect(OPTIONAL_CATEGORIES.map((c) => c.id)).toEqual(['preferences']);
  });

  it('never marks a category as covered by a version older than itself', () => {
    for (const category of OPTIONAL_CATEGORIES) {
      expect(category.since <= CONSENT_POLICY_VERSION).toBe(true);
    }
  });
});

describe('a decision dated in the future', () => {
  // Expiry is measured forward from the stored date, so a record from next
  // year would never expire. Without this rule it would be the one decision
  // that outlives every lifetime -- which matters most for a REFUSAL, since
  // that is the answer the machine is required to keep honouring.
  it('stops governing once it is further ahead than clock skew allows', () => {
    const result = evaluateConsent({
      record: accepted({ decidedAt: NOW + CONSENT_CLOCK_SKEW_MS + 1 }),
      now: NOW,
    });
    expect(result.reason).toBe('invalid-record');
    expect(result.choices).toEqual(DEFAULT_OPTIONAL_CONSENT);
  });

  it('stops governing even when it is dated a full year ahead', () => {
    const result = evaluateConsent({
      record: accepted({ decidedAt: NOW + CONSENT_LIFETIME_MS }),
      now: NOW,
    });
    expect(result.reason).toBe('invalid-record');
  });

  it('still stands when the device clock is merely a few hours out', () => {
    const result = evaluateConsent({
      record: accepted({ decidedAt: NOW + 6 * 60 * 60 * 1000 }),
      now: NOW,
    });
    expect(result.choices).toEqual(ALL_OPTIONAL_CONSENT);
    expect(result.reason).toBeNull();
  });
});

describe('parseConsentRecord', () => {
  it('reads back exactly what it wrote', () => {
    const record = newConsentRecord(ALL_OPTIONAL_CONSENT, 'privacy-center', NOW);
    expect(parseConsentRecord(serializeConsentRecord(record))).toEqual(record);
  });

  it.each([
    ['empty', ''],
    ['not json', 'yes please'],
    ['json but not an object', '"yes"'],
    ['null', 'null'],
    ['missing choices', JSON.stringify({ policyVersion: '1', decidedAt: 1, source: 'notice' })],
    [
      'choices not boolean',
      JSON.stringify({
        policyVersion: '1',
        decidedAt: 1,
        source: 'notice',
        choices: { preferences: 'yes' },
      }),
    ],
    [
      'unknown source',
      JSON.stringify({
        policyVersion: '1',
        decidedAt: 1,
        source: 'imported',
        choices: { preferences: true },
      }),
    ],
    [
      'decidedAt not a number',
      JSON.stringify({
        policyVersion: '1',
        decidedAt: '1',
        source: 'notice',
        choices: { preferences: true },
      }),
    ],
  ])('rejects %s', (_label, raw) => {
    expect(parseConsentRecord(raw)).toBeNull();
  });

  it('drops keys this version does not know', () => {
    const raw = JSON.stringify({
      policyVersion: CONSENT_POLICY_VERSION,
      decidedAt: NOW,
      source: 'notice',
      choices: { preferences: true, analytics: true },
    });
    const parsed = parseConsentRecord(raw);
    // An extra key in storage must never become an extra permission in memory.
    expect(parsed?.choices).toEqual({ preferences: true });
  });
});

describe('evaluateConsent', () => {
  it('remembers interface preferences on a first visit, without asking', () => {
    const result = evaluateConsent({ record: null, now: NOW });
    expect(result.state).toBe('ALL_ACCEPTED');
    expect(result.reason).toBe('no-record');
    expect(result.choices).toEqual(DEFAULT_OPTIONAL_CONSENT);
  });

  it('separates unreadable storage from empty storage', () => {
    const result = evaluateConsent({ record: null, now: NOW, unreadable: true });
    expect(result.reason).toBe('unreadable');
    // The permission is the same either way. What differs is whether the
    // choice can be written down, which is not this function's business.
    expect(result.choices).toEqual(DEFAULT_OPTIONAL_CONSENT);
  });

  it('honours a recorded acceptance', () => {
    const result = evaluateConsent({ record: accepted(), now: NOW });
    expect(result.state).toBe('ALL_ACCEPTED');
    expect(result.reason).toBeNull();
    expect(result.choices.preferences).toBe(true);
  });

  it('honours a recorded rejection', () => {
    const result = evaluateConsent({
      record: accepted({ choices: NO_OPTIONAL_CONSENT }),
      now: NOW,
    });
    expect(result.state).toBe('ESSENTIAL_ONLY');
    expect(result.reason).toBeNull();
    expect(result.choices.preferences).toBe(false);
  });

  it('lets an acceptance lapse into the default, which allows the same thing', () => {
    const record = accepted({ decidedAt: NOW - CONSENT_LIFETIME_MS });
    const lapsed = evaluateConsent({ record, now: NOW });
    expect(lapsed.reason).toBe('expired');
    expect(lapsed.choices).toEqual(DEFAULT_OPTIONAL_CONSENT);
    expect(evaluateConsent({ record, now: NOW - 1 }).reason).toBeNull();
  });

  it('never lets a refusal lapse back into storage', () => {
    // The whole reason a refusal is treated differently from an acceptance:
    // expiry must not reinstate keys the visitor deliberately removed.
    const refusal = accepted({
      choices: NO_OPTIONAL_CONSENT,
      decidedAt: NOW - CONSENT_LIFETIME_MS * 4,
    });
    const result = evaluateConsent({ record: refusal, now: NOW });
    expect(result.reason).toBe('expired');
    expect(result.choices).toEqual(NO_OPTIONAL_CONSENT);
    expect(result.state).toBe('ESSENTIAL_ONLY');
  });

  it('distrusts a record from a newer policy version, but still hears its refusal', () => {
    const newerAcceptance = evaluateConsent({
      record: accepted({ policyVersion: '9999-01-01' }),
      now: NOW,
    });
    expect(newerAcceptance.reason).toBe('invalid-record');
    expect(newerAcceptance.choices).toEqual(DEFAULT_OPTIONAL_CONSENT);

    const newerRefusal = evaluateConsent({
      record: accepted({ policyVersion: '9999-01-01', choices: NO_OPTIONAL_CONSENT }),
      now: NOW,
    });
    expect(newerRefusal.choices).toEqual(NO_OPTIONAL_CONSENT);
  });

  it('distrusts a future dated record, but still hears its refusal', () => {
    const future = accepted({
      choices: NO_OPTIONAL_CONSENT,
      decidedAt: NOW + CONSENT_CLOCK_SKEW_MS * 2,
    });
    const result = evaluateConsent({ record: future, now: NOW });
    expect(result.reason).toBe('invalid-record');
    expect(result.choices).toEqual(NO_OPTIONAL_CONSENT);
  });

  it('gives a purpose defined after the choice the default, not the old answer', () => {
    const stale = accepted({ policyVersion: '2020-01-01' });
    const result = evaluateConsent({ record: stale, now: NOW });
    expect(result.reason).toBe('new-purpose');
    expect(result.choices.preferences).toBe(true);
  });

  it('does not switch a new purpose on for a device that refused everything', () => {
    const staleRefusal = accepted({
      policyVersion: '2020-01-01',
      choices: NO_OPTIONAL_CONSENT,
    });
    const result = evaluateConsent({ record: staleRefusal, now: NOW });
    expect(result.reason).toBe('new-purpose');
    expect(result.choices.preferences).toBe(false);
  });

  it('lets a browser signal turn the default off', () => {
    const result = evaluateConsent({
      record: null,
      now: NOW,
      signals: { globalPrivacyControl: true, doNotTrack: false },
    });
    expect(result.signalApplied).toBe(true);
    expect(result.state).toBe('ESSENTIAL_ONLY');
    expect(result.choices).toEqual(NO_OPTIONAL_CONSENT);
  });

  it('treats Do Not Track the same way', () => {
    const result = evaluateConsent({
      record: null,
      now: NOW,
      signals: { globalPrivacyControl: false, doNotTrack: true },
    });
    expect(result.signalApplied).toBe(true);
    expect(result.choices).toEqual(NO_OPTIONAL_CONSENT);
  });

  it('keeps a signal in force over a lapsed record, not just an empty one', () => {
    const result = evaluateConsent({
      record: accepted({ decidedAt: NOW - CONSENT_LIFETIME_MS }),
      now: NOW,
      signals: { globalPrivacyControl: true, doNotTrack: false },
    });
    expect(result.choices).toEqual(NO_OPTIONAL_CONSENT);
    expect(result.signalApplied).toBe(true);
  });

  it('lets a deliberate choice here win, but reports the conflict', () => {
    const result = evaluateConsent({
      record: accepted(),
      now: NOW,
      signals: { globalPrivacyControl: true, doNotTrack: false },
    });
    expect(result.choices.preferences).toBe(true);
    expect(result.signalOverridden).toBe(true);
  });

  it('does not report a conflict when the choice agrees with the signal', () => {
    const result = evaluateConsent({
      record: accepted({ choices: NO_OPTIONAL_CONSENT }),
      now: NOW,
      signals: { globalPrivacyControl: true, doNotTrack: false },
    });
    expect(result.signalOverridden).toBe(false);
  });

  it('never reports a state that invites an interface to ask', () => {
    const cases = [
      evaluateConsent({ record: null, now: NOW }),
      evaluateConsent({ record: null, now: NOW, unreadable: true }),
      evaluateConsent({ record: accepted({ decidedAt: 1 }), now: NOW }),
      evaluateConsent({ record: accepted({ policyVersion: '9999-01-01' }), now: NOW }),
      evaluateConsent({ record: accepted({ policyVersion: '2020-01-01' }), now: NOW }),
    ];
    for (const result of cases) {
      expect(['ESSENTIAL_ONLY', 'CUSTOM', 'ALL_ACCEPTED']).toContain(result.state);
      expect(result).not.toHaveProperty('needsDecision');
    }
  });
});

describe('evaluateConsent with more than one category', () => {
  // The product ships one optional category today. Every rule about carrying a
  // refusal forward is therefore untestable against the real list, and an
  // untested rule is how a second purpose ships switched on for the one
  // visitor who refused the first. These use an explicit category list.
  const PREFS: OptionalCategory = {
    id: 'preferences',
    title: 'Interface preferences',
    summary: 'x',
    since: '2026-08-19',
    defaultAllowed: true,
  };
  const LATER = {
    id: 'later',
    title: 'A purpose added afterwards',
    summary: 'y',
    since: '2027-01-01',
    defaultAllowed: true,
  } as unknown as OptionalCategory;
  const OFF_BY_DEFAULT = {
    id: 'later',
    title: 'A purpose that cannot honestly default on',
    summary: 'z',
    since: '2027-01-01',
    defaultAllowed: false,
  } as unknown as OptionalCategory;
  const both = [PREFS, LATER];

  const mixed = (choices: Record<string, boolean>, over: Partial<ConsentRecord> = {}) =>
    ({
      ...accepted(),
      choices: choices as never,
      ...over,
    }) as ConsentRecord;

  it('carries one refused category forward while the other returns to its default', () => {
    // Expired, so nothing in the record is current -- but the visitor removed
    // 'later' deliberately and must not find it back on.
    const record = mixed(
      { preferences: true, later: false },
      { decidedAt: NOW - CONSENT_LIFETIME_MS },
    );
    const result = evaluateConsent({ record, now: NOW, categories: both });
    expect(result.reason).toBe('expired');
    expect(result.choices).toEqual({ preferences: true, later: false });
    expect(result.state).toBe('CUSTOM');
  });

  it('carries a category level refusal out of a record it does not otherwise trust', () => {
    const record = mixed({ preferences: false, later: true }, { policyVersion: '9999-01-01' });
    const result = evaluateConsent({ record, now: NOW, categories: both });
    expect(result.reason).toBe('invalid-record');
    // The acceptance is discarded with the untrusted record; the refusal is not.
    expect(result.choices).toEqual({ preferences: false, later: true });
  });

  it('gives a new purpose its default beside an existing choice', () => {
    const record = mixed({ preferences: true });
    const result = evaluateConsent({ record, now: NOW, categories: both });
    expect(result.reason).toBe('new-purpose');
    expect(result.choices).toEqual({ preferences: true, later: true });
  });

  it('does not switch a new purpose on for a device that refused what it was offered', () => {
    const record = mixed({ preferences: false });
    const result = evaluateConsent({ record, now: NOW, categories: both });
    expect(result.choices).toEqual({ preferences: false, later: false });
  });

  it('respects a category that declares its own default off', () => {
    const result = evaluateConsent({
      record: null,
      now: NOW,
      categories: [PREFS, OFF_BY_DEFAULT],
    });
    expect(result.choices).toEqual({ preferences: true, later: false });
  });

  it('reports a signal and an override together when both are true at once', () => {
    // The saved choice keeps the old purpose on; the same signal holds the new
    // one off. Reporting only one of those describes a state nobody is in.
    const record = mixed({ preferences: true });
    const result = evaluateConsent({
      record,
      now: NOW,
      categories: both,
      signals: { globalPrivacyControl: true, doNotTrack: false },
    });
    expect(result.choices).toEqual({ preferences: true, later: false });
    expect(result.signalApplied).toBe(true);
    expect(result.signalOverridden).toBe(true);
  });

  it('does not credit a signal for a refusal the visitor had already made', () => {
    const record = mixed(
      { preferences: false, later: false },
      { decidedAt: NOW - CONSENT_LIFETIME_MS },
    );
    const result = evaluateConsent({
      record,
      now: NOW,
      categories: both,
      signals: { globalPrivacyControl: true, doNotTrack: false },
    });
    expect(result.signalApplied).toBe(false);
    expect(result.signalOverridden).toBe(false);
  });
});

describe('stateOf', () => {
  it('names the two states one category can produce', () => {
    expect(stateOf(ALL_OPTIONAL_CONSENT)).toBe('ALL_ACCEPTED');
    expect(stateOf(NO_OPTIONAL_CONSENT)).toBe('ESSENTIAL_ONLY');
  });
});
