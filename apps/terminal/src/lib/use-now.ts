import { useEffect, useState } from 'react';

/**
 * Re-renders on an interval and returns the current epoch ms.
 * Drives countdowns, oracle ages, and freshness checks.
 */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
