import { describe, expect, it } from 'vitest';
import { legacyRedirectTarget } from './legacy-path';
import { TERMINAL_SCREENS, TERMINAL_SUBROUTES } from './routes';

/**
 * Every URL handed out while the terminal lived at "/app/" has to keep working.
 * These are the links that are already loose in the world, so a miss here is a
 * broken app for someone who did nothing wrong.
 */
describe('legacy /app/ links', () => {
  it('sends the old mount root to the terminal root', () => {
    expect(legacyRedirectTarget('/app')).toBe('/');
    expect(legacyRedirectTarget('/app/')).toBe('/');
  });

  it('carries every screen across, so no old deep link is dropped', () => {
    for (const screen of TERMINAL_SCREENS) {
      expect(legacyRedirectTarget(`/app${screen}`), `dropped ${screen}`).toBe(screen);
    }
  });

  it('carries a subroute across with its parameter intact', () => {
    for (const pattern of TERMINAL_SUBROUTES) {
      const concrete = pattern.replace(/:\w+/g, 'NVDA');
      expect(legacyRedirectTarget(`/app${concrete}`)).toBe(concrete);
    }
  });

  it('leaves current paths alone, so the rewrite cannot run twice', () => {
    expect(legacyRedirectTarget('/')).toBeNull();
    for (const screen of TERMINAL_SCREENS) {
      expect(legacyRedirectTarget(screen)).toBeNull();
    }
  });

  it('matches the mount as a whole segment, not as a prefix of a word', () => {
    // A future "/apps" or "/application" screen must not be silently rewritten.
    expect(legacyRedirectTarget('/apple')).toBeNull();
    expect(legacyRedirectTarget('/apps')).toBeNull();
    expect(legacyRedirectTarget('/appraise/nvda')).toBeNull();
  });

  it('never returns a path that would be rewritten again', () => {
    const all = ['/app', '/app/', ...TERMINAL_SCREENS.map((s) => `/app${s}`)];
    for (const path of all) {
      const target = legacyRedirectTarget(path);
      expect(target).not.toBeNull();
      expect(legacyRedirectTarget(target!), `${path} rewrites twice`).toBeNull();
    }
  });
});
