import { useCallback, useEffect, useState } from 'react';

/** What the person chose. "system" follows the device and changes with it. */
export type ThemePreference = 'light' | 'dark' | 'system';
/** What is on screen. */
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'zt-pilot-theme';

const isPreference = (value: unknown): value is ThemePreference => value === 'light' || value === 'dark' || value === 'system';

export function readPreference(): ThemePreference {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    return isPreference(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

const lightQuery = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : undefined);

export const systemTheme = (): Theme => (lightQuery()?.matches ? 'light' : 'dark');
export const resolveTheme = (preference: ThemePreference): Theme => (preference === 'system' ? systemTheme() : preference);

export function applyTheme(preference: ThemePreference): Theme {
  const theme = resolveTheme(preference);
  document.documentElement.setAttribute('data-theme', theme);
  return theme;
}

export function usePreference() {
  const [preference, setPreferenceState] = useState<ThemePreference>(readPreference);
  const [theme, setTheme] = useState<Theme>(() => resolveTheme(readPreference()));

  useEffect(() => {
    setTheme(applyTheme(preference));
    if (preference !== 'system') return;
    const query = lightQuery();
    if (!query) return;
    const follow = () => setTheme(applyTheme('system'));
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, [preference]);

  const setPreference = useCallback((next: ThemePreference) => {
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Private browsing may refuse to store it; the choice still holds until the page closes.
    }
    setPreferenceState(next);
  }, []);

  return { preference, theme, setPreference };
}
