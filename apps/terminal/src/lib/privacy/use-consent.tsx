/**
 * The consent provider (directive sections 6-11, 14, 44-48, 53).
 *
 * What this owns: the current permission set, the Privacy Center, and the act
 * of writing a choice down. There is no first-visit notice: interface memory
 * is device-local and on by default, so the product states what it keeps in
 * the Privacy Center and the storage policy instead of interrupting a market
 * screen to ask about a theme. What it deliberately does not own: any
 * knowledge of trading, wallets, or the legal acknowledgement. A privacy
 * choice cannot reach the write path, by construction.
 *
 * Withdrawal is not a state change, it is a deletion. Rejecting or turning a
 * category off removes the keys that category covers, in the same tick, before
 * the interface reports the new state.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { browserLocalStorage } from '@/lib/browser-storage';
import {
  ALL_OPTIONAL_CONSENT,
  evaluateConsent,
  newConsentRecord,
  NO_OPTIONAL_CONSENT,
  OPTIONAL_CATEGORIES,
  type ConsentChoices,
  type ConsentEvaluation,
  type ConsentSource,
  type OptionalCategory,
} from './consent';
import {
  browserPrivacySignals,
  clearPreferenceStorage,
  evaluateFromBrowser,
  purgeRetiredKeys,
  writeConsentRecord,
} from './consent-storage';
import { setPreferencesAllowed } from './runtime';

export interface ConsentContextValue {
  readonly evaluation: ConsentEvaluation;
  readonly categories: readonly OptionalCategory[];
  readonly settingsOpen: boolean;
  readonly openSettings: () => void;
  readonly closeSettings: () => void;
  readonly acceptAll: (source: ConsentSource) => void;
  readonly rejectOptional: (source: ConsentSource) => void;
  readonly save: (choices: ConsentChoices, source: ConsentSource) => void;
  /** False when the choice could not be written, so it holds for this visit only. */
  readonly persisted: boolean;
  /** Keys removed by the most recent withdrawal, for an honest confirmation. */
  readonly lastCleared: readonly string[];
  /** Keys the browser refused to delete during that withdrawal. */
  readonly lastRetained: readonly string[];
}

const ConsentContext = createContext<ConsentContextValue | null>(null);

export function ConsentProvider({ children }: { children: ReactNode }) {
  const [evaluation, setEvaluation] = useState<ConsentEvaluation>(() =>
    evaluateFromBrowser(Date.now()),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [persisted, setPersisted] = useState(true);
  const [lastCleared, setLastCleared] = useState<readonly string[]>([]);
  const [lastRetained, setLastRetained] = useState<readonly string[]>([]);

  useEffect(() => {
    // Keys nothing reads any more go on every boot. Deleting storage never
    // needs permission.
    purgeRetiredKeys(browserLocalStorage());
    // The non-React gate booted itself from the same source; this keeps the
    // two in step if time or storage moved between the two reads.
    setPreferencesAllowed(evaluation.choices.preferences);
    // Boot only: later changes flow through decide().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const decide = useCallback((choices: ConsentChoices, source: ConsentSource) => {
    const now = Date.now();
    const record = newConsentRecord(choices, source, now);
    const storage = browserLocalStorage();

    // Order matters: remove first, then report. A visitor who withdraws must
    // never be told the storage is gone before it is.
    const cleared = choices.preferences
      ? { removed: [], retained: [] }
      : clearPreferenceStorage(storage);

    const written = writeConsentRecord(storage, record);
    setPreferencesAllowed(record.choices.preferences);
    setPersisted(written);
    setLastCleared(cleared.removed);
    setLastRetained(cleared.retained);
    setEvaluation(
      evaluateConsent({
        record,
        now,
        signals: browserPrivacySignals(),
      }),
    );
  }, []);

  const acceptAll = useCallback(
    (source: ConsentSource) => decide(ALL_OPTIONAL_CONSENT, source),
    [decide],
  );

  const rejectOptional = useCallback(
    (source: ConsentSource) => decide(NO_OPTIONAL_CONSENT, source),
    [decide],
  );

  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const value = useMemo<ConsentContextValue>(
    () => ({
      evaluation,
      categories: OPTIONAL_CATEGORIES,
      settingsOpen,
      openSettings,
      closeSettings,
      acceptAll,
      rejectOptional,
      save: decide,
      persisted,
      lastCleared,
      lastRetained,
    }),
    [
      evaluation,
      settingsOpen,
      openSettings,
      closeSettings,
      acceptAll,
      rejectOptional,
      decide,
      persisted,
      lastCleared,
      lastRetained,
    ],
  );

  return (
    <ConsentContext.Provider value={value}>{children}</ConsentContext.Provider>
  );
}

export function useConsent(): ConsentContextValue {
  const context = useContext(ConsentContext);
  if (context === null) {
    throw new Error('useConsent must be used inside <ConsentProvider>');
  }
  return context;
}

/**
 * Opens the Privacy Center from anywhere, including from inside a policy page.
 * Returns null when the provider is absent so a page can hide the control
 * rather than crash.
 */
export function usePrivacySettingsOpener(): (() => void) | null {
  const context = useContext(ConsentContext);
  return context === null ? null : context.openSettings;
}
