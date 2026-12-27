import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import CreateOrganizationPage from '../../pages/CreateOrganizationPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, makeOrganization, ok, server } from '../../test/fakeBackend';
import { recorder, actAsOrganization } from './helpers';

const NEW_ORG = makeOrganization('company', { id: 'org-new', name: 'Nova Labs', slug: 'nova-labs' });

function setup() {
  SESSIONS.INDIVIDUAL_USER();
  const rec = recorder();
  server.use(
    http.post(`${API}/organizations`, async ({ request }) => {
      await rec.record(request);
      return ok({ organization: NEW_ORG }, 201);
    })
  );
  actAsOrganization(NEW_ORG, 'owner');
  const view = renderWithProviders(<CreateOrganizationPage />, { path: '/organizations/new' });
  return { ...view, rec };
}

describe('CreateOrganizationPage (M06)', () => {
  it('[TC-FE-ORG-001] requires an organization name and sends nothing when it is blank or whitespace', async () => {
    const { user, rec } = setup();
    await user.type(await screen.findByLabelText('Organization Name'), '   ');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    expect(await screen.findByText('Organization name is required')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-002] rejects a malformed contact email (native and app validation) before calling the API', async () => {
    const { user, rec } = setup();
    await user.type(await screen.findByLabelText('Organization Name'), 'Nova Labs');
    const email = screen.getByLabelText(/Contact Email/) as HTMLInputElement;
    await user.type(email, 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    // The browser's own type=email check blocks submission first.
    expect(email.validity.typeMismatch).toBe(true);
    expect(rec.calls).toHaveLength(0);
    // "hr@nova" passes the native check but not the app's domain rule.
    await user.clear(email);
    await user.type(email, 'hr@nova');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-003] creates a company with trimmed fields and company profile, then opens its dashboard as the active organization', async () => {
    const { user, rec } = setup();
    await user.type(await screen.findByLabelText('Organization Name'), '  Nova Labs  ');
    await user.type(screen.getByLabelText(/Industry/), 'Software');
    await user.selectOptions(screen.getByLabelText(/Company Size/), '11-50');
    await user.type(screen.getByLabelText(/Contact Email/), 'hr@nova.qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    await waitFor(() => expect(currentLocation()).toBe('/organizations/org-new/dashboard'));
    expect(rec.calls[0].body).toEqual({
      name: 'Nova Labs',
      type: 'company',
      contactEmail: 'hr@nova.qa.example.com',
      companyProfile: { industry: 'Software', companySize: '11-50' },
    });
    expect(localStorage.getItem('activeOrganizationId')).toBe('org-new');
  });

  it('[TC-FE-ORG-004] switching to Institute shows institute fields and sends an institute profile without a company profile', async () => {
    const { user, rec } = setup();
    await user.click(await screen.findByRole('button', { name: 'Institute' }));
    expect(screen.queryByLabelText(/Industry/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Organization Name'), 'Sunrise Academy');
    await user.selectOptions(screen.getByLabelText(/Institute Type/), 'bootcamp');
    await user.type(screen.getByLabelText(/Affiliation/), 'State Board');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    expect(rec.calls[0].body).toEqual({
      name: 'Sunrise Academy',
      type: 'institute',
      instituteProfile: { instituteKind: 'bootcamp', affiliation: 'State Board' },
    });
  });

  it('[TC-FE-ORG-005] shows the server error, stays on the form and re-enables submit when creation fails', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(http.post(`${API}/organizations`, () => fail(409, 'An organization with this name already exists')));
    const { user } = renderWithProviders(<CreateOrganizationPage />, { path: '/organizations/new' });
    await user.type(await screen.findByLabelText('Organization Name'), 'Acme Hiring');
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    expect(await screen.findByText('An organization with this name already exists')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Organization' })).toBeEnabled();
    expect(currentLocation()).toBe('/organizations/new');
  });

  it('[TC-FE-ORG-006] caps the organization name at 120 characters (boundary)', async () => {
    const { user, rec } = setup();
    const input = await screen.findByLabelText('Organization Name');
    await user.type(input, 'x'.repeat(125));
    expect((input as HTMLInputElement).value).toHaveLength(120);
    await user.click(screen.getByRole('button', { name: 'Create Organization' }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    expect((rec.calls[0].body as { name: string }).name).toHaveLength(120);
  });
});
