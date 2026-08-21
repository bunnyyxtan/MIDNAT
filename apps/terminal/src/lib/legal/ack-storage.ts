/**
 * Reading and writing the acknowledgement record.
 *
 * Kept apart from the consent storage module on purpose: these two systems
 * must never share state, a key, or a decision (directive section 39). They
 * share only the neutral browser-storage port.
 */
import {
  browserLocalStorage,
  safeGet,
  safeRemove,
  safeSet,
  type StorageLike,
} from '@/lib/browser-storage';
import {
  ACK_STORAGE_KEY,
  evaluateAcknowledgement,
  parseAcknowledgement,
  serializeAcknowledgement,
  type AcknowledgementEvaluation,
  type AcknowledgementRecord,
  type AcknowledgementTarget,
} from './acknowledgement';

export interface AckReadResult {
  readonly record: AcknowledgementRecord | null;
  readonly unreadable: boolean;
}

export function readAcknowledgement(storage: StorageLike | null): AckReadResult {
  if (storage === null) return { record: null, unreadable: true };
  let raw: string | null;
  try {
    raw = storage.getItem(ACK_STORAGE_KEY);
  } catch {
    return { record: null, unreadable: true };
  }
  if (raw === null) return { record: null, unreadable: false };
  const record = parseAcknowledgement(raw);
  if (record === null) {
    safeRemove(storage, ACK_STORAGE_KEY);
    return { record: null, unreadable: false };
  }
  return { record, unreadable: false };
}

export function writeAcknowledgement(
  storage: StorageLike | null,
  record: AcknowledgementRecord,
): boolean {
  return safeSet(storage, ACK_STORAGE_KEY, serializeAcknowledgement(record));
}

export function clearAcknowledgement(storage: StorageLike | null): void {
  safeRemove(storage, ACK_STORAGE_KEY);
}

export function hasStoredAcknowledgement(storage: StorageLike | null): boolean {
  return safeGet(storage, ACK_STORAGE_KEY) !== null;
}

export function evaluateAcknowledgementFromBrowser(
  target: AcknowledgementTarget,
): AcknowledgementEvaluation {
  const { record, unreadable } = readAcknowledgement(browserLocalStorage());
  return evaluateAcknowledgement({ record, target, unreadable });
}
