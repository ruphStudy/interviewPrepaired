import { describe, expect, it } from 'vitest';
import { deferred } from '../ws1/helpers';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerProfilePage from '../../pages/employer/EmployerProfilePage';
import EmployerRecruitersPage from '../../pages/employer/EmployerRecruitersPage';
import type { CompanyProfile, EmployerRecruiter, RecruiterInvitation } from '../../api/employerApi';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { INST, ORG, controlAfterLabel, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';

const PROFILE: CompanyProfile = {
  officialName: 'Acme Hiring Pvt Ltd',
  industry: 'Software',
  companySize: '11-50',
  establishedYear: 2015,
  careersUrl: 'https://acme.qa.example.com/careers',
  hiringEmail: 'jobs@acme.qa.example.com',
};

function renderProfile({ role = 'COMPANY_OWNER' as RoleCode, orgId = ORG, archived = false } = {}) {
  SESSIONS[role]();
  if (archived) actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
  const rec = recorder();
  let profile = PROFILE;
  server.use(
    http.get(`${API}/organizations/${orgId}/company-profile`, async ({ request }) => {
      await rec.record(request);
      return ok({ organization: { id: orgId, name: 'Acme Hiring', slug: 'acme-hiring', status: 'active' }, profile });
    }),
    http.put(`${API}/organizations/${orgId}/company-profile`, async ({ request }) => {
      const c = await rec.record(request);
      profile = c.body as CompanyProfile;
      return ok({ organization: { id: orgId, name: 'Acme Hiring', slug: 'acme-hiring', status: 'active' }, profile });
    })
  );
  const view = renderWithProviders(<EmployerProfilePage />, { path: orgPath('/employer/profile', orgId), route: '/organizations/:organizationId/employer/profile' });
  return { ...view, rec };
}

const profileReady = async () => {
  await screen.findByText('Acme Hiring Pvt Ltd');
  await settle();
};
const dd = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling?.textContent;

describe('EmployerProfilePage (M09)', () => {
  it('[TC-FE-EMP-110] shows the company profile with labelled size and dashes for missing values', async () => {
    renderProfile();
    await profileReady();
    expect(dd('Company Size')).toBe('11-50 employees');
    expect(dd('Established Year')).toBe('2015');
    expect(dd('Headquarters')).toBe('—');
    expect(screen.getByRole('button', { name: /Edit/ })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-111] owner edits and saves the whole profile; the view updates and "Employer profile saved." shows', async () => {
    const { user, rec, container } = renderProfile();
    await profileReady();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.type(controlAfterLabel(container, 'Headquarters'), 'Pune');
    await user.clear(controlAfterLabel(container, 'Established Year'));
    await user.type(controlAfterLabel(container, 'Established Year'), '2016');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByText('Employer profile saved.')).toBeInTheDocument();
    expect(rec.find('PUT', '/company-profile')[0].body).toEqual({ ...PROFILE, headquarters: 'Pune', establishedYear: 2016 });
    expect(dd('Headquarters')).toBe('Pune');
  });

  it('[TC-FE-EMP-112] Cancel discards edits; a rejected save keeps the editor open with the server message', async () => {
    const { user, container } = renderProfile();
    await profileReady();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.type(controlAfterLabel(container, 'Headquarters'), 'Mumbai');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(dd('Headquarters')).toBe('—');
    server.use(http.put(`${API}/organizations/${ORG}/company-profile`, () => fail(400, 'hiringEmail must be a valid email')));
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.click(screen.getByRole('button', { name: /Save/ }));
    expect(await screen.findByText('hiringEmail must be a valid email')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('[TC-FE-EMP-113] RECRUITER (no organization:update) can view but not edit the employer profile', async () => {
    renderProfile({ role: 'RECRUITER' });
    await profileReady();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-114] ORG_MEMBER sees the profile read-only', async () => {
    renderProfile({ role: 'ORG_MEMBER' });
    await profileReady();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-115] an archived company profile is read-only for the owner', async () => {
    renderProfile({ archived: true });
    await profileReady();
    expect(screen.getByText('This organization is archived. Its employer profile is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-116] an institute gets "Not available" and the company profile is never requested', async () => {
    const { rec } = renderProfile({ role: 'INSTITUTE_OWNER', orgId: INST });
    expect(await screen.findByText('The employer profile is only available for company organizations.')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Recruiters
// ---------------------------------------------------------------------------

const RECRUITERS: EmployerRecruiter[] = [
  { membershipId: 'm1', organizationId: ORG, user: { id: 'u1', name: 'Riya Recruiter', email: 'recruiter@acme.qa.example.com' }, status: 'active', joinedAt: '2026-11-01T10:00:00.000Z' },
  { membershipId: 'm2', organizationId: ORG, status: 'inactive', joinedAt: '' },
];
const inv = (id: string, email: string, status: RecruiterInvitation['status']): RecruiterInvitation => ({
  id,
  organizationId: ORG,
  email,
  status,
  expiresAt: '2026-12-30T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
});
const INVITATIONS = [inv('i1', 'pending@qa.example.com', 'pending'), inv('i2', 'expired@qa.example.com', 'expired'), inv('i3', 'accepted@qa.example.com', 'accepted'), inv('i4', 'revoked@qa.example.com', 'revoked')];

function renderRecruiters({ role = 'COMPANY_OWNER' as RoleCode, orgId = ORG, recruiters = RECRUITERS, total } = {} as { role?: RoleCode; orgId?: string; recruiters?: EmployerRecruiter[]; total?: number }) {
  SESSIONS[role]();
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/${orgId}/recruiters`, async ({ request }) => {
      await rec.record(request);
      return ok({ recruiters, pagination: pagination(total ?? recruiters.length) });
    }),
    http.get(`${API}/organizations/${orgId}/recruiters/invitations`, async ({ request }) => {
      await rec.record(request);
      return ok({ invitations: INVITATIONS, pagination: pagination(INVITATIONS.length, 1, 50) });
    }),
    http.post(`${API}/organizations/${orgId}/recruiters/invite`, async ({ request }) => {
      const c = await rec.record(request);
      return ok({ invitation: inv('i-new', (c.body as { email: string }).email, 'pending') }, 201);
    }),
    http.delete(`${API}/organizations/${orgId}/invitations/:id`, async ({ request }) => {
      await rec.record(request);
      return ok({ invitation: INVITATIONS[0] });
    })
  );
  const view = renderWithProviders(<EmployerRecruitersPage />, { path: orgPath('/employer/recruiters', orgId), route: '/organizations/:organizationId/employer/recruiters' });
  return { ...view, rec };
}

const recruitersReady = async () => {
  await screen.findByRole('table');
  await settle();
};
const invitationsCard = () => screen.getByRole('heading', { name: /^Invitations \(/ }).closest('.card') as HTMLElement;
const invitationRow = (email: string) => within(invitationsCard()).getByText(email).closest('.py-2\\.5') as HTMLElement;

describe('EmployerRecruitersPage (M06/M09)', () => {
  it('[TC-FE-EMP-120] lists recruiters (unknown users and missing dates degrade to placeholders) and only actionable invitations', async () => {
    renderRecruiters();
    await recruitersReady();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Riya Recruiter')).toBeInTheDocument();
    expect(within(table).getByText('Unknown user')).toBeInTheDocument();
    expect(within(table).getByText('inactive')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Invitations (2)' })).toBeInTheDocument();
    expect(within(invitationsCard()).queryByText('accepted@qa.example.com')).not.toBeInTheDocument();
    expect(within(invitationsCard()).queryByText('revoked@qa.example.com')).not.toBeInTheDocument();
    expect(within(invitationRow('pending@qa.example.com')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Resend', 'Revoke']);
    expect(within(invitationRow('expired@qa.example.com')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Resend']);
  });

  it('[TC-FE-EMP-121] the invite dialog explains the email invitation (UI-6) and Send Invite stays disabled until an email is entered', async () => {
    const { user } = renderRecruiters();
    await recruitersReady();
    await user.click(screen.getByRole('button', { name: /Invite Recruiter/ }));
    expect(screen.getByText(/We'll email an invitation\. They join as a recruiter once they accept it/)).toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send Invite' });
    expect(send).toBeDisabled();
    const dialog = screen.getByRole('heading', { name: 'Invite Recruiter' }).closest('.card') as HTMLElement;
    await user.type(controlAfterLabel(dialog, 'Email'), '   ');
    expect(send).toBeDisabled();
    await user.type(controlAfterLabel(dialog, 'Email'), 'x@qa.example.com');
    expect(send).toBeEnabled();
  });

  it('[TC-FE-EMP-122] sending an invite posts trimmed name and email, closes the dialog and refreshes recruiters and invitations', async () => {
    const { user, rec } = renderRecruiters();
    await recruitersReady();
    const before = { list: rec.find('GET', /\/recruiters$/).length, invitations: rec.find('GET', '/recruiters/invitations').length };
    await user.click(screen.getByRole('button', { name: /Invite Recruiter/ }));
    const dialog = screen.getByRole('heading', { name: 'Invite Recruiter' }).closest('.card') as HTMLElement;
    await user.type(controlAfterLabel(dialog, 'Name (optional)'), '  Neel  ');
    await user.type(controlAfterLabel(dialog, 'Email'), ' neel@qa.example.com ');
    await user.click(screen.getByRole('button', { name: 'Send Invite' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Invite Recruiter' })).not.toBeInTheDocument());
    expect(rec.find('POST', '/recruiters/invite')[0].body).toEqual({ name: 'Neel', email: 'neel@qa.example.com' });
    await waitFor(() => expect(rec.find('GET', /\/recruiters$/).length).toBe(before.list + 1));
    expect(rec.find('GET', '/recruiters/invitations').length).toBe(before.invitations + 1);
  });

  it('[TC-FE-EMP-123] a rejected invite keeps the dialog open with the server message; Cancel closes it without sending', async () => {
    const { user, rec } = renderRecruiters();
    await recruitersReady();
    server.use(http.post(`${API}/organizations/${ORG}/recruiters/invite`, () => fail(409, 'This person is already an active member of this organization')));
    await user.click(screen.getByRole('button', { name: /Invite Recruiter/ }));
    const dialog = screen.getByRole('heading', { name: 'Invite Recruiter' }).closest('.card') as HTMLElement;
    await user.type(controlAfterLabel(dialog, 'Email'), 'recruiter@acme.qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Invite' }));
    expect(await within(dialog).findByText('This person is already an active member of this organization')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Invite Recruiter' })).not.toBeInTheDocument();
    expect(rec.find('POST', '/recruiters/invite')).toHaveLength(0);
  });

  it('[TC-FE-EMP-124] Resend re-issues the invitation for that email; Revoke revokes it by id; both refresh the invitations', async () => {
    const { user, rec } = renderRecruiters();
    await recruitersReady();
    const invitationsBefore = rec.find('GET', '/recruiters/invitations').length;
    await user.click(within(invitationRow('expired@qa.example.com')).getByRole('button', { name: /Resend/ }));
    await waitFor(() => expect(rec.find('POST', '/recruiters/invite')).toHaveLength(1));
    expect(rec.find('POST', '/recruiters/invite')[0].body).toEqual({ email: 'expired@qa.example.com' });
    await user.click(within(invitationRow('pending@qa.example.com')).getByRole('button', { name: /Revoke/ }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${ORG}/invitations/i1`)).toHaveLength(1));
    await waitFor(() => expect(rec.find('GET', '/recruiters/invitations').length).toBe(invitationsBefore + 2));
  });

  it('[TC-FE-EMP-159] a failed Revoke shows the server reason in the Invitations card and keeps the recruiter list visible', async () => {
    const { user } = renderRecruiters();
    await recruitersReady();
    server.use(http.delete(`${API}/organizations/${ORG}/invitations/:id`, () => fail(409, 'Invitation has already been accepted')));
    await user.click(within(invitationRow('pending@qa.example.com')).getByRole('button', { name: /Revoke/ }));
    expect(await within(invitationsCard()).findByRole('alert')).toHaveTextContent('Invitation has already been accepted');
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Riya Recruiter')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load recruiters/)).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-125] search is applied on submit and the status filter immediately, both from page 1', async () => {
    const { user, rec } = renderRecruiters({ total: 30 });
    await recruitersReady();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.find('GET', /\/recruiters$/).at(-1)?.query.page).toBe('2'));
    await user.type(screen.getByPlaceholderText('Search name or email'), 'riya');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(rec.find('GET', /\/recruiters$/).at(-1)?.query).toMatchObject({ page: '1', search: 'riya' }));
    await user.selectOptions(screen.getByRole('combobox'), 'inactive');
    await waitFor(() => expect(rec.find('GET', /\/recruiters$/).at(-1)?.query).toMatchObject({ page: '1', status: 'inactive', search: 'riya' }));
  });

  it('[TC-FE-EMP-126] RECRUITER (members:view only) sees the list with no invite or invitation actions, and invitations are never loaded', async () => {
    const { rec } = renderRecruiters({ role: 'RECRUITER' });
    await recruitersReady();
    expect(screen.queryByRole('button', { name: /Invite Recruiter/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Invitations/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resend|Revoke/ })).not.toBeInTheDocument();
    expect(rec.find('GET', '/recruiters/invitations')).toHaveLength(0);
  });

  it('[TC-FE-EMP-127] ORG_MEMBER (no members:view) gets "No access" on the recruiters page', async () => {
    renderRecruiters({ role: 'ORG_MEMBER' });
    expect(await screen.findByText('No access')).toBeInTheDocument();
    expect(screen.getByText("You don't have permission to view recruiters.")).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-128] an institute owner gets "Not available"; the recruiter list is never requested', async () => {
    const { rec } = renderRecruiters({ role: 'INSTITUTE_OWNER', orgId: INST });
    expect(await screen.findByText('Recruiters are only available for employer organizations.')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-129] an empty list says so; a failed load offers Try Again', async () => {
    SESSIONS.COMPANY_OWNER();
    let healthy = false;
    server.use(
      http.get(`${API}/organizations/${ORG}/recruiters`, () => (healthy ? ok({ recruiters: [], pagination: pagination(0) }) : fail(500, 'Recruiter service unavailable'))),
      http.get(`${API}/organizations/${ORG}/recruiters/invitations`, () => ok({ invitations: [], pagination: pagination(0) }))
    );
    const { user } = renderWithProviders(<EmployerRecruitersPage />, { path: orgPath('/employer/recruiters'), route: '/organizations/:organizationId/employer/recruiters' });
    expect(await screen.findByText("Couldn't load recruiters")).toBeInTheDocument();
    await settle();
    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('No recruiters match these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Invitations/ })).not.toBeInTheDocument();
  });
});

describe('QA-5 shared Modal adoption — Invite Recruiter', () => {
  it('[TC-QA5A-SHELL-030] the invite dialog is a named modal dialog that traps Tab, closes on Escape and returns focus to Invite Recruiter', async () => {
    const { user } = renderRecruiters();
    await recruitersReady();
    const opener = screen.getByRole('button', { name: /Invite Recruiter/ });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Invite Recruiter' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByLabelText('Name (optional)')).toHaveFocus();
    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('[TC-QA5A-SHELL-031] while Send Invite is in flight, Escape and the backdrop do not close the dialog', async () => {
    const { user, rec } = renderRecruiters();
    await recruitersReady();
    const release = deferred();
    server.use(
      http.post(`${API}/organizations/${ORG}/recruiters/invite`, async ({ request }) => {
        await rec.record(request);
        await release.promise;
        return ok({ invitation: inv('i-new', 'slow@qa.example.com', 'pending') }, 201);
      })
    );
    await user.click(screen.getByRole('button', { name: /Invite Recruiter/ }));
    const dialog = screen.getByRole('dialog', { name: 'Invite Recruiter' });
    await user.type(within(dialog).getByLabelText('Email'), 'slow@qa.example.com');
    await user.click(within(dialog).getByRole('button', { name: 'Send Invite' }));
    expect(await within(dialog).findByRole('button', { name: 'Sending...' })).toBeDisabled();
    await user.keyboard('{Escape}');
    await user.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'Invite Recruiter' })).toBeInTheDocument();
    release.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(rec.find('POST', '/recruiters/invite')).toHaveLength(1);
  });
});
