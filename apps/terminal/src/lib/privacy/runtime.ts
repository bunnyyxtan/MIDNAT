/**
 * The gate itself (directive sections 10, 45, 47).
 *
 * Storage helpers that are not React ask this module whether they may write.
 * It is a module singleton on purpose: `chart-store.ts` is called from plain
 * functions during render setup, and threading a context through those call
 * sites would have meant four seams to keep honest instead of one.
 *
 * There is no hardcoded default here. The first read boots from stored
 * consent -- which supplies the product default, a recorded choice, or a
 * browser privacy signal -- so the answer is correct before React mounts. If
 * that read throws outright the answer is false: a broken read cannot rule out
 * a refusal, and a device whose storage is throwing cannot keep preferences
 * anyway.
 */
import { evaluateFromBrowser } from './consent-storage';

let allowed: boolean | null = null;
const listeners = new Set<() => void>();

/** May MIDNAT write optional interface preferences right now? */
export function preferencesAllowed(): boolean {
  if (allowed === null) {
    try {
      allowed = evaluateFromBrowser(Date.now()).choices.preferences;
    } catch {
      allowed = false;
    }
  }
  return allowed;
}

/**
 * Called by the consent provider when a choice is made, and by tests. Nothing
 * else may set this: a UI toggle that does not move this value would be a
 * toggle that does not enforce anything.
 */
export function setPreferencesAllowed(next: boolean): void {
  if (allowed === next) return;
  allowed = next;
  for (const listener of listeners) listener();
}

export function subscribePreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test seam: forget the booted value so the next read boots again. */
export function resetPreferenceGateForTests(): void {
  allowed = null;
  listeners.clear();
}
