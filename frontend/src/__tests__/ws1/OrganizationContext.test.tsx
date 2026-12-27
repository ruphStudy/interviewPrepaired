/**
 * OrganizationContext (active organization, access, participant portals) and
 * the OrganizationSwitcher, through the real providers.
 */
import { describe, expect, it, onTestFinished } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { Route } from 'react-router-dom';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import OrganizationDashboardPage from '../../pages/OrganizationDashboardPage';
import { useOrganization } from '../../contexts/OrganizationContext';
import { API, COMPANY, fail, guestSession, INSTITUTE, makeOrganization, ok, server, signedInSession, USERS } from '../../test/fakeBackend';
import { currentLocation, renderWithProviders } from '../../test/render';
import { OrgProbe } from './Probes';
import { deferred, navSections, settle, sidebarNav } from './helpers';

const SECOND_COMPANY = makeOrganization('company', { id: 'org-company-2', name: 'Beta Builders', slug: 'beta-builders' });

const orgValue = (name: 'active' | 'role' | 'count' | 'error' | 'loading' | 'student' | 'candidate' | 'permissions') =>
  screen.getByTestId(`org-${name}`).textContent;

function renderProbe() {
  let current: ReturnType<typeof useOrganization> | null = null;
  const utils = renderWithProviders(
    <OrgProbe
      onOrg={(v) => {
        current = v;
      }}
    />
  );
  const org = () => {
    if (!current) throw new Error('not rendered');
    return current;
  };
  return { ...utils, org };
}

const renderShell = (path = '/profile') =>
  renderWithProviders(
    <AuthenticatedLayout>
      <p>Page body</p>
    </AuthenticatedLayout>,
    { path }
  );

/** Opens the organization switcher in the visible sidebar. */
async function openSwitcher(user: ReturnType<typeof renderShell>['user'], currentLabel: string) {
  const sidebar = sidebarNav().parentElement as HTMLElement;
  const trigger = await within(sidebar).findByRole('button', { name: currentLabel });
  await waitFor(() => expect(trigger).toBeEnabled());
  await user.click(trigger);
  return sidebar;
}

describe('OrganizationContext', () => {
  it('[TC-FE-NAV-060] the first accessible organization becomes active with its role and permissions, and is remembered', async () => {
    signedInSession({ user: USERS.recruiter, memberships: [{ organization: COMPANY, role: 'recruiter' }] });
    localStorage.removeItem('activeOrganizationId');
    renderProbe();
    await waitFor(() => expect(orgValue('active')).toBe('org-company'));
    expect(orgValue('role')).toBe('recruiter');
    expect(orgValue('permissions')).toContain('candidates:view');
    expect(orgValue('permissions')).not.toContain('members:manage');
    expect(localStorage.getItem('activeOrganizationId')).toBe('org-company');
  });

  it('[TC-FE-NAV-062] a stored activeOrganizationId the user can no longer access is ignored (first accessible org is used instead)', async () => {
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] });
    localStorage.setItem('activeOrganizationId', 'org-removed');
    const requested: string[] = [];
    server.use(
      http.get(`${API}/organizations/:organizationId/dashboard`, ({ params }) => {
        requested.push(String(params.organizationId));
        return params.organizationId === 'org-company'
          ? ok({ organization: COMPANY, access: { membershipId: 'm-1', role: 'owner', permissions: ['organization:view'] } })
          : fail(403, 'You do not have access to this organization');
      })
    );
    renderProbe();
    await waitFor(() => expect(orgValue('active')).toBe('org-company'));
    expect(localStorage.getItem('activeOrganizationId')).toBe('org-company');
    // The inaccessible id is never even requested.
    expect(requested).not.toContain('org-removed');
  });

  it('[TC-FE-NAV-063] a user with no organizations is in Personal mode and any stale stored id is cleared', async () => {
    signedInSession({ user: USERS.individual });
    localStorage.setItem('activeOrganizationId', 'org-stale');
    renderProbe();
    await waitFor(() => expect(orgValue('loading')).toBe('false'));
    await settle();
    expect(orgValue('active')).toBe('personal');
    expect(orgValue('role')).toBe('none');
    expect(localStorage.getItem('activeOrganizationId')).toBeNull();
  });

  it('[TC-FE-NAV-064] if the active organization\'s access check fails (e.g. archived/removed), the app falls back to Personal with an error', async () => {
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] });
    server.use(http.get(`${API}/organizations/:organizationId/dashboard`, () => fail(403, 'You do not have access to this organization')));
    renderProbe();
    await waitFor(() => expect(orgValue('error')).toBe('You do not have access to this organization'));
    expect(orgValue('active')).toBe('personal');
    expect(orgValue('permissions')).toBe('');
    expect(localStorage.getItem('activeOrganizationId')).toBeNull();
  });

  it('[TC-FE-NAV-065] a failing organization list reports an error but does not block the shell', async () => {
    signedInSession({ user: USERS.individual });
    server.use(http.get(`${API}/organizations`, () => fail(500, 'Failed to load organizations')));
    renderShell();
    await screen.findByRole('navigation');
    await waitFor(() => expect(navSections()).toEqual(['Account']));
    expect(screen.getByText('Page body')).toBeInTheDocument();
  });

  it('[TC-FE-NAV-066] a signed-out visitor never triggers organization or portal requests', async () => {
    guestSession();
    const calls: string[] = [];
    server.use(
      http.get(`${API}/organizations`, () => {
        calls.push('organizations');
        return ok({ organizations: [] });
      }),
      http.get(`${API}/student-portal/dashboard`, () => {
        calls.push('student');
        return ok({ dashboards: [] });
      }),
      http.get(`${API}/candidate-portal/dashboard`, () => {
        calls.push('candidate');
        return ok({ dashboards: [] });
      })
    );
    renderProbe();
    await settle(80);
    expect(orgValue('active')).toBe('personal');
    expect(calls).toEqual([]);
  });

  it('[TC-FE-NAV-067] student and candidate participant flags come from the portal dashboards', async () => {
    signedInSession({ user: USERS.student, studentOf: [INSTITUTE], candidateOf: [] });
    renderProbe();
    await waitFor(() => expect(orgValue('student')).toBe('true'));
    expect(orgValue('candidate')).toBe('false');
  });

  it('[TC-FE-NAV-068] hasPermission reflects the active role (owner can manage members, member cannot view them)', async () => {
    signedInSession({ user: USERS.member, memberships: [{ organization: COMPANY, role: 'member' }] });
    const { org } = renderProbe();
    await waitFor(() => expect(orgValue('role')).toBe('member'));
    expect(org().hasPermission('organization:view')).toBe(true);
    expect(org().hasPermission('members:view')).toBe(false);
    expect(org().hasPermission('question-sets:view')).toBe(false);
  });

  it('[TC-FE-NAV-069] refreshOrganizations picks up a newly joined organization without a reload', async () => {
    let memberships = [COMPANY];
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] });
    server.use(
      http.get(`${API}/organizations`, () =>
        ok({ organizations: memberships, pagination: { page: 1, limit: 100, total: memberships.length, pages: 1 } })
      )
    );
    const { org } = renderProbe();
    await waitFor(() => expect(orgValue('count')).toBe('1'));
    memberships = [COMPANY, SECOND_COMPANY];
    await act(() => org().refreshOrganizations());
    expect(orgValue('count')).toBe('2');
  });

  it('[TC-FE-NAV-070] logging out resets organization state to Personal', async () => {
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] });
    const { user } = renderShell('/profile');
    await waitFor(() => expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']));
    // Sign out through the header menu.
    const banner = screen.getByRole('banner');
    await user.click(within(banner).getByRole('button', { name: /Cora Owner/ }));
    await user.click(within(banner).getByRole('button', { name: 'Logout' }));
    await waitFor(() => expect(localStorage.getItem('activeOrganizationId')).toBeNull());
    await waitFor(() => expect(navSections()).toEqual(['Account']));
  });
});

describe('OrganizationSwitcher', () => {
  const twoOrgs = () =>
    signedInSession({
      user: USERS.companyOwner,
      memberships: [
        { organization: COMPANY, role: 'owner' },
        { organization: INSTITUTE, role: 'trainer' },
      ],
      activeOrganizationId: COMPANY.id,
    });

  it('[TC-FE-NAV-071] lists Personal, every accessible organization (current one checked) and Create Organization', async () => {
    twoOrgs();
    const { user } = renderShell();
    await waitFor(() => expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']));
    const sidebar = await openSwitcher(user, 'Acme Hiring');
    const options = within(sidebar)
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(options).toEqual(expect.arrayContaining(['Personal', 'Acme Hiring', 'Sunrise Institute', 'Create Organization']));
  });

  it('[TC-FE-NAV-072] switching to another organization loads its access, navigates to its dashboard and swaps the nav (Employer -> Institute + Trainer)', async () => {
    twoOrgs();
    const accessRequests: string[] = [];
    server.use(
      http.get(`${API}/organizations/:organizationId/dashboard`, ({ params }) => {
        accessRequests.push(String(params.organizationId));
        const isInstitute = params.organizationId === INSTITUTE.id;
        return ok({
          organization: isInstitute ? INSTITUTE : COMPANY,
          access: {
            membershipId: 'm',
            role: isInstitute ? 'trainer' : 'owner',
            permissions: ['organization:view', 'members:view', 'interviews:view', 'question-sets:view', 'analytics:view', 'candidates:view'],
          },
        });
      })
    );
    const { user } = renderShell();
    await waitFor(() => expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']));
    const sidebar = await openSwitcher(user, 'Acme Hiring');
    await user.click(within(sidebar).getByRole('button', { name: 'Sunrise Institute' }));
    await waitFor(() => expect(currentLocation()).toBe('/organizations/org-institute/dashboard'));
    await waitFor(() => expect(navSections()).toEqual(['Sunrise Institute', 'Institute', 'Trainer Portal', 'Account']));
    expect(localStorage.getItem('activeOrganizationId')).toBe('org-institute');
    expect(accessRequests).toContain('org-institute');
  });

  it('[TC-FE-NAV-073] choosing Personal leaves organization mode, clears the stored org and goes to /dashboard', async () => {
    twoOrgs();
    const { user } = renderShell('/organizations/org-company/dashboard');
    await waitFor(() => expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']));
    const sidebar = await openSwitcher(user, 'Acme Hiring');
    await user.click(within(sidebar).getByRole('button', { name: 'Personal' }));
    await waitFor(() => expect(currentLocation()).toBe('/dashboard'));
    await waitFor(() => expect(navSections()).toEqual(['Account']));
    expect(localStorage.getItem('activeOrganizationId')).toBeNull();
    expect(within(sidebar).getByRole('button', { name: 'Personal' })).toBeInTheDocument();
  });

  it('[TC-FE-NAV-074] Create Organization navigates to /organizations/new and closes the menu', async () => {
    signedInSession({ user: USERS.individual });
    const { user } = renderShell();
    await screen.findByRole('navigation');
    const sidebar = await openSwitcher(user, 'Personal');
    await user.click(within(sidebar).getByRole('button', { name: 'Create Organization' }));
    expect(currentLocation()).toBe('/organizations/new');
    expect(within(sidebar).queryByRole('button', { name: 'Create Organization' })).not.toBeInTheDocument();
  });

  it('[TC-FE-NAV-075] the switcher is disabled while organizations load', async () => {
    const release = deferred();
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] });
    server.use(
      http.get(`${API}/organizations`, async () => {
        await release.promise;
        return ok({ organizations: [COMPANY], pagination: { page: 1, limit: 100, total: 1, pages: 1 } });
      })
    );
    renderShell();
    const sidebar = (await screen.findByRole('navigation')).parentElement as HTMLElement;
    await waitFor(() => expect(within(sidebar).getByRole('button', { name: 'Personal' })).toBeDisabled());
    release.resolve();
    await waitFor(() => expect(within(sidebar).getByRole('button', { name: 'Acme Hiring' })).toBeEnabled());
  });

  // QA-5: assertion changed with product-owner approval (QA-3A open decision "inaccessible-link remembered-org
  // preference", now decided: keep the last valid active organization). Before QA-5 this case expected the app
  // to fall back to Personal and clear the stored organization; it now keeps Acme Hiring active and remembered,
  // while the inaccessible organization is never activated.
  it('[TC-FE-NAV-076] switching to an organization that has become inaccessible keeps the last valid organization active and remembered (QA-5 approved behaviour)', async () => {
    twoOrgs();
    server.use(
      http.get(`${API}/organizations/:organizationId/dashboard`, ({ params }) =>
        params.organizationId === INSTITUTE.id
          ? fail(403, 'You do not have access to this organization')
          : ok({ organization: COMPANY, access: { membershipId: 'm', role: 'owner', permissions: ['organization:view'] } })
      )
    );
    const { user } = renderShell();
    await waitFor(() => expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']));
    const sidebar = await openSwitcher(user, 'Acme Hiring');
    await user.click(within(sidebar).getByRole('button', { name: 'Sunrise Institute' }));
    // The switcher still goes to the requested dashboard (whose page explains it cannot be loaded) ...
    await waitFor(() => expect(currentLocation()).toBe('/organizations/org-institute/dashboard'));
    await settle();
    // ... but the inaccessible organization never becomes the active or remembered one.
    expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']);
    expect(within(sidebar).getByRole('button', { name: 'Acme Hiring' })).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: 'Sunrise Institute' })).not.toBeInTheDocument();
    expect(localStorage.getItem('activeOrganizationId')).toBe(COMPANY.id);
  });
});

describe('QA-5 inaccessible organization URL keeps the last valid organization', () => {
  const renderOrgDashboard = (orgId: string) =>
    renderWithProviders(<OrganizationDashboardPage />, {
      path: `/organizations/${orgId}/dashboard`,
      route: '/organizations/:organizationId/dashboard',
      extraRoutes: <Route path="/profile" element={<AuthenticatedLayout><p>Profile body</p></AuthenticatedLayout>} />,
    });

  it('[TC-QA5A-SHELL-001] opening a foreign organization URL shows the no-access screen without replacing the remembered organization', async () => {
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }], activeOrganizationId: COMPANY.id });
    const requested: string[] = [];
    const onRequest = ({ request }: { request: Request }) => {
      requested.push(new URL(request.url).pathname);
    };
    server.events.on('request:start', onRequest);
    onTestFinished(() => {
      server.events.removeListener('request:start', onRequest);
    });
    renderOrgDashboard('org-foreign');
    expect(await screen.findByText("Couldn't load organization")).toBeInTheDocument();
    await settle();
    // Generic explanation, the last valid organization stays active in the shell and in storage.
    expect(screen.getByText("You don't have access to this organization, or it no longer exists.")).toBeInTheDocument();
    expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']);
    expect(localStorage.getItem('activeOrganizationId')).toBe(COMPANY.id);
    // Acme's dashboard is never rendered under the foreign URL.
    expect(screen.queryByText('Total Interviews')).not.toBeInTheDocument();
    // Only the access check is made for the foreign organization; none of its data is fetched.
    const foreign = requested.filter((p) => p.includes('/organizations/org-foreign'));
    expect(foreign.every((p) => /\/organizations\/org-foreign(\/dashboard)?$/.test(p))).toBe(true);
  });

  it('[TC-QA5A-SHELL-002] after an inaccessible URL, normal pages and a reload return to the last valid organization', async () => {
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }], activeOrganizationId: COMPANY.id });
    const { user, unmount } = renderOrgDashboard('org-foreign');
    expect(await screen.findByText("Couldn't load organization")).toBeInTheDocument();
    // Navigate through the (still Acme) sidebar to the organization's own dashboard.
    const orgDashboardLink = within(sidebarNav())
      .getAllByRole('link', { name: 'Dashboard' })
      .find((a) => a.getAttribute('href') === '/organizations/org-company/dashboard');
    expect(orgDashboardLink).toBeDefined();
    await user.click(orgDashboardLink as HTMLElement);
    await waitFor(() => expect(currentLocation()).toBe('/organizations/org-company/dashboard'));
    await waitFor(() => expect(screen.queryByText("Couldn't load organization")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Loading organization...')).not.toBeInTheDocument());
    expect(localStorage.getItem('activeOrganizationId')).toBe(COMPANY.id);
    unmount();
    // "Reload" on a normal page: the remembered organization is restored.
    renderShell('/profile');
    await waitFor(() => expect(navSections()).toEqual(['Acme Hiring', 'Employer', 'Account']));
    expect(localStorage.getItem('activeOrganizationId')).toBe(COMPANY.id);
  });

  it('[TC-QA5A-SHELL-003] if the remembered organization itself became inaccessible (membership removed), the app falls back to Personal', async () => {
    // Remembered org-company, but the user no longer belongs to any organization.
    signedInSession({ user: USERS.companyOwner, memberships: [] });
    localStorage.setItem('activeOrganizationId', COMPANY.id);
    renderOrgDashboard('org-foreign');
    expect(await screen.findByText("Couldn't load organization")).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('activeOrganizationId')).toBeNull());
    await settle();
    expect(navSections()).toEqual(['Account']);
    expect(within(sidebarNav().parentElement as HTMLElement).getByRole('button', { name: 'Personal' })).toBeInTheDocument();
  });

  it('[TC-QA5A-SHELL-004] if the active organization itself stops being accessible, refreshing it falls back to Personal with an error', async () => {
    let revoked = false;
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }] });
    server.use(
      http.get(`${API}/organizations/:organizationId/dashboard`, () =>
        revoked
          ? fail(403, 'You do not have access to this organization')
          : ok({ organization: COMPANY, access: { membershipId: 'm-1', role: 'owner', permissions: ['organization:view'] } })
      )
    );
    const { org } = renderProbe();
    await waitFor(() => expect(orgValue('active')).toBe(COMPANY.id));
    revoked = true;
    await act(() => org().refreshActiveOrganization());
    expect(orgValue('active')).toBe('personal');
    expect(orgValue('error')).toBe('You do not have access to this organization');
    expect(localStorage.getItem('activeOrganizationId')).toBeNull();
  });

  it('[TC-QA5A-SHELL-005] a failed switch keeps the current organization, its permissions and no context error', async () => {
    signedInSession({ user: USERS.companyOwner, memberships: [{ organization: COMPANY, role: 'owner' }], activeOrganizationId: COMPANY.id });
    const { org } = renderProbe();
    await waitFor(() => expect(orgValue('active')).toBe(COMPANY.id));
    let activated = true;
    await act(async () => {
      activated = await org().setActiveOrganization('org-foreign');
    });
    expect(activated).toBe(false);
    expect(orgValue('active')).toBe(COMPANY.id);
    expect(orgValue('role')).toBe('owner');
    expect(orgValue('error')).toBe('none');
    expect(localStorage.getItem('activeOrganizationId')).toBe(COMPANY.id);
  });
});
