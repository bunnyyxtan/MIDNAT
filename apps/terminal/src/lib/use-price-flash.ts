import { useEffect, useRef, useState } from 'react';

/**
 * Brief tick flash (DESIGN.md §7): background pulses long/short for 300ms,
 * then returns to neutral. The key forces the animation to retrigger.
 */
export function usePriceFlash(value: number | null | undefined): {
  key: number;
  cls: string;
} {
  const prev = useRef<number | undefined>(undefined);
  const [state, setState] = useState({ key: 0, cls: '' });

  useEffect(() => {
    if (value === undefined || value === null) return;
    const last = prev.current;
    prev.current = value;
    if (last === undefined || value === last) return;
    setState((s) => ({
      key: s.key + 1,
      cls: value > last ? 'flash-long' : 'flash-short',
    }));
  }, [value]);

  return state;
}
