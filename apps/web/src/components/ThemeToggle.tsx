'use client';

import React, { useEffect, useState } from 'react';

export type ThemePreference = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'deypth_theme';

export function resolveTheme(pref: ThemePreference, systemDark: boolean): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  return systemDark ? 'dark' : 'light';
}

export function applyThemePreference(pref: ThemePreference): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  const resolved = resolveTheme(pref, systemDark);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePreference = pref;
  root.style.colorScheme = resolved;
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage restrictions in private browsing
  }
  return resolved;
}

const LABELS: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'Auto',
};

export function ThemeToggle() {
  const [preference, setPreference] = useState<ThemePreference>('system');
  const [resolved, setResolved] = useState<'light' | 'dark'>('light');

  useEffect(() => {
    let saved: ThemePreference = 'system';
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw === 'light' || raw === 'dark' || raw === 'system') saved = raw;
    } catch {
      saved = 'system';
    }
    setPreference(saved);
    setResolved(applyThemePreference(saved));

    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onSystemChange = () => {
      let current: ThemePreference = 'system';
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw === 'light' || raw === 'dark' || raw === 'system') current = raw;
      } catch {
        current = 'system';
      }
      if (current === 'system') {
        setResolved(applyThemePreference('system'));
      }
    };
    mq.addEventListener?.('change', onSystemChange);
    return () => mq.removeEventListener?.('change', onSystemChange);
  }, []);

  const nextPreference = (): ThemePreference => (resolved === 'dark' ? 'light' : 'dark');

  const handleToggle = () => {
    const next = nextPreference();
    setPreference(next);
    setResolved(applyThemePreference(next));
  };

  const titleText = `Theme: ${LABELS[preference]} (${resolved} active). Click to switch.`;

  return (
    <button
      type="button"
      className="theme-toggle-btn"
      onClick={handleToggle}
      aria-label={titleText}
      title={titleText}
      data-theme-mode={preference}
      data-theme-resolved={resolved}
    >
      <span className="theme-toggle-dot" aria-hidden="true" />
      <span>{LABELS[preference]}</span>
    </button>
  );
}
