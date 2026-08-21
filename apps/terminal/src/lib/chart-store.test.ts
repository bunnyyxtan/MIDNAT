import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_PREFS,
  EMPTY_DRAWINGS,
  loadChartPrefs,
  loadDrawings,
  loadTerminalTab,
  saveChartPrefs,
  saveDrawings,
  saveTerminalTab,
} from './chart-store';
import {
  resetPreferenceGateForTests,
  setPreferencesAllowed,
} from './privacy/runtime';
import { PREFERENCE_KEYS } from './privacy/inventory';

/**
 * The gate is only real if the storage functions obey it. These tests drive
 * the actual chart-store functions against a real key-value store, so a future
 * edit that writes a preference behind the gate's back fails here.
 */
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
  get keys(): string[] {
    return [...this.map.keys()];
  }
}

let store: MemoryStorage;

beforeEach(() => {
  store = new MemoryStorage();
  (globalThis as { localStorage?: unknown }).localStorage = store;
  resetPreferenceGateForTests();
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
  resetPreferenceGateForTests();
});

describe('before a privacy choice', () => {
  it('keeps the workspace, because nothing has been refused on this device', () => {
    saveChartPrefs({ ...DEFAULT_CHART_PREFS, autoScale: false });
    expect(store.keys).not.toEqual([]);
  });

  it('stops writing the moment optional storage is refused', () => {
    // The default is permission, not indifference: one refusal has to reach
    // every preference key, including the ones written by plain functions.
    setPreferencesAllowed(false);
    saveChartPrefs({ ...DEFAULT_CHART_PREFS, drawingsHidden: true });
    saveDrawings('AAPL', { levels: [{ id: 'a', price: 1 }], fibs: [], rr: null });
    saveTerminalTab('history');
    for (const key of PREFERENCE_KEYS) {
      expect(store.getItem(key)).toBeNull();
    }
  });

  it('ignores a workspace left behind by an earlier allowed session', () => {
    setPreferencesAllowed(true);
    saveChartPrefs({ ...DEFAULT_CHART_PREFS, autoScale: false });
    saveDrawings('AAPL', { levels: [{ id: 'a', price: 1 }], fibs: [], rr: null });
    saveTerminalTab('history');

    setPreferencesAllowed(false);
    // Not read, not merely not written: a remembered workspace must not steer
    // the terminal of someone who said no.
    expect(loadChartPrefs()).toEqual(DEFAULT_CHART_PREFS);
    expect(loadDrawings('AAPL')).toEqual(EMPTY_DRAWINGS);
    expect(loadTerminalTab()).toBe('positions');
  });
});

describe('after preferences are allowed', () => {
  beforeEach(() => {
    setPreferencesAllowed(true);
  });

  it('remembers the chart workspace', () => {
    const prefs = { ...DEFAULT_CHART_PREFS, autoScale: false, interval: '1h' };
    saveChartPrefs(prefs);
    expect(loadChartPrefs()).toMatchObject({ autoScale: false, interval: '1h' });
  });

  it('remembers drawings per symbol', () => {
    saveDrawings('AAPL', { levels: [{ id: 'a', price: 12 }], fibs: [], rr: null });
    expect(loadDrawings('AAPL').levels).toHaveLength(1);
    expect(loadDrawings('NVDA').levels).toHaveLength(0);
  });

  it('remembers the terminal tab', () => {
    saveTerminalTab('history');
    expect(loadTerminalTab()).toBe('history');
  });

  it('touches only keys named in the storage inventory', () => {
    saveChartPrefs(DEFAULT_CHART_PREFS);
    saveDrawings('AAPL', { levels: [], fibs: [], rr: null });
    saveTerminalTab('history');
    for (const key of store.keys) {
      expect(PREFERENCE_KEYS).toContain(key);
    }
  });
});

describe('withdrawal', () => {
  it('stops writing the moment consent is withdrawn', () => {
    setPreferencesAllowed(true);
    saveTerminalTab('history');
    setPreferencesAllowed(false);
    store.map.clear();
    saveTerminalTab('history');
    expect(store.keys).toEqual([]);
  });
});
