// QA-BL-151: Settings > Security "Change Password" and Privacy "Delete Account" forms render visible
// <label> elements that are not associated with their inputs (no htmlFor/id, not wrapping), so the
// password fields have no accessible name for screen-reader users.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import SettingsPage from '../../pages/SettingsPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, USERS, ok, server } from '../../test/fakeBackend';

const privacy = () =>
  server.use(
    http.get(`${API}/privacy/policy-config`, () => ok({ termsUrl: null, privacyPolicyUrl: null })),
    http.get(`${API}/privacy/consent`, () => ok({ consents: [] })),
    http.get(`${API}/privacy/export`, () => ok({ requests: [] }))
  );

describe('QA-BL-151 settings form labels', () => {
  it('[TC-FE-ACCT-046] the change-password fields are reachable by their visible labels', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacy();
    renderWithProviders(<SettingsPage />, { path: '/settings' });
    await screen.findByText(USERS.individual.email);
    expect(screen.getByLabelText('Current Password')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('New Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirm New Password')).toHaveAttribute('autocomplete', 'new-password');
  });

  it('[TC-FE-ACCT-047] the delete-account fields are reachable by their visible labels', async () => {
    SESSIONS.INDIVIDUAL_USER();
    privacy();
    const { user } = renderWithProviders(<SettingsPage />, { path: '/settings' });
    await user.click(await screen.findByRole('button', { name: 'Delete My Account' }));
    expect(screen.getByLabelText('Type DELETE to confirm')).toHaveAttribute('placeholder', 'DELETE');
    expect(screen.getAllByLabelText('Current Password')).toHaveLength(2);
  });
});
