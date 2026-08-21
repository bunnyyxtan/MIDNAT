import { beforeEach, describe, expect, it } from 'vitest';
import type { StorageLike } from '@/lib/browser-storage';
import {
  ALL_OPTIONAL_CONSENT,
  CONSENT_POLICY_VERSION,
  newConsentRecord,
} from './consent';
import {
  CONSENT_STORAGE_KEY,
  clearPreferenceStorage,
  purgeRetiredKeys,
  readConsentRecord,
  readPrivacySignals,
  writeConsentRecord,
} from './consent-storage';
import { NECESSARY_KEYS, PREFERENCE_KEYS, RETIRED_KEYS } from './inventory';

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

/** A browser that refuses storage entirely, as a locked-down private window does. */
const HOSTILE: StorageLike = {
  getItem() {
    throw new Error('denied');
  },
  setItem() {
    throw new Error('denied');
  },
  removeItem() {
    throw new Error('denied');
  },
};

/** A browser that hands a key back after being told to delete it. */
class UndeletableStorage extends MemoryStorage {
  constructor(readonly stuck: string) {
    super();
  }
  override removeItem(key: string): void {
    if (key === this.stuck) return;
    super.removeItem(key);
  }
}

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
});

describe('readConsentRecord', () => {
  it('reports empty storage as empty, not unreadable', () => {
    expect(readConsentRecord(storage)).toEqual({ record: null, unreadable: false });
  });

  it('reports a hostile browser as unreadable', () => {
    expect(readConsentRecord(HOSTILE).unreadable).toBe(true);
    expect(readConsentRecord(null).unreadable).toBe(true);
  });

  it('removes a corrupt record so the visitor is asked once, not forever', () => {
    storage.setItem(CONSENT_STORAGE_KEY, '{oops');
    expect(readConsentRecord(storage).record).toBeNull();
    expect(storage.getItem(CONSENT_STORAGE_KEY)).toBeNull();
  });

  it('round-trips a written choice', () => {
    const record = newConsentRecord(ALL_OPTIONAL_CONSENT, 'notice', 1_700_000_000_000);
    expect(writeConsentRecord(storage, record)).toBe(true);
    expect(readConsentRecord(storage).record).toEqual(record);
  });

  it('says so when a choice could not be persisted', () => {
    const record = newConsentRecord(ALL_OPTIONAL_CONSENT, 'notice', 1_700_000_000_000);
    expect(writeConsentRecord(HOSTILE, record)).toBe(false);
    expect(writeConsentRecord(null, record)).toBe(false);
  });
});

describe('clearPreferenceStorage', () => {
  beforeEach(() => {
    for (const key of [...PREFERENCE_KEYS, ...NECESSARY_KEYS, ...RETIRED_KEYS]) {
      storage.setItem(key, 'value');
    }
  });

  it('never reports a key it failed to delete', () => {
    // The Privacy Center prints this list as evidence. Claiming a deletion
    // that did not happen would be worse than admitting the browser refused.
    const stuck = PREFERENCE_KEYS[0]!;
    const hostile = new UndeletableStorage(stuck);
    for (const key of [...PREFERENCE_KEYS, ...RETIRED_KEYS]) {
      hostile.setItem(key, 'value');
    }

    const cleared = clearPreferenceStorage(hostile);

    expect(cleared.removed).not.toContain(stuck);
    // Not merely unclaimed: named, so the panel can tell the reader their
    // device is not clean and how to finish the job by hand.
    expect(cleared.retained).toContain(stuck);
    expect(hostile.getItem(stuck)).toBe('value');
    for (const key of PREFERENCE_KEYS.slice(1)) {
      expect(cleared.removed).toContain(key);
      expect(cleared.retained).not.toContain(key);
      expect(hostile.getItem(key)).toBeNull();
    }
  });

  it('removes every optional key named in the inventory', () => {
    clearPreferenceStorage(storage);
    for (const key of PREFERENCE_KEYS) {
      expect(storage.getItem(key)).toBeNull();
    }
  });

  it('removes retired keys too', () => {
    clearPreferenceStorage(storage);
    for (const key of RETIRED_KEYS) {
      expect(storage.getItem(key)).toBeNull();
    }
  });

  it('leaves necessary storage alone, including the consent record itself', () => {
    clearPreferenceStorage(storage);
    for (const key of NECESSARY_KEYS) {
      expect(storage.getItem(key)).toBe('value');
    }
    expect(NECESSARY_KEYS).toContain(CONSENT_STORAGE_KEY);
  });

  it('reports which keys were actually present', () => {
    const cleared = clearPreferenceStorage(storage);
    expect([...cleared.removed].sort()).toEqual(
      [...PREFERENCE_KEYS, ...RETIRED_KEYS].sort(),
    );
    expect(cleared.retained).toEqual([]);
    // A second pass finds nothing left: the evidence is not a fixed list.
    expect(clearPreferenceStorage(storage)).toEqual({ removed: [], retained: [] });
  });

  it('survives a browser that throws on every call', () => {
    expect(() => clearPreferenceStorage(HOSTILE)).not.toThrow();
    expect(clearPreferenceStorage(null)).toEqual({ removed: [], retained: [] });
  });
});

describe('purgeRetiredKeys', () => {
  it('deletes keys nothing reads any more, with or without consent', () => {
    for (const key of RETIRED_KEYS) storage.setItem(key, 'stale');
    storage.setItem(CONSENT_STORAGE_KEY, 'keep me');
    purgeRetiredKeys(storage);
    for (const key of RETIRED_KEYS) expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem(CONSENT_STORAGE_KEY)).toBe('keep me');
  });

  it('never throws', () => {
    expect(() => purgeRetiredKeys(HOSTILE)).not.toThrow();
    expect(() => purgeRetiredKeys(null)).not.toThrow();
  });
});

describe('readPrivacySignals', () => {
  it('reads Global Privacy Control only when it is exactly true', () => {
    expect(readPrivacySignals({ globalPrivacyControl: true }).globalPrivacyControl).toBe(true);
    expect(readPrivacySignals({ globalPrivacyControl: 'true' }).globalPrivacyControl).toBe(false);
    expect(readPrivacySignals({}).globalPrivacyControl).toBe(false);
  });

  it('reads Do Not Track only at its enabled value', () => {
    expect(readPrivacySignals({ doNotTrack: '1' }).doNotTrack).toBe(true);
    expect(readPrivacySignals({ doNotTrack: '0' }).doNotTrack).toBe(false);
    expect(readPrivacySignals({ doNotTrack: 'unspecified' }).doNotTrack).toBe(false);
  });

  it('treats a missing navigator as no signal rather than as consent', () => {
    expect(readPrivacySignals(null)).toEqual({
      globalPrivacyControl: false,
      doNotTrack: false,
    });
  });
});

describe('inventory integrity', () => {
  it('keeps the consent record itself out of the optional set', () => {
    // Withdrawal must never delete the record of the withdrawal.
    expect(PREFERENCE_KEYS).not.toContain(CONSENT_STORAGE_KEY);
  });

  it('names a policy version for the categories it stores', () => {
    expect(CONSENT_POLICY_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
