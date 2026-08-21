import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Resume reconciliation (DESIGN-MOBILE.md §9). Mobile sessions get
 * backgrounded constantly; when the tab becomes visible again every query
 * is invalidated so prices, positions, and orders snap back to the truth
 * instead of animating from stale values.
 */
export function useResumeRefresh() {
  const qc = useQueryClient();
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void qc.invalidateQueries();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [qc]);
}
