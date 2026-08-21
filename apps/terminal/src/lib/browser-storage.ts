/**
 * A storage port both the privacy system and the legal system depend on,
 * without depending on each other.
 *
 * Consent and acknowledgement are separate systems by design (directive
 * section 39): a privacy choice must never affect trading eligibility, and an
 * acknowledgement must never be mistaken for a privacy choice. They share this
 * eight-line utility and nothing else.
 *
 * Every function is total. A private window, a blocked origin, a full quota
 * and a browser with storage disabled all return a value instead of throwing.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function browserLocalStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function safeGet(storage: StorageLike | null, key: string): string | null {
  if (storage === null) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSet(
  storage: StorageLike | null,
  key: string,
  value: string,
): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemove(storage: StorageLike | null, key: string): void {
  if (storage === null) return;
  try {
    storage.removeItem(key);
  } catch {
    /* nothing further to do */
  }
}
