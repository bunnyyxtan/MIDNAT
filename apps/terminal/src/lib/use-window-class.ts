import { useSyncExternalStore } from 'react';

/**
 * Window classes (DESIGN-MOBILE.md §2):
 *   compact  < 768px   phone, task oriented screens
 *   medium   768-1023  stacked hybrid, current tablet behavior
 *   expanded >= 1024   desktop terminal, untouched
 * Boundaries match Tailwind md/lg so CSS and JS never disagree.
 */
export type WindowClass = 'compact' | 'medium' | 'expanded';

const MD = '(min-width: 768px)';
const LG = '(min-width: 1024px)';

function subscribe(onChange: () => void) {
  const md = window.matchMedia(MD);
  const lg = window.matchMedia(LG);
  md.addEventListener('change', onChange);
  lg.addEventListener('change', onChange);
  return () => {
    md.removeEventListener('change', onChange);
    lg.removeEventListener('change', onChange);
  };
}

function getSnapshot(): WindowClass {
  if (window.matchMedia(LG).matches) return 'expanded';
  if (window.matchMedia(MD).matches) return 'medium';
  return 'compact';
}

export function useWindowClass(): WindowClass {
  return useSyncExternalStore(subscribe, getSnapshot);
}
