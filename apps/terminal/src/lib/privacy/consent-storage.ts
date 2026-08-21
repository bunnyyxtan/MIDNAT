/**
 * The only place consent touches a browser (directive sections 10, 46, 53, 69).
 *
 * Storage is passed in as a port rather than reached for, so the gating tests
 * exercise the real functions instead of a mock of them. Every entry point is
 * total: a private window, a blocked origin or a quota error returns a value,
 * never a throw, and the value it returns is always the safe one.
 */
import { browserLocalStorage, type StorageLike } from '@/lib/browser-storage';
import {
  evaluateConsent,
  parseConsentRecord,
  serializeConsentRecord,
  type ConsentEvaluation,
  type ConsentRecord,
  type PrivacySignals,
} from './consent';
import { PREFERENCE_KEYS, RETIRED_KEYS } from './inventory';

export const CONSENT_STORAGE_KEY = 'midnat.consent.v1';

export { browserLocalStorage };
export type { StorageLike };

export interface ConsentReadResult {
  readonly record: ConsentRecord | null;
  /** True when storage could not be read at all, as opposed to being empty. */
  readonly unreadable: boolean;
}

export function readConsentRecord(
  storage: StorageLike | null,
): ConsentReadResult {
  if (storage === null) return { record: null, unreadable: true };
  let raw: string | null;
  try {
    raw = storage.getItem(CONSENT_STORAGE_KEY);
  } catch {
    return { record: null, unreadable: true };
  }
  if (raw === null) return { record: null, unreadable: false };
  const record = parseConsentRecord(raw);
  if (record === null) {
    // A payload we cannot read is not a permission. Remove it so the visitor
    // is asked once rather than on every load.
    try {
      storage.removeItem(CONSENT_STORAGE_KEY);
    } catch {
      /* nothing further to do */
    }
    return { record: null, unreadable: false };
  }
  return { record, unreadable: false };
}

/** Returns false when the choice could not be persisted. */
export function writeConsentRecord(
  storage: StorageLike | null,
  record: ConsentRecord,
): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(CONSENT_STORAGE_KEY, serializeConsentRecord(record));
    return true;
  } catch {
    return false;
  }
}

export interface PreferenceClearResult {
  /** Keys that were present and are now provably gone. */
  readonly removed: readonly string[];
  /** Keys the browser refused to delete, which are therefore still there. */
  readonly retained: readonly string[];
}

/**
 * Withdrawal has to take effect, not just look withdrawn: every optional key
 * named in the inventory is removed, along with keys retired by earlier
 * versions of the app. Both halves of the outcome are reported, because a
 * panel that says "off" over storage it could not delete is telling the reader
 * something false about their own device.
 */
export function clearPreferenceStorage(
  storage: StorageLike | null,
): PreferenceClearResult {
  if (storage === null) return { removed: [], retained: [] };
  const removed: string[] = [];
  const retained: string[] = [];
  for (const key of [...PREFERENCE_KEYS, ...RETIRED_KEYS]) {
    try {
      if (storage.getItem(key) === null) continue;
      storage.removeItem(key);
      // Reported only once the key is provably gone. A withdrawal that says
      // "removed" over storage that refused the delete would be the one lie
      // this panel cannot afford, so a failed removal is named as a failure
      // instead: silence would let the panel imply the device is clean.
      if (storage.getItem(key) === null) removed.push(key);
      else retained.push(key);
    } catch {
      // A key we cannot remove must not stop the ones we can, and it is still
      // a key that is still there.
      retained.push(key);
    }
  }
  return { removed, retained };
}

/**
 * Deleting storage never needs permission, so keys nothing reads any more go
 * on every boot regardless of the consent state.
 */
export function purgeRetiredKeys(storage: StorageLike | null): void {
  if (storage === null) return;
  for (const key of RETIRED_KEYS) {
    try {
      storage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
}

interface SignalCarrier {
  readonly globalPrivacyControl?: unknown;
  readonly doNotTrack?: unknown;
}

/**
 * Recognised browser privacy preferences. MIDNAT treats either signal as a
 * request to keep optional storage off. That is a product choice, disclosed as
 * one: it is not a claim of compliance with any particular framework.
 */
export function readPrivacySignals(
  navigatorLike: SignalCarrier | null | undefined,
): PrivacySignals {
  if (!navigatorLike) {
    return { globalPrivacyControl: false, doNotTrack: false };
  }
  return {
    globalPrivacyControl: navigatorLike.globalPrivacyControl === true,
    doNotTrack: navigatorLike.doNotTrack === '1',
  };
}

export function browserPrivacySignals(): PrivacySignals {
  try {
    if (typeof navigator === 'undefined') {
      return { globalPrivacyControl: false, doNotTrack: false };
    }
    return readPrivacySignals(navigator as unknown as SignalCarrier);
  } catch {
    return { globalPrivacyControl: false, doNotTrack: false };
  }
}

/** Reads storage and signals together and returns the current permission set. */
export function evaluateFromBrowser(now: number): ConsentEvaluation {
  const storage = browserLocalStorage();
  const { record, unreadable } = readConsentRecord(storage);
  return evaluateConsent({
    record,
    now,
    signals: browserPrivacySignals(),
    unreadable,
  });
}
