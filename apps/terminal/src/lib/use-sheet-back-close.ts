import { useEffect, useRef } from 'react';

let sheetSerial = 0;

interface SheetHistoryState {
  __sheet?: string;
}

/**
 * Hardware/browser back closes an open sheet instead of leaving the page
 * (DESIGN-MOBILE.md V2: back is a dismiss gesture first, navigation second).
 *
 * Mechanics: opening pushes one history entry tagged with this sheet's id.
 * Back pops it -> we close. A manual close (X, scrim, Done) consumes the
 * entry via history.back() so the stack never grows.
 *
 * Two laws keep the stack honest under stress:
 *
 * 1. OWNERSHIP -- a sheet only ever pops the entry it owns. Every consume
 *    path first checks that history.state carries OUR tag. If another
 *    sheet's entry (or any later state) sits on top, we orphan our entry
 *    instead of popping someone else's: the next hardware back swallows the
 *    orphan as a visual no-op, which beats corrupting a neighbour's close
 *    or eating a route.
 *
 * 2. SINGLE-FLIGHT -- at most one history.back() may be in flight per
 *    sheet. Rapid double-taps on X, or a scrim close racing a closeThen,
 *    must not stack two pops (the second would navigate the page away).
 *
 * Returns closeThen(after?): close the sheet through the history path and
 * run `after` once the entry is consumed. Use it when a selection inside
 * the sheet must NAVIGATE next -- calling navigate() while the sheet entry
 * is still on the stack would make the deferred back() eat the new route.
 */
export function useSheetBackClose(open: boolean, onClose: () => void) {
  const idRef = useRef(
    `sheet-${++sheetSerial}-${Math.random().toString(36).slice(2, 7)}`,
  );
  /** Our tagged entry exists on the stack and has not been consumed. */
  const armedRef = useRef(false);
  /** A history.back() we issued has not produced its popstate yet. */
  const consumingRef = useRef(false);
  const afterRef = useRef<(() => void) | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const ownsTop = () =>
    (window.history.state as SheetHistoryState | null)?.__sheet === idRef.current;

  useEffect(() => {
    if (open) {
      if (!armedRef.current) {
        armedRef.current = true;
        consumingRef.current = false;
        window.history.pushState({ __sheet: idRef.current } as SheetHistoryState, '');
      }
      const onPop = () => {
        if (!armedRef.current) return;
        // Our tag still on top after a pop => an entry stacked ABOVE ours
        // was consumed (a nested sheet closed). Not our event.
        if (ownsTop()) return;
        armedRef.current = false;
        consumingRef.current = false;
        const after = afterRef.current;
        afterRef.current = null;
        onCloseRef.current();
        after?.();
      };
      window.addEventListener('popstate', onPop);
      return () => window.removeEventListener('popstate', onPop);
    }
    // open -> closed without a popstate (X, scrim, Done): consume our entry,
    // respecting ownership and single-flight.
    if (armedRef.current && !consumingRef.current) {
      armedRef.current = false;
      if (ownsTop()) {
        consumingRef.current = true;
        window.history.back();
      }
      // else: orphaned entry (see OWNERSHIP above) -- deliberately no pop.
    }
    return undefined;
  }, [open]);

  // Unmounting with the sheet still open (route change under it): the
  // pushed entry must not leak into the next page's back stack.
  useEffect(
    () => () => {
      if (armedRef.current && !consumingRef.current && ownsTop()) {
        armedRef.current = false;
        window.history.back();
      } else {
        armedRef.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return (after?: () => void) => {
    if (armedRef.current) {
      if (consumingRef.current) {
        // A consume is already in flight (double-tap): keep the newest
        // after-callback; the pending popstate completes the close.
        if (after) afterRef.current = after;
        return;
      }
      if (ownsTop()) {
        afterRef.current = after ?? null;
        consumingRef.current = true;
        window.history.back();
        return;
      }
      // Not the top owner: close directly and orphan our entry rather
      // than popping someone else's.
      armedRef.current = false;
    }
    onCloseRef.current();
    afterRef.current = null;
    after?.();
  };
}
