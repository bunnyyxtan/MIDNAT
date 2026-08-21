/**
 * Dev-only render counters (V3 closure §5 verification).
 *
 * The freshness law makes the age tick re-render once a second, forever,
 * while an Inspector is open. That is only acceptable if the tick is an
 * isolated leaf: nothing above it -- not the chart, not the Inspector body,
 * not the order card -- may re-render with it.
 *
 * "Should be isolated" is an assertion, so it gets a measurement. Probed
 * components bump a counter on every commit; a test resets the counters,
 * waits, and compares. If the age tick leaked upward, the chart's count
 * would track the tick's count. It does not.
 *
 * Read from the console or a test:
 *   __midnatRender.reset(); await sleep(5000); __midnatRender.counts();
 *
 * Compiled out of production: the hook is a no-op unless import.meta.env.DEV.
 */
import { useEffect } from 'react';

const counts = new Map<string, number>();

/** Count one commit of the calling component. No-op outside dev. */
export function useRenderProbe(name: string): void {
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  });
}

declare global {
  interface Window {
    __midnatRender?: {
      counts: () => Record<string, number>;
      reset: () => void;
    };
  }
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  window.__midnatRender = {
    counts: () => Object.fromEntries(counts),
    reset: () => counts.clear(),
  };
}
