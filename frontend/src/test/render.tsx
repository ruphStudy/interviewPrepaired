/**
 * Render helpers for frontend tests (QA Phase 3).
 *
 * - renderApp(path): the real <App /> (its own BrowserRouter, every route,
 *   ProtectedRoute and GuestRoute) at a URL. Use for routing, guards and
 *   navigation by role.
 * - renderWithProviders(ui, { path, route }): one page or component inside the
 *   real Auth and Organization providers and a MemoryRouter, with an optional
 *   route pattern so useParams works.
 */
import React from 'react';
import { render, screen, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LocationProbe from './LocationProbe';
import { AuthProvider } from '../contexts/AuthContext';
import { OrganizationProvider } from '../contexts/OrganizationContext';
import App from '../App';


export function renderApp(path = '/'): RenderResult & { user: ReturnType<typeof userEvent.setup> } {
  window.history.replaceState({}, '', path);
  const user = userEvent.setup();
  return { user, ...render(<App />) };
}

export interface ProvidersOptions {
  /** URL to start at. */
  path?: string;
  /** Route pattern for the element, e.g. '/organizations/:organizationId/members'. Defaults to '*'. */
  route?: string;
  /** Extra routes (e.g. redirect targets) rendered alongside. */
  extraRoutes?: React.ReactNode;
  withProviders?: boolean;
}

export function renderWithProviders(
  ui: React.ReactElement,
  { path = '/', route = '*', extraRoutes, withProviders = true }: ProvidersOptions = {}
): RenderResult & { user: ReturnType<typeof userEvent.setup> } {
  const user = userEvent.setup();
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={ui} />
        {extraRoutes}
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
  return {
    user,
    ...render(
      withProviders ? (
        <AuthProvider>
          <OrganizationProvider>{tree}</OrganizationProvider>
        </AuthProvider>
      ) : (
        tree
      )
    ),
  };
}

export const currentLocation = () => screen.getByTestId('location').textContent;
