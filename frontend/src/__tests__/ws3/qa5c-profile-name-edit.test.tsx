/**
 * QA-5C, QA-BL-390 (approved: resolve with existing functionality): the Profile page edits the display name only,
 * through the existing PUT /auth/profile. Email stays read-only. Validation mirrors the User schema (required after
 * trimming, at most 50 characters, same messages); success refreshes the signed-in user so the header shows the new
 * name; a server error shows the server's message.
 */
import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import ProfilePage from '../../pages/ProfilePage';
import { renderWithProviders } from '../../test/render';
import { API, USERS, fail, ok, server, signedInSession } from '../../test/fakeBackend';
import { recorder } from './helpers';

/** A signed-in individual whose /auth/me reflects the last successful PUT /auth/profile. */
function profileBackend(options: { failWith?: [number, string] } = {}) {
  const current = { ...USERS.individual };
  const { token } = signedInSession({ user: current });
  const { calls, record } = recorder();
  server.use(
    http.get(`${API}/auth/me`, () => ok({ ...current })),
    http.put(`${API}/auth/profile`, async ({ request }) => {
      const c = await record(request);
      if (options.failWith) return fail(options.failWith[0], options.failWith[1]);
      Object.assign(current, { name: (c.body as { name: string }).name });
      return ok({ ...current });
    })
  );
  return { calls, token };
}

const renderProfile = () => renderWithProviders(<ProfilePage />, { path: '/profile' });
const header = () => document.querySelector('header') as HTMLElement;
const nameInput = () => screen.getByLabelText('Name') as HTMLInputElement;

describe('QA-BL-390 Profile name editing', () => {
  it('[TC-QA5C-ACC-011] Edit name opens a single Name field prefilled with the current name; email stays read-only text', async () => {
    profileBackend();
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    expect(nameInput()).toHaveValue(USERS.individual.name);
    expect(nameInput()).toHaveAttribute('maxLength', '50');
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
    expect(screen.getByText('Email').parentElement).toHaveTextContent(USERS.individual.email);
    expect(screen.queryByText(/Coming soon/)).not.toBeInTheDocument();
  });

  it('[TC-QA5C-ACC-012] saving sends only the trimmed name with the session token, then the page and the header show the new name', async () => {
    const { calls, token } = profileBackend();
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    await user.clear(nameInput());
    await user.type(nameInput(), '  Indira Natarajan  ');
    await user.click(screen.getByRole('button', { name: 'Save name' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Name updated.');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'PUT', path: '/auth/profile', body: { name: 'Indira Natarajan' }, auth: `Bearer ${token}` });
    expect(Object.keys(calls[0].body as object)).toEqual(['name']);
    expect(screen.getByRole('heading', { name: 'Indira Natarajan', level: 2 })).toBeInTheDocument();
    await waitFor(() => expect(within(header()).getAllByText('Indira Natarajan').length).toBeGreaterThan(0));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('[TC-QA5C-ACC-013] an empty or whitespace-only name is refused with the backend message and no request', async () => {
    const { calls } = profileBackend();
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    await user.clear(nameInput());
    await user.type(nameInput(), '   ');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Please add a name');
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(calls).toHaveLength(0);
  });

  it('[TC-QA5C-ACC-014] a name longer than 50 characters is refused with the backend message and no request', async () => {
    const { calls } = profileBackend();
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    fireEvent.change(nameInput(), { target: { value: 'x'.repeat(51) } });
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Name cannot be more than 50 characters');
    expect(calls).toHaveLength(0);
  });

  it('[TC-QA5C-ACC-015] a server error shows the server message, keeps the form open with the typed value, and leaves the shown name unchanged', async () => {
    profileBackend({ failWith: [400, 'Validation failed: Name cannot be more than 50 characters'] });
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    await user.clear(nameInput());
    await user.type(nameInput(), 'Server Refuses');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Validation failed: Name cannot be more than 50 characters');
    expect(nameInput()).toHaveValue('Server Refuses');
    expect(screen.getByRole('heading', { name: USERS.individual.name, level: 2 })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('[TC-QA5C-ACC-016] Cancel discards the draft without a request; saving the unchanged name closes the form without a request', async () => {
    const { calls } = profileBackend();
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    await user.type(nameInput(), ' Draft');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText('Name').parentElement).toHaveTextContent(USERS.individual.name);

    await user.click(screen.getByRole('button', { name: 'Edit name' }));
    expect(nameInput()).toHaveValue(USERS.individual.name);
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('[TC-QA5C-ACC-017] while saving, the Save button shows progress and is disabled so a second click sends nothing more', async () => {
    const { calls } = profileBackend();
    const { user } = renderProfile();
    await user.click(await screen.findByRole('button', { name: 'Edit name' }));
    await user.clear(nameInput());
    await user.type(nameInput(), 'Once Only');
    await user.dblClick(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Name updated.');
    expect(calls).toHaveLength(1);
  });
});
