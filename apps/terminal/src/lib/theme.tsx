/**
 * Theme, owned by MIDNAT rather than by a library (directive sections 10, 45).
 *
 * The interface theme is an optional preference: remembering it means writing
 * to a visitor's device for their convenience, not to run the product. Before
 * this module the choice was persisted by next-themes, under a key MIDNAT did
 * not control, with no way to gate the write. A Privacy Center that listed
 * "interface preferences" while a library quietly wrote a theme key would be a
 * false statement, so persistence moved in-house.
 *
 * The public shape is deliberately the same as before (ThemeProvider,
 * useTheme, theme, setTheme, resolvedTheme) so no calling component had to
 * learn a new idea to gain the gate.
 *
 * Theme still WORKS with optional storage refused. It simply is not
 * remembered: the choice applies for the visit and the next visit starts on
 * the default. Refusing storage must never take a feature away.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { browserLocalStorage } from '@/lib/privacy/consent-storage';
import { preferencesAllowed, subscribePreferences } from '@/lib/privacy/runtime';

export type Theme = 'dark' | 'light';

/** MIDNAT is a night desk first. */
export const DEFAULT_THEME: Theme = 'dark';

export const THEME_STORAGE_KEY = 'midnat.theme.v1';

function readStoredTheme(): Theme | null {
  // No read, not just no write: an unconsented key must not influence the UI.
  if (!preferencesAllowed()) return null;
  const storage = browserLocalStorage();
  if (storage === null) return null;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    return raw === 'dark' || raw === 'light' ? raw : null;
  } catch {
    return null;
  }
}

function persistTheme(theme: Theme): void {
  if (!preferencesAllowed()) return;
  const storage = browserLocalStorage();
  if (storage === null) return;
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* best effort: the theme still applies for this visit */
  }
}

function forgetTheme(): void {
  const storage = browserLocalStorage();
  if (storage === null) return;
  try {
    storage.removeItem(THEME_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function applyThemeClass(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme === 'light');
  root.style.colorScheme = theme;
}

/**
 * Called once from the entry point, before React renders, so the first paint
 * is already the right theme. A library that applies the class in an effect
 * shows one light frame to a dark-theme visitor.
 */
export function bootTheme(): Theme {
  const theme = readStoredTheme() ?? DEFAULT_THEME;
  applyThemeClass(theme);
  return theme;
}

/** Suppresses the whole-page colour crossfade while the theme swaps. */
function withoutTransitions(swap: () => void): void {
  if (typeof document === 'undefined') {
    swap();
    return;
  }
  const style = document.createElement('style');
  style.append(
    document.createTextNode(
      '*,*::before,*::after{transition:none!important;animation:none!important}',
    ),
  );
  document.head.appendChild(style);
  swap();
  // Force a reflow so the suppressed styles are flushed before removal.
  void window.getComputedStyle(document.body).opacity;
  window.setTimeout(() => style.remove(), 1);
}

interface ThemeContextValue {
  readonly theme: Theme;
  readonly resolvedTheme: Theme;
  readonly setTheme: (theme: Theme) => void;
  /** False when the choice applies to this visit only. */
  readonly remembered: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(
    () => readStoredTheme() ?? DEFAULT_THEME,
  );
  const [remembered, setRemembered] = useState<boolean>(() =>
    preferencesAllowed(),
  );

  const setTheme = useCallback((next: Theme) => {
    withoutTransitions(() => applyThemeClass(next));
    setThemeState(next);
    persistTheme(next);
  }, []);

  useEffect(() => {
    applyThemeClass(theme);
    // The theme applied at boot is the one React starts from, so this only
    // matters if something else touched the class list.
  }, [theme]);

  useEffect(() => {
    return subscribePreferences(() => {
      const allowed = preferencesAllowed();
      setRemembered(allowed);
      if (allowed) {
        // Consent just given: remember what the visitor is looking at now,
        // rather than making them toggle twice to have it stick.
        persistTheme(theme);
      } else {
        forgetTheme();
      }
    });
  }, [theme]);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme: theme, setTheme, remembered }),
    [theme, setTheme, remembered],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (context === null) {
    throw new Error('useTheme must be used inside <ThemeProvider>');
  }
  return context;
}
