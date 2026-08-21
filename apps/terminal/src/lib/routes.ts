/**
 * Every screen the terminal serves. This list is the authority, not a copy of
 * one: App.tsx builds its <Switch> from it.
 *
 * The terminal owns the deployment root, so these paths are served directly and
 * no other site has to forward them. Adding a screen to this list without
 * adding a component is a type error; adding a <Route> to App.tsx without
 * coming through this list is a test failure.
 */
export const TERMINAL_SCREENS = [
  '/trade',
  '/markets',
  '/positions',
  '/vault',
  '/portfolio',
  '/more',
  '/legal',
] as const;

export type TerminalScreen = (typeof TERMINAL_SCREENS)[number];

/**
 * Patterns that hang off a screen. Each must begin with one of
 * TERMINAL_SCREENS, so the prefix rule in the landing's host redirect already
 * covers it and no separate entry is needed there.
 */
export const TERMINAL_SUBROUTES = ['/trade/:symbol', '/legal/:doc'] as const;

export type TerminalSubroute = (typeof TERMINAL_SUBROUTES)[number];

/** Where the terminal root sends a visitor. */
export const TERMINAL_HOME: TerminalScreen = '/trade';
