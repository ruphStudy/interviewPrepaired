/**
 * Shared helpers for the WS1 (auth, session, navigation, shell) tests.
 */
import { render, screen, within } from '@testing-library/react';
import { AuthProvider, useAuth } from '../../contexts/AuthContext';
import { AuthProbe } from './Probes';

export type AuthValue = ReturnType<typeof useAuth>;

/** A promise the test resolves by hand, to hold an MSW response in flight. */
export function deferred<T = void>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Lets pending promise callbacks and React updates settle. */
export const settle = (ms = 40) => new Promise<void>((r) => setTimeout(r, ms));

/** Renders only the real AuthProvider with a probe; returns a getter for the live context value. */
export function renderAuth() {
  let current: AuthValue | null = null;
  const utils = render(
    <AuthProvider>
      <AuthProbe
        onAuth={(value) => {
          current = value;
        }}
      />
    </AuthProvider>
  );
  const auth = (): AuthValue => {
    if (!current) throw new Error('AuthProvider has not rendered');
    return current;
  };
  return { ...utils, auth };
}

export const probe = (name: 'user' | 'token' | 'loading' | 'error' | 'state' | 'admin') =>
  screen.getByTestId(`auth-${name}`).textContent;

/** The visible (desktop) sidebar navigation. The closed mobile drawer is aria-hidden, so it is excluded. */
export const sidebarNav = () => screen.getByRole('navigation');

/** Labels of every link in the visible sidebar, in order. */
export const navLabels = () =>
  within(sidebarNav())
    .getAllByRole('link')
    .map((a) => a.querySelector('span.flex-1')?.textContent ?? a.textContent ?? '');

/** [label, href] pairs of the visible sidebar. */
export const navLinks = () =>
  within(sidebarNav())
    .getAllByRole('link')
    .map((a) => [a.querySelector('span.flex-1')?.textContent ?? '', a.getAttribute('href') ?? ''] as const);

/** Section headings in the visible sidebar (Student Portal, Employer, Account ...). */
export const navSections = () => Array.from(sidebarNav().querySelectorAll('p')).map((p) => p.textContent ?? '');
