import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import OrganizationMembersPage from '../../pages/OrganizationMembersPage';
import type { OrganizationDetail, OrganizationInvitation, OrganizationMember } from '../../api/organizationApi';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, INSTITUTE, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { ORG, INST, orgPath, pagination, recorder, actAsOrganization } from './helpers';

const member = (id: string, name: string, role: OrganizationMember['role'], status: OrganizationMember['status'] = 'active'): OrganizationMember => ({
  id,
  organizationId: ORG,
  user: { id: `u-${id}`, name, email: `${id}@acme.qa.example.com` },
  role,
  status,
  joinedAt: '2026-11-01T10:00:00.000Z',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
});

const MEMBERS = [
  member('m-owner', 'Cora Owner', 'owner'),
  member('m-rec', 'Riya Recruiter', 'recruiter'),
  member('m-old', 'Olga Former', 'member', 'inactive'),
];

const invitation = (id: string, email: string, status: OrganizationInvitation['status'], role: OrganizationInvitation['role'] = 'recruiter'): OrganizationInvitation => ({
  id,
  organizationId: ORG,
  email,
  role,
  status,
  invitedByUserId: 'u-company-owner',
  expiresAt: '2026-12-31T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
});

interface Opts {
  role?: RoleCode;
  orgId?: string;
  members?: OrganizationMember[];
  total?: number;
  invitations?: OrganizationInvitation[];
  /** Organization detail override applied after the session (e.g. archived). */
  organization?: OrganizationDetail;
}

function setup({ role = 'COMPANY_OWNER', orgId = ORG, members = MEMBERS, total, invitations = [], organization }: Opts = {}) {
  SESSIONS[role]();
  if (organization) actAsOrganization(organization, 'owner');
  const rec = recorder();
  let invitationList = invitations;
  server.use(
    http.get(`${API}/organizations/${orgId}/members`, async ({ request }) => {
      await rec.record(request);
      return ok({ members, pagination: pagination(total ?? members.length) });
    }),
    http.put(`${API}/organizations/${orgId}/members/:memberId`, async ({ request }) => {
      await rec.record(request);
      return ok({ member: members[0] });
    }),
    http.delete(`${API}/organizations/${orgId}/members/:memberId`, async ({ request }) => {
      await rec.record(request);
      return ok({});
    }),
    http.get(`${API}/organizations/${orgId}/invitations`, async ({ request }) => {
      await rec.record(request);
      return ok({ invitations: invitationList, pagination: pagination(invitationList.length) });
    }),
    http.post(`${API}/organizations/${orgId}/invitations`, async ({ request }) => {
      const c = await rec.record(request);
      const body = c.body as { email: string; role: OrganizationInvitation['role'] };
      const created = invitation('inv-new', body.email, 'pending', body.role);
      invitationList = [created, ...invitationList];
      return ok({ invitation: created }, 201);
    }),
    http.delete(`${API}/organizations/${orgId}/invitations/:invitationId`, async ({ request }) => {
      await rec.record(request);
      return ok({ invitation: invitationList[0] });
    })
  );
  const view = renderWithProviders(<OrganizationMembersPage />, {
    path: orgPath('/members', orgId),
    route: '/organizations/:organizationId/members',
  });
  return { ...view, rec };
}

const rowOf = (text: string) => within(screen.getByRole('table')).getByText(text).closest('tr') as HTMLElement;
const cell = (text: string) => screen.findByRole('cell', { name: new RegExp(text) });

describe('OrganizationMembersPage (M06)', () => {
  it('[TC-FE-ORG-040] owner sees every member; the owner row is read-only and other rows offer only assignable roles', async () => {
    setup();
    expect(await cell('Riya Recruiter')).toBeInTheDocument();
    const ownerRow = rowOf('Cora Owner');
    expect(within(ownerRow).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(ownerRow).queryByRole('button')).not.toBeInTheDocument();
    expect(within(ownerRow).getByText('owner')).toBeInTheDocument();
    const roleSelect = within(rowOf('Riya Recruiter')).getByRole('combobox');
    const options = within(roleSelect).getAllByRole('option').map((o) => o.textContent);
    // QA-5C (approved QA-BL-014): a company offers only company roles (was Admin, Trainer, Recruiter, Member).
    expect(options).toEqual(['Admin', 'Recruiter', 'Member']);
    expect(screen.getByText('Page 1 of 1 · 3 total')).toBeInTheDocument();
  });

  it('[TC-FE-ORG-041] people are added only by email invitation: no raw user-ID form, "Invite by Email" opens the invitation form with assignable roles', async () => {
    const { user } = setup();
    await cell('Riya Recruiter');
    expect(screen.queryByLabelText(/user id/i)).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/user id/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    expect(await screen.findByText(/We'll email an invitation link/)).toBeInTheDocument();
    const roleOptions = within(screen.getByLabelText('Role')).getAllByRole('option').map((o) => o.getAttribute('value'));
    // QA-5C (approved QA-BL-014): company roles only (was admin, trainer, recruiter, member).
    expect(roleOptions).toEqual(['admin', 'recruiter', 'member']);
    expect(screen.getByLabelText('Role')).toHaveValue('member');
    expect(screen.getByRole('button', { name: 'Create Invitation' })).toBeInTheDocument();
  });

  it('[TC-FE-ORG-042] blocks an invitation with a blank email', async () => {
    const { user, rec } = setup();
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    await user.click(await screen.findByRole('button', { name: 'Create Invitation' }));
    expect(await screen.findByText('Email is required')).toBeInTheDocument();
    expect(rec.find('POST', '/invitations')).toHaveLength(0);
  });

  it('[TC-FE-ORG-043] sends the invitation with the chosen role, confirms the email was sent and refreshes the invitation list', async () => {
    const { user, rec } = setup();
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    await user.type(await screen.findByLabelText('Email'), '  newhire@qa.example.com ');
    await user.selectOptions(screen.getByLabelText('Role'), 'admin');
    await user.click(screen.getByRole('button', { name: 'Create Invitation' }));
    expect(await screen.findByText('Invitation sent')).toBeInTheDocument();
    expect(screen.getByText('newhire@qa.example.com', { selector: 'strong' })).toBeInTheDocument();
    expect(rec.find('POST', '/invitations')[0].body).toEqual({ email: 'newhire@qa.example.com', role: 'admin' });
    // form closed and the list reloaded with the new pending invitation
    expect(screen.queryByRole('button', { name: 'Create Invitation' })).not.toBeInTheDocument();
    expect(await screen.findByText('newhire@qa.example.com', { selector: 'td' })).toBeInTheDocument();
    expect(screen.queryByText(/Development mode only/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Invitation sent')).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-044] when a non-production backend returns the raw token, shows a copyable accept-invite link instead of the email notice', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(
      http.get(`${API}/organizations/${ORG}/members`, () => ok({ members: MEMBERS, pagination: pagination(3) })),
      http.get(`${API}/organizations/${ORG}/invitations`, () => ok({ invitations: [], pagination: pagination(0) })),
      http.post(`${API}/organizations/${ORG}/invitations`, () => ok({ invitation: invitation('inv-x', 'dev@qa.example.com', 'pending'), token: 'tok-dev-123' }, 201))
    );
    const { user } = renderWithProviders(<OrganizationMembersPage />, { path: orgPath('/members'), route: '/organizations/:organizationId/members' });
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    await user.type(await screen.findByLabelText('Email'), 'dev@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Create Invitation' }));
    expect(await screen.findByText('Invitation created')).toBeInTheDocument();
    const link = `${window.location.origin}/accept-invite/tok-dev-123`;
    expect(screen.getByText(link)).toBeInTheDocument();
    expect(screen.queryByText('Invitation sent')).not.toBeInTheDocument();
    await user.click(screen.getByText(link).parentElement?.querySelector('button') as HTMLButtonElement);
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(link));
  });

  it('[TC-FE-ORG-045] keeps the form open and shows the server message when the invitation is rejected', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(
      http.get(`${API}/organizations/${ORG}/members`, () => ok({ members: MEMBERS, pagination: pagination(3) })),
      http.get(`${API}/organizations/${ORG}/invitations`, () => ok({ invitations: [], pagination: pagination(0) })),
      http.post(`${API}/organizations/${ORG}/invitations`, () => fail(409, 'A pending invitation already exists for this email'))
    );
    const { user } = renderWithProviders(<OrganizationMembersPage />, { path: orgPath('/members'), route: '/organizations/:organizationId/members' });
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    await user.type(await screen.findByLabelText('Email'), 'riya@acme.qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Create Invitation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A pending invitation already exists for this email');
    expect(screen.getByLabelText('Email')).toHaveValue('riya@acme.qa.example.com');
    expect(screen.getByRole('button', { name: 'Create Invitation' })).toBeEnabled();
  });

  it('[TC-FE-ORG-046] revokes a pending invitation only after confirmation, then reloads the list', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { user, rec } = setup({ invitations: [invitation('inv-1', 'pending@qa.example.com', 'pending')] });
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: 'Invitations' }));
    await screen.findByText('pending@qa.example.com');
    await user.click(screen.getByRole('button', { name: /Revoke/ }));
    expect(confirm).toHaveBeenLastCalledWith('Revoke the invitation sent to pending@qa.example.com?');
    expect(rec.find('DELETE', '/invitations/')).toHaveLength(0);
    const listsBefore = rec.find('GET', '/invitations').length;
    await user.click(screen.getByRole('button', { name: /Revoke/ }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${ORG}/invitations/inv-1`)).toHaveLength(1));
    await waitFor(() => expect(rec.find('GET', '/invitations').length).toBe(listsBefore + 1));
  });

  it('[TC-FE-ORG-047] only pending invitations can be revoked; accepted, revoked and expired rows show their status without actions', async () => {
    const { user } = setup({
      invitations: [
        invitation('i1', 'pending@qa.example.com', 'pending'),
        invitation('i2', 'accepted@qa.example.com', 'accepted'),
        invitation('i3', 'revoked@qa.example.com', 'revoked'),
        invitation('i4', 'expired@qa.example.com', 'expired'),
      ],
    });
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: 'Invitations' }));
    await screen.findByText('accepted@qa.example.com');
    expect(within(rowOf('pending@qa.example.com')).getByRole('button', { name: /Revoke/ })).toBeInTheDocument();
    for (const [email, status] of [
      ['accepted@qa.example.com', 'accepted'],
      ['revoked@qa.example.com', 'revoked'],
      ['expired@qa.example.com', 'expired'],
    ]) {
      const row = rowOf(email);
      expect(within(row).getByText(status)).toBeInTheDocument();
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    }
  });

  it('[TC-FE-ORG-048] changing a member role sends only the new role and reloads the list', async () => {
    const { user, rec } = setup();
    await cell('Riya Recruiter');
    const before = rec.find('GET', '/members').length;
    await user.selectOptions(within(rowOf('Riya Recruiter')).getByRole('combobox'), 'admin');
    await waitFor(() => expect(rec.find('PUT', '/members/m-rec')).toHaveLength(1));
    expect(rec.find('PUT', '/members/m-rec')[0].body).toEqual({ role: 'admin' });
    await waitFor(() => expect(rec.find('GET', '/members').length).toBe(before + 1));
  });

  it('[TC-FE-ORG-049] removes an active member after confirmation and reactivates an inactive one', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user, rec } = setup();
    await cell('Riya Recruiter');
    await user.click(within(rowOf('Riya Recruiter')).getByRole('button', { name: 'Remove member' }));
    expect(confirm).toHaveBeenCalledWith('Remove Riya Recruiter from this organization?');
    await waitFor(() => expect(rec.find('DELETE', '/members/m-rec')).toHaveLength(1));
    const inactiveRow = rowOf('Olga Former');
    expect(within(inactiveRow).queryByRole('button', { name: 'Remove member' })).not.toBeInTheDocument();
    await user.click(within(inactiveRow).getByRole('button', { name: 'Reactivate member' }));
    await waitFor(() => expect(rec.find('PUT', '/members/m-old')).toHaveLength(1));
    expect(rec.find('PUT', '/members/m-old')[0].body).toEqual({ status: 'active' });
  });

  it('[TC-FE-ORG-050] cancelling the removal confirmation sends nothing; a failed role change shows the server reason', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user, rec } = setup();
    await cell('Riya Recruiter');
    await user.click(within(rowOf('Riya Recruiter')).getByRole('button', { name: 'Remove member' }));
    expect(rec.find('DELETE', '/members/')).toHaveLength(0);
    server.use(http.put(`${API}/organizations/${ORG}/members/:memberId`, () => fail(403, 'You cannot change the role of an owner')));
    await user.selectOptions(within(rowOf('Riya Recruiter')).getByRole('combobox'), 'member');
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot change the role of an owner');
  });

  it('[TC-FE-ORG-051] role and status filters are sent to the API and reset to page 1', async () => {
    const { user, rec } = setup({ total: 45 });
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.find('GET', '/members').at(-1)?.query.page).toBe('2'));
    const [roleFilter, statusFilter] = screen.getAllByRole('combobox').slice(0, 2);
    await user.selectOptions(roleFilter, 'recruiter');
    await waitFor(() => expect(rec.find('GET', '/members').at(-1)?.query).toMatchObject({ role: 'recruiter', page: '1', limit: '20' }));
    await user.selectOptions(statusFilter, 'inactive');
    await waitFor(() => expect(rec.find('GET', '/members').at(-1)?.query).toMatchObject({ role: 'recruiter', status: 'inactive', page: '1' }));
    expect(within(roleFilter).getAllByRole('option').map((o) => o.textContent)).toEqual(['All roles', 'Owner', 'Admin', 'Trainer', 'Recruiter', 'Member']);
  });

  it('[TC-FE-ORG-052] paginates 45 members in pages of 20 with Previous/Next disabled at the edges', async () => {
    const { user, rec } = setup({ total: 45 });
    expect(await screen.findByText('Page 1 of 3 · 45 total')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await user.click(await screen.findByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Page 3 of 3 · 45 total')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(rec.find('GET', '/members').map((c) => c.query.page)).toEqual(['1', '2', '3']);
  });

  it('[TC-FE-ORG-053] shows a retryable error when the member list fails, and an empty state when no member matches', async () => {
    SESSIONS.COMPANY_OWNER();
    let attempt = 0;
    server.use(
      http.get(`${API}/organizations/${ORG}/members`, () => {
        attempt += 1;
        return attempt === 1 ? fail(500, 'Database unavailable') : ok({ members: [], pagination: pagination(0) });
      })
    );
    const { user } = renderWithProviders(<OrganizationMembersPage />, { path: orgPath('/members'), route: '/organizations/:organizationId/members' });
    expect(await screen.findByText("Couldn't load members")).toBeInTheDocument();
    expect(screen.getByText('Database unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('No members match these filters.')).toBeInTheDocument();
    expect(screen.queryByText(/Page 1 of/)).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-054] COMPANY_ADMIN has the same member-management controls as the owner (members:manage)', async () => {
    setup({ role: 'COMPANY_ADMIN' });
    await cell('Riya Recruiter');
    expect(screen.getByRole('button', { name: /Invite by Email/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Invitations' })).toBeInTheDocument();
    expect(within(rowOf('Riya Recruiter')).getByRole('button', { name: 'Remove member' })).toBeInTheDocument();
  });

  it('[TC-FE-ORG-055] RECRUITER (members:view without members:manage) sees a read-only list and never loads invitations', async () => {
    const { rec } = setup({ role: 'RECRUITER' });
    await cell('Riya Recruiter');
    expect(screen.queryByRole('button', { name: /Invite by Email/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invitations' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove member' })).not.toBeInTheDocument();
    expect(within(rowOf('Riya Recruiter')).queryByRole('combobox')).not.toBeInTheDocument();
    expect(rec.find('GET', '/invitations')).toHaveLength(0);
  });

  it('[TC-FE-ORG-056] ORG_MEMBER (no members:view) gets "No access" and the member list is never requested', async () => {
    const { rec } = setup({ role: 'ORG_MEMBER' });
    expect(await screen.findByText('No access')).toBeInTheDocument();
    expect(screen.getByText("You don't have permission to view members of this organization.")).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-057] an archived organization is read-only: no invite, role change, remove or revoke controls', async () => {
    setup({ organization: { ...COMPANY, status: 'archived' }, invitations: [invitation('i1', 'pending@qa.example.com', 'pending')] });
    await cell('Riya Recruiter');
    expect(screen.queryByRole('button', { name: /Invite by Email/ })).not.toBeInTheDocument();
    expect(within(rowOf('Riya Recruiter')).queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove member' })).not.toBeInTheDocument();
    // QA-5 (QA-BL-312): the real backend refuses the invitation list itself on an archived organization (it needs
    // members:manage, a write permission, so it answers 409), so the Invitations tab is no longer offered and the
    // list is never requested; this mock used to serve invitations the backend never returns.
    expect(screen.queryByRole('button', { name: 'Invitations' })).not.toBeInTheDocument();
    expect(screen.queryByText('pending@qa.example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Invite by Email/ })).not.toBeInTheDocument();
  });

  it.each([
    ['TC-QA5B-INST-030', 'archived', 'INSTITUTE_OWNER', INST, INSTITUTE],
    ['TC-QA5B-INST-031', 'suspended', 'INSTITUTE_OWNER', INST, INSTITUTE],
    ['TC-QA5B-INST-032', 'suspended', 'COMPANY_OWNER', ORG, COMPANY],
  ] as const)('[%s] QA-BL-362: a %s organization (%s) shows the shared read-only notice on the Members page', async (_id, status, role, orgId, base) => {
    setup({ role, orgId, members: [member('t1', 'Tara Trainer', 'trainer')], organization: { ...base, status } });
    expect(await cell('Tara Trainer')).toBeInTheDocument();
    const notice = screen.getByTestId('organization-read-only-notice');
    expect(notice).toHaveTextContent(`This organization is ${status}. Members remain viewable, but inviting, changing roles or removing members is disabled.`);
    expect(screen.queryByRole('button', { name: /Invite by Email/ })).not.toBeInTheDocument();
  });

  it('[TC-QA5B-INST-033] QA-BL-362: an active organization shows no read-only notice on the Members page', async () => {
    setup({ role: 'INSTITUTE_OWNER', orgId: INST, members: [member('t1', 'Tara Trainer', 'trainer')] });
    expect(await cell('Tara Trainer')).toBeInTheDocument();
    expect(screen.queryByTestId('organization-read-only-notice')).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-058] the shared members page works for an institute: INSTITUTE_OWNER can manage, TRAINER is read-only', async () => {
    setup({ role: 'INSTITUTE_OWNER', orgId: INST, members: [member('t1', 'Tara Trainer', 'trainer')] });
    expect(await cell('Tara Trainer')).toBeInTheDocument();
    expect(screen.getByText(`Manage who has access to ${INSTITUTE.name}.`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Invite by Email/ })).toBeInTheDocument();
  });

  it('[TC-FE-ORG-059] TRAINER in an institute sees members but cannot invite or change roles', async () => {
    setup({ role: 'TRAINER', orgId: INST, members: [member('t1', 'Tara Trainer', 'trainer')] });
    expect(await cell('Tara Trainer')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Invite by Email/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove member' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-060] shows a retryable invitations error and an empty invitations state', async () => {
    SESSIONS.COMPANY_OWNER();
    let attempt = 0;
    server.use(
      http.get(`${API}/organizations/${ORG}/members`, () => ok({ members: MEMBERS, pagination: pagination(3) })),
      http.get(`${API}/organizations/${ORG}/invitations`, () => {
        attempt += 1;
        return attempt === 1 ? fail(503, 'Service temporarily unavailable') : ok({ invitations: [], pagination: pagination(0) });
      })
    );
    const { user } = renderWithProviders(<OrganizationMembersPage />, { path: orgPath('/members'), route: '/organizations/:organizationId/members' });
    await cell('Riya Recruiter');
    await user.click(screen.getByRole('button', { name: 'Invitations' }));
    expect(await screen.findByText("Couldn't load invitations")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('No invitations yet.')).toBeInTheDocument();
  });

});

describe('QA-5C membership rules on the Members page', () => {
  const WITH_ADMINS = [
    member('m-owner', 'Cora Owner', 'owner'),
    member('m-adm', 'Ada Admin', 'admin'),
    member('m-rec', 'Riya Recruiter', 'recruiter'),
  ];

  it('[TC-QA5C-MEM-030] QA-BL-008: an admin sees another admin row read-only (no role select, no remove) with an owner-only hint, and cannot offer the admin role', async () => {
    setup({ role: 'COMPANY_ADMIN', members: WITH_ADMINS });
    await cell('Ada Admin');
    const adminRow = rowOf('Ada Admin');
    expect(within(adminRow).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(adminRow).queryByRole('button')).not.toBeInTheDocument();
    expect(within(adminRow).getByText('Only the owner can change an admin')).toBeInTheDocument();
    const options = within(within(rowOf('Riya Recruiter')).getByRole('combobox')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Recruiter', 'Member']);
    expect(within(rowOf('Riya Recruiter')).getByRole('button', { name: 'Remove member' })).toBeInTheDocument();
  });

  it('[TC-QA5C-MEM-031] QA-BL-008: the owner can change and remove an admin and assign the admin role (invite form included)', async () => {
    const { user } = setup({ members: WITH_ADMINS });
    await cell('Ada Admin');
    const adminRow = rowOf('Ada Admin');
    expect(within(adminRow).getByRole('combobox')).toHaveValue('admin');
    expect(within(adminRow).getByRole('button', { name: 'Remove member' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    const roleOptions = within(await screen.findByLabelText('Role')).getAllByRole('option').map((o) => o.getAttribute('value'));
    expect(roleOptions).toContain('admin');
  });

  it('[TC-QA5C-MEM-032] QA-BL-008: an admin invite form never offers admin; an admin can still step down or leave from their own row', async () => {
    const own = { ...member('m-self', 'Self Admin', 'admin'), user: { id: 'u-company-owner', name: 'Self Admin', email: 'owner@acme.qa.example.com' } };
    const { user } = setup({ role: 'COMPANY_ADMIN', members: [member('m-owner', 'Cora Owner', 'owner'), own] });
    await cell('Self Admin');
    expect(within(rowOf('Self Admin')).getByRole('combobox')).toBeInTheDocument();
    expect(within(rowOf('Self Admin')).getByRole('button', { name: 'Remove member' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Invite by Email/ }));
    const roleOptions = within(await screen.findByLabelText('Role')).getAllByRole('option').map((o) => o.getAttribute('value'));
    expect(roleOptions).toEqual(['recruiter', 'member']);
  });

  it('[TC-QA5C-MEM-033] QA-BL-014: an institute offers admin, trainer and member; an older mismatched row keeps showing its role as a disabled option', async () => {
    setup({ role: 'INSTITUTE_OWNER', orgId: INST, members: [member('t1', 'Tara Trainer', 'trainer'), member('r1', 'Rex Legacy', 'recruiter')] });
    await cell('Tara Trainer');
    const options = within(within(rowOf('Tara Trainer')).getByRole('combobox')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Admin', 'Trainer', 'Member']);
    const legacySelect = within(rowOf('Rex Legacy')).getByRole('combobox');
    expect(legacySelect).toHaveValue('recruiter');
    const legacy = within(legacySelect).getByRole('option', { name: 'Recruiter' }) as HTMLOptionElement;
    expect(legacy.disabled).toBe(true);
  });

  it('[TC-QA5C-MEM-034] the server refusal message (OWNER_REQUIRED_FOR_ADMIN_CHANGE / ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE) is shown on a failed change', async () => {
    const { user } = setup({ role: 'COMPANY_ADMIN', members: WITH_ADMINS });
    await cell('Riya Recruiter');
    server.use(
      http.put(`${API}/organizations/${ORG}/members/:memberId`, () =>
        fail(403, 'Only the organization owner can grant the admin role or change, deactivate or remove an admin.')
      )
    );
    await user.selectOptions(within(rowOf('Riya Recruiter')).getByRole('combobox'), 'member');
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the organization owner can grant the admin role');
  });
});
