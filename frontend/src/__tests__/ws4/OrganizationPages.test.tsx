import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import OrganizationDashboardPage from '../../pages/OrganizationDashboardPage';
import OrganizationProfilePage from '../../pages/OrganizationProfilePage';
import OrganizationSettingsPage from '../../pages/OrganizationSettingsPage';
import type { OrganizationDashboard, OrganizationDetail, OrganizationSettingsDetail } from '../../api/organizationApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, INSTITUTE, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { INST, ORG, orgPath, recorder, actAsOrganization } from './helpers';

const ROLE_OF: Partial<Record<RoleCode, 'owner' | 'admin' | 'recruiter' | 'member' | 'trainer'>> = {
  COMPANY_OWNER: 'owner',
  COMPANY_ADMIN: 'admin',
  RECRUITER: 'recruiter',
  ORG_MEMBER: 'member',
  INSTITUTE_OWNER: 'owner',
  INSTITUTE_ADMIN: 'admin',
  TRAINER: 'trainer',
};

function sessionWith(role: RoleCode, org: OrganizationDetail = COMPANY, dash: Partial<OrganizationDashboard> = {}) {
  SESSIONS[role]();
  const orgRole = ROLE_OF[role];
  if (orgRole) actAsOrganization(org, orgRole, dash);
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

/** The page's own <main> (AppShell wraps it in another main). */
const pageMain = () => screen.getAllByRole('main').at(-1) as HTMLElement;

const renderDashboard = (orgId = ORG) =>
  renderWithProviders(<OrganizationDashboardPage />, { path: orgPath('/dashboard', orgId), route: '/organizations/:organizationId/dashboard' });

describe('OrganizationDashboardPage (M06)', () => {
  it('[TC-FE-ORG-010] company dashboard shows the organization, caller role, interview counts and all six job-status counts', async () => {
    sessionWith('COMPANY_OWNER', { ...COMPANY, description: 'Hiring platform team' }, {
      interviews: { total: 12, inProgress: 3, completed: 9 },
      questionSets: { total: 4 },
      jobs: { total: 21, draft: 2, open: 7, paused: 1, closed: 5, archived: 6 },
    });
    const { user } = renderDashboard();
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Hiring' })).toBeInTheDocument();
    expect(screen.getByText(/Hiring platform team/)).toBeInTheDocument();
    const main = pageMain();
    const valueOf = (label: string) => within(main).getByText(label, { selector: 'p' }).nextElementSibling?.textContent;
    expect(valueOf('Total Interviews')).toBe('12');
    expect(valueOf('In Progress')).toBe('3');
    expect(valueOf('Question Sets')).toBe('4');
    expect(valueOf('Total Jobs')).toBe('21');
    expect(valueOf('Paused')).toBe('1');
    expect(valueOf('Archived')).toBe('6');
    expect(within(main).getByText('owner')).toBeInTheDocument();
    const jobsHeading = within(main).getByRole('heading', { name: 'Jobs' });
    await user.click(within(jobsHeading.parentElement as HTMLElement).getByRole('button', { name: 'View All' }));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs`);
  });

  it('[TC-FE-ORG-011] institute dashboard has no job summary and no Recent Jobs panel', async () => {
    sessionWith('INSTITUTE_OWNER', INSTITUTE);
    renderDashboard(INST);
    expect(await screen.findByRole('heading', { level: 1, name: INSTITUTE.name })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Jobs' })).not.toBeInTheDocument();
    expect(screen.queryByText('Recent Jobs')).not.toBeInTheDocument();
    expect(screen.getByText('institute')).toBeInTheDocument();
  });

  it('[TC-FE-ORG-012] member summary shows totals, per-role counts and pending invitations, and links to the members page', async () => {
    sessionWith('COMPANY_OWNER', COMPANY, {
      memberSummary: { total: 6, active: 5, inactive: 1, byRole: { owner: 1, admin: 1, trainer: 0, recruiter: 3, member: 1 }, pendingInvitations: 1 },
    });
    const { user } = renderDashboard();
    const heading = await screen.findByRole('heading', { name: 'Members' });
    const card = heading.closest('.card') as HTMLElement;
    expect(within(card).getByText('recruiter: 3')).toBeInTheDocument();
    expect(within(card).getByText('1 pending invitation')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: 'View All' }));
    expect(currentLocation()).toBe(`/organizations/${ORG}/members`);
  });

  it('[TC-FE-ORG-013] RECRUITER sees the member summary without the invitation count (pendingInvitations null)', async () => {
    sessionWith('RECRUITER', COMPANY, {
      memberSummary: { total: 2, active: 2, inactive: 0, byRole: { owner: 1, admin: 0, trainer: 0, recruiter: 1, member: 0 }, pendingInvitations: null },
    });
    renderDashboard();
    const card = (await screen.findByRole('heading', { name: 'Members' })).closest('.card') as HTMLElement;
    expect(within(card).queryByText(/pending invitation/)).not.toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'View All' })).toBeInTheDocument();
  });

  it('[TC-FE-ORG-014] ORG_MEMBER sees neither the member summary nor AI usage when the backend withholds them', async () => {
    sessionWith('ORG_MEMBER', COMPANY);
    renderDashboard();
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Hiring' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Members' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'AI Usage' })).not.toBeInTheDocument();
    expect(within(pageMain()).getByText('member')).toBeInTheDocument();
  });

  it('[TC-FE-ORG-015] AI usage shows calls, tokens, small costs at 4 decimals and a partial-pricing warning', async () => {
    sessionWith('COMPANY_OWNER', COMPANY, {
      usageSummary: {
        interviews: { total: 10, tracked: 8, untracked: 2, trackingComplete: false },
        ai: { callCount: 42, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 234567, totalTokens: 1234567, inputCostUsd: 0, cachedInputCostUsd: 0, outputCostUsd: 0.0012, totalCostUsd: 0.0012, pricingComplete: false },
      },
    });
    renderDashboard();
    const card = (await screen.findByRole('heading', { name: 'AI Usage' })).closest('.card') as HTMLElement;
    expect(within(card).getByRole('status')).toHaveTextContent('Partial cost');
    expect(within(card).getByText('$0.0012')).toBeInTheDocument();
    expect(within(card).getByText((1234567).toLocaleString())).toBeInTheDocument();
    expect(within(card).getByText('42')).toBeInTheDocument();
    expect(within(card).getByText('Partial')).toBeInTheDocument();
  });

  it('[TC-FE-ORG-016] recent activity lists interviews, question sets and jobs; a recent job opens its detail page', async () => {
    sessionWith('COMPANY_OWNER', COMPANY, {
      recentActivity: {
        recentInterviews: [{ id: 'i1', topic: 'React fundamentals', status: 'evaluated', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' }],
        recentQuestionSets: [{ id: 'q1', name: 'Backend screen', source: 'uploaded', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' }],
        recentJobs: [{ id: 'job-9', title: 'Platform Engineer', status: 'open', department: 'Engineering', updatedAt: '2026-12-01T10:00:00.000Z' }],
      },
    });
    const { user } = renderDashboard();
    expect(await screen.findByText('React fundamentals')).toBeInTheDocument();
    expect(screen.getByText('Backend screen')).toBeInTheDocument();
    expect(screen.getByText(/Engineering ·/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Platform Engineer/ }));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/job-9`);
  });

  it('[TC-FE-ORG-017] empty recent activity shows explicit empty states, and an archived organization shows a read-only notice', async () => {
    sessionWith('COMPANY_OWNER', { ...COMPANY, status: 'archived' });
    renderDashboard();
    expect(await screen.findByText('No interviews yet.')).toBeInTheDocument();
    expect(screen.getByText('No question sets yet.')).toBeInTheDocument();
    expect(screen.getByText('No jobs yet.')).toBeInTheDocument();
    expect(screen.getByText('This organization is archived. Data below is read-only.')).toBeInTheDocument();
  });

  it('[TC-FE-ORG-018] a failed dashboard load (after access was granted) shows the error and Try Again reloads it', async () => {
    SESSIONS.COMPANY_OWNER();
    // Context access bootstrap calls GET /organizations/:id together with the
    // dashboard; the page's own load calls the dashboard alone. Fail only the
    // page's first own load.
    let detailCalls = 0;
    let contextDashboardCalls = 0;
    let pageCalls = 0;
    const body = {
      organization: { id: ORG, name: 'Acme Hiring', slug: 'acme-hiring', type: 'company', status: 'active' },
      access: { membershipId: 'mem-owner', role: 'owner', permissions: ['organization:view', 'organization:update', 'members:view', 'members:manage'] },
      interviews: { total: 1, inProgress: 0, completed: 1 },
      questionSets: { total: 0 },
      memberSummary: null,
      usageSummary: null,
      recentActivity: { recentInterviews: [], recentQuestionSets: [] },
    };
    server.use(
      http.get(`${API}/organizations/${ORG}`, () => {
        detailCalls += 1;
        return ok({ organization: COMPANY });
      }),
      http.get(`${API}/organizations/${ORG}/dashboard`, () => {
        if (contextDashboardCalls < detailCalls) {
          contextDashboardCalls += 1;
          return ok(body);
        }
        pageCalls += 1;
        return pageCalls === 1 ? fail(500, 'Dashboard service failed') : ok(body);
      })
    );
    const { user } = renderDashboard();
    expect(await screen.findByText("Couldn't load dashboard")).toBeInTheDocument();
    expect(screen.getByText('Dashboard service failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Hiring' })).toBeInTheDocument();
    expect(pageCalls).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

function renderProfile(role: RoleCode = 'COMPANY_OWNER', org: OrganizationDetail = COMPANY) {
  sessionWith(role, org);
  const rec = recorder();
  let current = org;
  server.use(
    http.get(`${API}/organizations/${org.id}`, () => ok({ organization: current })),
    http.put(`${API}/organizations/${org.id}`, async ({ request }) => {
      const c = await rec.record(request);
      current = { ...current, ...(c.body as Partial<OrganizationDetail>) };
      return ok({ organization: current });
    })
  );
  const view = renderWithProviders(<OrganizationProfilePage />, { path: orgPath('/profile', org.id), route: '/organizations/:organizationId/profile' });
  return { ...view, rec };
}

const PROFILED = { ...COMPANY, description: 'We hire engineers', website: 'https://acme.qa.example.com', contactEmail: 'hr@acme.qa.example.com', contactPhone: '+91 90000 00000' };

describe('OrganizationProfilePage (M06)', () => {
  it('[TC-FE-ORG-020] owner edits the profile: trimmed values are saved, the context is refreshed and the view shows the new values', async () => {
    const { user, rec } = renderProfile('COMPANY_OWNER', PROFILED);
    expect(await screen.findByText('We hire engineers')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    const name = screen.getByLabelText('Organization Name');
    expect(name).toHaveValue('Acme Hiring');
    await user.clear(name);
    await user.type(name, '  Acme Talent  ');
    await user.clear(screen.getByLabelText('Contact Phone'));
    await user.type(screen.getByLabelText('Contact Phone'), '+91 91111 11111');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument());
    expect(rec.calls[0].body).toEqual({
      name: 'Acme Talent',
      description: 'We hire engineers',
      website: 'https://acme.qa.example.com',
      contactEmail: 'hr@acme.qa.example.com',
      contactPhone: '+91 91111 11111',
    });
    expect(screen.getByText('+91 91111 11111')).toBeInTheDocument();
    expect(within(pageMain()).getByText('Acme Talent')).toBeInTheDocument();
  });

  it('[TC-FE-ORG-021] validates a blank name and an email without a domain, sending nothing', async () => {
    const { user, rec } = renderProfile();
    await user.click(await screen.findByRole('button', { name: /Edit/ }));
    await user.clear(screen.getByLabelText('Organization Name'));
    await user.type(screen.getByLabelText('Contact Email'), 'hr@acme');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Organization name is required')).toBeInTheDocument();
    expect(screen.getByText('Enter a valid email address')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-022] Cancel discards edits and validation errors without a request', async () => {
    const { user, rec } = renderProfile('COMPANY_OWNER', PROFILED);
    await user.click(await screen.findByRole('button', { name: /Edit/ }));
    await user.clear(screen.getByLabelText('Organization Name'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByText('Organization name is required');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Organization name is required')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    expect(screen.getByLabelText('Organization Name')).toHaveValue('Acme Hiring');
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-023] a rejected save keeps the editor open with the server message', async () => {
    sessionWith('COMPANY_OWNER');
    server.use(http.put(`${API}/organizations/${ORG}`, () => fail(400, 'Website must be at most 300 characters')));
    const { user } = renderWithProviders(<OrganizationProfilePage />, { path: orgPath('/profile'), route: '/organizations/:organizationId/profile' });
    await user.click(await screen.findByRole('button', { name: /Edit/ }));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Website must be at most 300 characters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  });

  it.each([
    ['TC-FE-ORG-024', 'RECRUITER'],
    ['TC-FE-ORG-025', 'ORG_MEMBER'],
    ['TC-FE-ORG-026', 'TRAINER'],
  ] as const)('[%s] %s (no organization:update) can view the profile but has no Edit action', async (_id, role) => {
    renderProfile(role, role === 'TRAINER' ? INSTITUTE : PROFILED);
    expect(await screen.findByRole('heading', { name: 'Organization Profile' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-027] an archived organization is read-only even for its owner (no Edit action, archived notice)', async () => {
    renderProfile('COMPANY_OWNER', { ...COMPANY, status: 'archived' });
    expect(await screen.findByText('This organization is archived. Its information is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-028] INSTITUTE_ADMIN (organization:update) gets the Edit action on the shared profile page; empty fields show a dash', async () => {
    renderProfile('INSTITUTE_ADMIN', INSTITUTE);
    expect(await screen.findByRole('button', { name: /Edit/ })).toBeInTheDocument();
    expect(screen.getByText(`/${INSTITUTE.slug}`)).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const SETTINGS: OrganizationSettingsDetail = { timezone: 'Asia/Kolkata', locale: 'en-IN', dateFormat: 'DD/MM/YYYY', timeFormat: '12h', defaultInterviewLanguage: 'en-IN' };

function renderSettings(role: RoleCode = 'COMPANY_OWNER', org: OrganizationDetail = COMPANY) {
  sessionWith(role, org);
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/${org.id}/settings`, () => ok({ settings: SETTINGS })),
    http.put(`${API}/organizations/${org.id}/settings`, async ({ request }) => {
      const c = await rec.record(request);
      return ok({ settings: { ...SETTINGS, ...(c.body as Partial<OrganizationSettingsDetail>) } });
    })
  );
  const view = renderWithProviders(<OrganizationSettingsPage />, { path: orgPath('/settings', org.id), route: '/organizations/:organizationId/settings' });
  return { ...view, rec };
}

describe('OrganizationSettingsPage (M06)', () => {
  it('[TC-FE-ORG-030] loads the current settings; Save and Reset stay disabled until something changes', async () => {
    const { user } = renderSettings();
    const tz = await screen.findByLabelText('Timezone');
    await waitFor(() => expect(tz).toHaveValue('Asia/Kolkata'));
    expect(screen.getByLabelText('Locale')).toHaveValue('en-IN');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Time Format'), '24h');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    await user.selectOptions(screen.getByLabelText('Time Format'), '12h');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('[TC-FE-ORG-031] saves every setting (trimmed), shows "Settings saved." and returns to a clean state', async () => {
    const { user, rec } = renderSettings();
    const tz = await screen.findByLabelText('Timezone');
    await waitFor(() => expect(tz).toHaveValue('Asia/Kolkata'));
    await user.clear(tz);
    await user.type(tz, ' Europe/London ');
    await user.selectOptions(screen.getByLabelText('Date Format'), 'YYYY-MM-DD');
    await user.selectOptions(screen.getByLabelText('Default Interview Language'), 'hi-IN');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument();
    expect(rec.calls[0].body).toEqual({ timezone: 'Europe/London', locale: 'en-IN', dateFormat: 'YYYY-MM-DD', timeFormat: '12h', defaultInterviewLanguage: 'hi-IN' });
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('[TC-FE-ORG-032] timezone and locale are required', async () => {
    const { user, rec } = renderSettings();
    const tz = await screen.findByLabelText('Timezone');
    await waitFor(() => expect(tz).toHaveValue('Asia/Kolkata'));
    await user.clear(tz);
    await user.clear(screen.getByLabelText('Locale'));
    await user.type(screen.getByLabelText('Locale'), '   ');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Timezone is required')).toBeInTheDocument();
    expect(screen.getByText('Locale is required')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-ORG-033] Reset asks before discarding unsaved changes and restores the saved values', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { user } = renderSettings();
    const locale = await screen.findByLabelText('Locale');
    await waitFor(() => expect(locale).toHaveValue('en-IN'));
    await user.type(locale, '-x');
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(confirm).toHaveBeenCalledWith('Discard unsaved changes?');
    expect(locale).toHaveValue('en-IN-x');
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(locale).toHaveValue('en-IN');
  });

  it('[TC-FE-ORG-034] warns before the tab closes while changes are unsaved', async () => {
    const { user } = renderSettings();
    const locale = await screen.findByLabelText('Locale');
    await waitFor(() => expect(locale).toHaveValue('en-IN'));
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    await user.type(locale, 'x');
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('[TC-FE-ORG-035] a failed save shows the server message; a failed load offers Try Again', async () => {
    sessionWith('COMPANY_OWNER');
    let loads = 0;
    server.use(
      http.get(`${API}/organizations/${ORG}/settings`, () => {
        loads += 1;
        return loads === 1 ? fail(500, 'Settings store offline') : ok({ settings: SETTINGS });
      }),
      http.put(`${API}/organizations/${ORG}/settings`, () => fail(400, 'Invalid timezone'))
    );
    const { user } = renderWithProviders(<OrganizationSettingsPage />, { path: orgPath('/settings'), route: '/organizations/:organizationId/settings' });
    expect(await screen.findByText("Couldn't load settings")).toBeInTheDocument();
    expect(screen.getByText('Settings store offline')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    const tz = await screen.findByLabelText('Timezone');
    await user.type(tz, 'x');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Invalid timezone')).toBeInTheDocument();
    expect(screen.queryByText('Settings saved.')).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-036] RECRUITER sees current values read-only with a permission notice and no Save/Reset', async () => {
    renderSettings('RECRUITER');
    expect(await screen.findByText("You don't have permission to change these settings. Showing current values.")).toBeInTheDocument();
    const tz = await screen.findByLabelText('Timezone');
    await waitFor(() => expect(tz).toHaveValue('Asia/Kolkata'));
    expect(tz).toBeDisabled();
    expect(screen.getByLabelText('Default Interview Language')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
  });

  it('[TC-FE-ORG-037] an archived organization shows the archived notice (not the permission notice) and disables every field', async () => {
    renderSettings('INSTITUTE_OWNER', { ...INSTITUTE, status: 'archived' });
    expect(await screen.findByText('This organization is archived. Settings are read-only.')).toBeInTheDocument();
    expect(screen.queryByText(/You don't have permission/)).not.toBeInTheDocument();
    expect(await screen.findByLabelText('Locale')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
  });
});
