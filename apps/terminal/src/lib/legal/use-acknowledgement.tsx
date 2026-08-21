/**
 * The acknowledgement gate (directive sections 22-24, 28, 36-38, 58).
 *
 * One provider owns the question "has this browser acknowledged the current
 * documents", and one function answers it for the write path. The dialog is
 * mounted once at the application root, so every economic surface gets the
 * same screen without knowing it exists.
 *
 * Two rules the implementation makes structural rather than hoped for:
 *
 *  - ACCEPTANCE NEVER EXECUTES ANYTHING. Accepting closes the dialog and
 *    records the acknowledgement. It does not resume the action that was
 *    blocked. The reader presses the action again, deliberately, and then
 *    signs. Auto-resuming would turn a reading screen into a trade trigger.
 *
 *  - READING IS NEVER GATED. Nothing here blocks browsing markets, connecting
 *    a wallet, or watching a position. Only the write path asks.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { browserLocalStorage } from '@/lib/browser-storage';
import {
  evaluateAcknowledgement,
  newAcknowledgement,
  type AcknowledgementEvaluation,
  type AcknowledgementReason,
  type AcknowledgementStatus,
} from './acknowledgement';
import {
  evaluateAcknowledgementFromBrowser,
  writeAcknowledgement,
} from './ack-storage';
import { ACKNOWLEDGEMENT_TARGET } from './documents';

export interface AcknowledgementContextValue {
  readonly status: AcknowledgementStatus;
  readonly reason: AcknowledgementReason | null;
  readonly acceptedAt: number | null;
  readonly open: boolean;
  /** Label of the action that was blocked, for the dialog's closing line. */
  readonly actionLabel: string | null;
  /** False when the record could not be written, so it applies to this visit only. */
  readonly persisted: boolean;
  /**
   * The gate. Returns true when the action may proceed. Returns false and
   * opens the acknowledgement screen when it may not.
   */
  readonly require: (actionLabel?: string) => boolean;
  readonly accept: () => void;
  readonly dismiss: () => void;
  /** Opens the same screen for reading, from a settings row. */
  readonly review: () => void;
}

const AcknowledgementContext = createContext<AcknowledgementContextValue | null>(
  null,
);

export function AcknowledgementProvider({ children }: { children: ReactNode }) {
  const [evaluation, setEvaluation] = useState<AcknowledgementEvaluation>(() =>
    evaluateAcknowledgementFromBrowser(ACKNOWLEDGEMENT_TARGET),
  );
  const [open, setOpen] = useState(false);
  const [actionLabel, setActionLabel] = useState<string | null>(null);
  const [persisted, setPersisted] = useState(true);

  // The write path calls require() from inside an async callback. A ref keeps
  // that read on the current status instead of the one captured at render.
  const statusRef = useRef(evaluation.status);
  statusRef.current = evaluation.status;

  const require = useCallback((label?: string) => {
    if (statusRef.current === 'ACCEPTED') return true;
    setActionLabel(label ?? null);
    setOpen(true);
    return false;
  }, []);

  const accept = useCallback(() => {
    const now = Date.now();
    const record = newAcknowledgement(ACKNOWLEDGEMENT_TARGET, now);
    const ok = writeAcknowledgement(browserLocalStorage(), record);
    setPersisted(ok);
    setEvaluation(
      evaluateAcknowledgement({ record, target: ACKNOWLEDGEMENT_TARGET }),
    );
    setOpen(false);
    // Deliberately does not run the blocked action.
  }, []);

  const dismiss = useCallback(() => {
    setOpen(false);
    setActionLabel(null);
  }, []);

  const review = useCallback(() => {
    setActionLabel(null);
    setOpen(true);
  }, []);

  const value = useMemo<AcknowledgementContextValue>(
    () => ({
      status: evaluation.status,
      reason: evaluation.reason,
      acceptedAt: evaluation.record?.acceptedAt ?? null,
      open,
      actionLabel,
      persisted,
      require,
      accept,
      dismiss,
      review,
    }),
    [evaluation, open, actionLabel, persisted, require, accept, dismiss, review],
  );

  return (
    <AcknowledgementContext.Provider value={value}>
      {children}
    </AcknowledgementContext.Provider>
  );
}

export function useAcknowledgement(): AcknowledgementContextValue {
  const context = useContext(AcknowledgementContext);
  if (context === null) {
    throw new Error(
      'useAcknowledgement must be used inside <AcknowledgementProvider>',
    );
  }
  return context;
}

/**
 * Optional form for the write path, which is also rendered in isolation by
 * tests and stories. A missing provider must not crash a trading screen, but
 * it must also never silently allow an unacknowledged action, so the fallback
 * blocks and says why in the console.
 */
export function useAcknowledgementGate(): (actionLabel?: string) => boolean {
  const context = useContext(AcknowledgementContext);
  return useCallback(
    (actionLabel?: string) => {
      if (context === null) {
        console.error(
          'Economic action blocked: <AcknowledgementProvider> is not mounted.',
          actionLabel ?? '',
        );
        return false;
      }
      return context.require(actionLabel);
    },
    [context],
  );
}
