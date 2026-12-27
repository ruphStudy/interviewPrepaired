/**
 * Theme persistence (UI-1, regression of UI-7 QA-BL-026): the settings store,
 * the pre-paint public/theme-init.js script and the header toggle.
 */
import { describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import { SESSIONS } from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';

type StoreModule = typeof import('../../store');

/** A fresh copy of the store module, as on a page load (its initial theme is read at import time). */
async function loadStore(): Promise<StoreModule> {
  vi.resetModules();
  return import('../../store');
}

const html = () => document.documentElement;

/** Vitest runs from the frontend package root (see package.json scripts). */
const FRONTEND_ROOT = process.cwd();
const THEME_INIT_SOURCE = readFileSync(resolve(FRONTEND_ROOT, 'public/theme-init.js'), 'utf8');
const INDEX_HTML = readFileSync(resolve(FRONTEND_ROOT, 'index.html'), 'utf8');

/**
 * Runs the real public/theme-init.js against a brand-new document and the
 * given storage, exactly as the browser does before the app bundle loads.
 */
function runThemeInit(storage: Pick<Storage, 'getItem'> | (() => never)) {
  const doc = document.implementation.createHTMLDocument('fresh page');
  const fakeWindow =
    typeof storage === 'function'
      ? Object.defineProperty({}, 'localStorage', { get: storage })
      : { localStorage: storage };
  const run = new Function('window', 'document', THEME_INIT_SOURCE) as (w: unknown, d: Document) => void;
  run(fakeWindow, doc);
  // A document without a window: read classList directly (jest-dom needs a window-bound element).
  return doc.documentElement.classList;
}

describe('Theme store (store/index.ts)', () => {
  it('[TC-FE-UI-001] defaults to light with no stored choice and leaves <html> without the dark class', async () => {
    const { useSettingsStore } = await loadStore();
    expect(useSettingsStore.getState().theme).toBe('light');
    expect(html()).not.toHaveClass('dark');
  });

  it('[TC-FE-UI-002] toggling switches light <-> dark, applies the dark class to <html> and persists under the "theme" key', async () => {
    const { useSettingsStore, THEME_STORAGE_KEY } = await loadStore();
    expect(THEME_STORAGE_KEY).toBe('theme');
    act(() => useSettingsStore.getState().toggleTheme());
    expect(useSettingsStore.getState().theme).toBe('dark');
    expect(html()).toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    act(() => useSettingsStore.getState().toggleTheme());
    expect(useSettingsStore.getState().theme).toBe('light');
    expect(html()).not.toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('light');
  });

  it('[TC-FE-UI-003] a dark choice survives a reload: a fresh store reads it and re-applies the dark class (UI-7 QA-BL-026)', async () => {
    const first = await loadStore();
    act(() => first.useSettingsStore.getState().toggleTheme());
    html().classList.remove('dark'); // a new page starts with a bare <html>
    const reloaded = await loadStore();
    expect(reloaded.useSettingsStore.getState().theme).toBe('dark');
    expect(html()).toHaveClass('dark');
  });

  it('[TC-FE-UI-004] an unknown stored value falls back to light', async () => {
    localStorage.setItem('theme', 'purple');
    const { useSettingsStore } = await loadStore();
    expect(useSettingsStore.getState().theme).toBe('light');
    expect(html()).not.toHaveClass('dark');
  });

  it('[TC-FE-UI-005] with storage unavailable the app still loads light and the toggle still applies for the visit', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const { useSettingsStore } = await loadStore();
    expect(useSettingsStore.getState().theme).toBe('light');
    expect(() => act(() => useSettingsStore.getState().toggleTheme())).not.toThrow();
    expect(useSettingsStore.getState().theme).toBe('dark');
    expect(html()).toHaveClass('dark');
  });
});

describe('Pre-paint theme script (public/theme-init.js)', () => {
  it('[TC-FE-UI-010] applies the dark class to a fresh document before the app renders when "theme" is dark', () => {
    const classes = runThemeInit({ getItem: (key: string) => (key === 'theme' ? 'dark' : null) });
    expect(classes.contains('dark')).toBe(true);
  });

  it('[TC-FE-UI-011] leaves a fresh document light when the stored theme is light, missing or unknown', () => {
    for (const value of ['light', null, 'Dark', 'auto']) {
      const classes = runThemeInit({ getItem: () => value });
      expect(classes.contains('dark')).toBe(false);
    }
  });

  it('[TC-FE-UI-012] never throws when storage access is blocked (private mode)', () => {
    let classes: DOMTokenList | null = null;
    expect(() => {
      classes = runThemeInit(() => {
        throw new Error('SecurityError: storage disabled');
      });
    }).not.toThrow();
    expect(classes).not.toBeNull();
    expect((classes as DOMTokenList | null)?.contains('dark')).toBe(false);
  });

  it('[TC-FE-UI-013] the store and the pre-paint script agree: a choice saved by the toggle is applied by the script on the next load', async () => {
    const { useSettingsStore } = await loadStore();
    act(() => useSettingsStore.getState().toggleTheme());
    expect(runThemeInit(localStorage).contains('dark')).toBe(true);
    act(() => useSettingsStore.getState().toggleTheme());
    expect(runThemeInit(localStorage).contains('dark')).toBe(false);
  });

  it('[TC-FE-UI-014] index.html loads theme-init.js as a blocking classic script in <head>, before the app module', () => {
    const doc = new DOMParser().parseFromString(INDEX_HTML, 'text/html');
    const scripts = Array.from(doc.querySelectorAll('script'));
    const init = scripts.findIndex((s) => s.getAttribute('src') === '/theme-init.js');
    const app = scripts.findIndex((s) => s.getAttribute('type') === 'module');
    expect(init).toBeGreaterThanOrEqual(0);
    expect(app).toBeGreaterThan(init);
    const initScript = scripts[init];
    expect(initScript.closest('head')).not.toBeNull();
    expect(initScript.hasAttribute('async')).toBe(false);
    expect(initScript.hasAttribute('defer')).toBe(false);
    expect(initScript.getAttribute('type')).toBeNull();
  });
});

describe('Theme toggle in the header menu', () => {
  it('[TC-FE-UI-015] "Dark Mode" in the profile menu switches the app to dark, persists it and offers "Light Mode" after a remount', async () => {
    const { useSettingsStore } = await import('../../store');
    if (useSettingsStore.getState().theme === 'dark') act(() => useSettingsStore.getState().toggleTheme());
    localStorage.removeItem('theme');
    html().classList.remove('dark');

    SESSIONS.INDIVIDUAL_USER();
    const first = renderWithProviders(
      <AuthenticatedLayout>
        <p>Body</p>
      </AuthenticatedLayout>,
      { path: '/settings' }
    );
    const banner = await screen.findByRole('banner');
    await first.user.click(await within(banner).findByRole('button', { name: /Indu Individual/ }));
    await first.user.click(within(banner).getByRole('button', { name: 'Dark Mode' }));
    expect(html()).toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    first.unmount();

    SESSIONS.INDIVIDUAL_USER();
    const second = renderWithProviders(
      <AuthenticatedLayout>
        <p>Body</p>
      </AuthenticatedLayout>,
      { path: '/settings' }
    );
    const banner2 = await screen.findByRole('banner');
    await second.user.click(await within(banner2).findByRole('button', { name: /Indu Individual/ }));
    await second.user.click(within(banner2).getByRole('button', { name: 'Light Mode' }));
    expect(html()).not.toHaveClass('dark');
    expect(localStorage.getItem('theme')).toBe('light');
  });
});
