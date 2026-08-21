/**
 * The theme is the one preference that runs before React does, so its gate is
 * the easiest one to lose. These tests drive the real boot path against a real
 * key-value store: a future edit that reads a remembered theme without consent
 * fails here rather than in a privacy audit.
 *
 * Source scanning proves a module mentions the gate. Only this proves it obeys
 * it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_THEME, THEME_STORAGE_KEY, bootTheme } from './theme';
import { PREFERENCE_KEYS } from './privacy/inventory';
import {
  resetPreferenceGateForTests,
  setPreferencesAllowed,
} from './privacy/runtime';

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

let store: MemoryStorage;
const globals = globalThis as { window?: unknown };

beforeEach(() => {
  store = new MemoryStorage();
  // theme.tsx reaches storage through window, as the browser does.
  globals.window = { localStorage: store };
  resetPreferenceGateForTests();
});

afterEach(() => {
  delete globals.window;
  resetPreferenceGateForTests();
});

describe('the theme key is a preference, and behaves like one', () => {
  it('is declared as optional storage', () => {
    expect(PREFERENCE_KEYS).toContain(THEME_STORAGE_KEY);
  });

  it('honours a remembered theme when nothing has been refused', () => {
    store.setItem(THEME_STORAGE_KEY, 'light');
    // Interface memory is on by default, so a visitor who picked the morning
    // desk last time gets it back without ever having answered a prompt.
    expect(bootTheme()).toBe('light');
  });

  it('ignores a remembered theme after optional storage is refused', () => {
    store.setItem(THEME_STORAGE_KEY, 'light');
    setPreferencesAllowed(false);
    expect(bootTheme()).toBe(DEFAULT_THEME);
  });

  it('honours a remembered theme once preferences are allowed', () => {
    store.setItem(THEME_STORAGE_KEY, 'light');
    setPreferencesAllowed(true);
    expect(bootTheme()).toBe('light');
  });

  it('falls back to the night desk when the stored value is nonsense', () => {
    store.setItem(THEME_STORAGE_KEY, 'sepia');
    setPreferencesAllowed(true);
    expect(bootTheme()).toBe(DEFAULT_THEME);
  });
});
