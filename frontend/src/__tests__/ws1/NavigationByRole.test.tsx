/**
 * Sidebar navigation for every catalog role, driven by the real Auth and
 * Organization providers and the real role -> permission matrix
 * (qa/catalog/roles.json via fakeBackend.permissionsFor).
 */
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import {
  API,
  COMPANY,
  fail,
  INSTITUTE,
  ok,
  permissionsFor,
  server,
  SESSIONS,
  signedInSession,
  USERS,
  type RoleCode,
} from '../../test/fakeBackend';
import { renderWithProviders } from '../../test/render';
import { navLabels, navLinks, navSections, sidebarNav } from './helpers';

const MAIN = ['Dashboard', 'New Interview', 'History'];
const ACCOUNT = ['Profile', 'Billing', 'Pricing', 'Billing History', 'Settings'];
const ORG_FULL = ['Dashboard', 'Organization Profile', 'Members', 'Settings'];
const ORG_NO_MEMBERS = ['Dashboard', 'Organization Profile', 'Settings'];
const EMPLOYER_FULL = [
  'Employer Profile',
  'Jobs',
  'Candidates',
  'Recruiters',
  'Talent Skills',
  'Talent Intelligence',
  'Knowledge Base',
  'Coding Assessments',
  'Integrations',
  'Mentions',
  'Notifications',
  'Billing & Subscription',
];
const EMPLOYER_MEMBER = ['Employer Profile', 'Jobs', 'Coding Assessments', 'Integrations', 'Mentions', 'Notifications', 'Billing & Subscription'];
const INSTITUTE_FULL = [
  'Institute Profile',
  'Branches',
  'Courses',
  'Batches',
  'Students',
  'Trainers',
  'Interview Templates',
  'Interview Assignments',
  'Placement Readiness',
  'Billing & Credits',
];
const STUDENT = ['Student Dashboard', 'My Assignments', 'My History', 'Readiness'];

interface Expectation {
  id: string;
  role: RoleCode;
  labels: string[];
  sections: string[];
}

const EXPECTED: Expectation[] = [
  { id: 'TC-FE-NAV-010', role: 'INDIVIDUAL_USER', labels: [...MAIN, ...ACCOUNT], sections: ['Account'] },
  { id: 'TC-FE-NAV-011', role: 'SUPER_ADMIN', labels: [...MAIN, ...ACCOUNT, 'Admin'], sections: ['Account'] },
  {
    id: 'TC-FE-NAV-012',
    role: 'COMPANY_OWNER',
    labels: [...MAIN, ...ORG_FULL, ...EMPLOYER_FULL, ...ACCOUNT],
    sections: ['Acme Hiring', 'Employer', 'Account'],
  },
  {
    id: 'TC-FE-NAV-013',
    role: 'COMPANY_ADMIN',
    labels: [...MAIN, ...ORG_FULL, ...EMPLOYER_FULL, ...ACCOUNT],
    sections: ['Acme Hiring', 'Employer', 'Account'],
  },
  {
    id: 'TC-FE-NAV-014',
    role: 'RECRUITER',
    labels: [...MAIN, ...ORG_FULL, ...EMPLOYER_FULL, ...ACCOUNT],
    sections: ['Acme Hiring', 'Employer', 'Account'],
  },
  {
    id: 'TC-FE-NAV-015',
    role: 'ORG_MEMBER',
    labels: [...MAIN, ...ORG_NO_MEMBERS, ...EMPLOYER_MEMBER, ...ACCOUNT],
    sections: ['Acme Hiring', 'Employer', 'Account'],
  },
  { id: 'TC-FE-NAV-016', role: 'CANDIDATE', labels: [...MAIN, 'Candidate Portal', ...ACCOUNT], sections: ['Candidate Portal', 'Account'] },
  {
    id: 'TC-FE-NAV-017',
    role: 'INSTITUTE_OWNER',
    labels: [...MAIN, ...ORG_FULL, ...INSTITUTE_FULL, ...ACCOUNT],
    sections: ['Sunrise Institute', 'Institute', 'Account'],
  },
  {
    id: 'TC-FE-NAV-018',
    role: 'INSTITUTE_ADMIN',
    labels: [...MAIN, ...ORG_FULL, ...INSTITUTE_FULL, ...ACCOUNT],
    sections: ['Sunrise Institute', 'Institute', 'Account'],
  },
  {
    id: 'TC-FE-NAV-019',
    role: 'TRAINER',
    labels: [...MAIN, ...ORG_FULL, ...INSTITUTE_FULL, 'Trainer Dashboard', ...ACCOUNT],
    sections: ['Sunrise Institute', 'Institute', 'Trainer Portal', 'Account'],
  },
  { id: 'TC-FE-NAV-020', role: 'STUDENT', labels: [...MAIN, ...STUDENT, ...ACCOUNT], sections: ['Student Portal', 'Account'] },
];

const renderShell = (path = '/profile') =>
  renderWithProviders(
    <AuthenticatedLayout>
      <p>Page body</p>
    </AuthenticatedLayout>,
    { path }
  );

/** Waits until the organization (if any) has loaded into the sidebar. */
async function waitForNav(expectedSections: string[]) {
  await screen.findByRole('navigation');
  await waitFor(() => expect(navSections()).toEqual(expectedSections));
}

describe('Sidebar navigation by role', () => {
  for (const { id, role, labels, sections } of EXPECTED) {
    it(`[${id}] ${role} sees exactly the permitted sidebar sections and links`, async () => {
      SESSIONS[role]();
      renderShell();
      await waitForNav(sections);
      expect(navLabels()).toEqual(labels);
    });
  }

  it('[TC-FE-NAV-021] the sidebar matrix follows the real role permission matrix (members:view, candidates:view, analytics:view, question-sets:view)', () => {
    // Guard against the fixture drifting from the documented matrix the expectations above rely on.
    for (const role of ['owner', 'admin', 'recruiter', 'trainer'] as const) {
      expect(permissionsFor(role)).toEqual(
        expect.arrayContaining(['organization:view', 'members:view', 'candidates:view', 'analytics:view', 'question-sets:view', 'interviews:view'])
      );
    }
    const member = permissionsFor('member');
    expect(member).toContain('organization:view');
    for (const p of ['members:view', 'candidates:view', 'analytics:view', 'question-sets:view'] as const) expect(member).not.toContain(p);
  });

  it('[TC-FE-NAV-022] ORG_MEMBER never sees Knowledge Base (question-sets:view), Recruiters/Members (members:view), Talent Intelligence (analytics:view) or candidate screens (UI-7 QA-BL-021, QA-BL-006)', async () => {
    SESSIONS.ORG_MEMBER();
    renderShell();
    await waitForNav(['Acme Hiring', 'Employer', 'Account']);
    const nav = sidebarNav();
    for (const name of ['Knowledge Base', 'Recruiters', 'Members', 'Talent Intelligence', 'Talent Skills', 'Candidates']) {
      expect(within(nav).queryByRole('link', { name })).not.toBeInTheDocument();
    }
  });

  it('[TC-QA6C-POL-015] QA-BL-434: a plain institute member is not offered Students or Interview Assignments (candidates:view); the rest of the institute section stays', async () => {
    signedInSession({ user: USERS.member, memberships: [{ organization: INSTITUTE, role: 'member' }] });
    renderShell();
    await waitForNav(['Sunrise Institute', 'Institute', 'Account']);
    const nav = sidebarNav();
    for (const name of ['Students', 'Interview Assignments', 'Trainers', 'Interview Templates', 'Placement Readiness']) {
      expect(within(nav).queryByRole('link', { name })).not.toBeInTheDocument();
    }
    for (const name of ['Institute Profile', 'Branches', 'Courses', 'Batches', 'Billing & Credits']) {
      expect(within(nav).getByRole('link', { name })).toBeInTheDocument();
    }
  });

  it('[TC-FE-NAV-023] organization links point at the active organization id', async () => {
    SESSIONS.COMPANY_OWNER();
    renderShell();
    await waitForNav(['Acme Hiring', 'Employer', 'Account']);
    const links = Object.fromEntries(navLinks().filter(([label]) => label !== 'Dashboard'));
    expect(links['Members']).toBe('/organizations/org-company/members');
    expect(links['Recruiters']).toBe('/organizations/org-company/employer/recruiters');
    expect(links['Knowledge Base']).toBe('/organizations/org-company/employer/knowledge-base');
    expect(links['Talent Intelligence']).toBe('/organizations/org-company/employer/talent-intelligence');
    expect(links['Billing & Subscription']).toBe('/organizations/org-company/employer/billing');
    const dashboards = navLinks().filter(([label]) => label === 'Dashboard').map(([, href]) => href);
    expect(dashboards).toEqual(['/dashboard', '/organizations/org-company/dashboard']);
  });

  it('[TC-FE-NAV-024] the Admin link (sidebar and header menu) is shown only to SUPER_ADMIN and points to /admin', async () => {
    SESSIONS.SUPER_ADMIN();
    const admin = renderShell();
    const link = await within(await screen.findByRole('navigation')).findByRole('link', { name: 'Admin' });
    expect(link).toHaveAttribute('href', '/admin');
    await admin.user.click(within(screen.getByRole('banner')).getByRole('button', { name: /Sam Superadmin/ }));
    expect(screen.getByRole('link', { name: 'Admin Panel' })).toHaveAttribute('href', '/admin');
    expect(within(screen.getByRole('banner')).getAllByText('Admin').length).toBeGreaterThan(0);
    admin.unmount();

    SESSIONS.COMPANY_OWNER();
    const owner = renderShell();
    await waitForNav(['Acme Hiring', 'Employer', 'Account']);
    expect(within(sidebarNav()).queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    await owner.user.click(within(screen.getByRole('banner')).getByRole('button', { name: /Cora Owner/ }));
    expect(screen.queryByRole('link', { name: 'Admin Panel' })).not.toBeInTheDocument();
  });

  it('[TC-FE-NAV-025] the trainer portal is never shown to institute owners/admins (identity, not just interviews:view)', async () => {
    SESSIONS.INSTITUTE_ADMIN();
    renderShell();
    await waitForNav(['Sunrise Institute', 'Institute', 'Account']);
    expect(within(sidebarNav()).queryByRole('link', { name: 'Trainer Dashboard' })).not.toBeInTheDocument();
  });

  it('[TC-FE-NAV-026] a user who is both a student and a candidate sees both portal sections; neither appears for a plain individual', async () => {
    signedInSession({ user: USERS.student, studentOf: [INSTITUTE], candidateOf: [COMPANY] });
    renderShell();
    await waitForNav(['Student Portal', 'Candidate Portal', 'Account']);
    expect(navLinks()).toEqual(
      expect.arrayContaining([
        ['Student Dashboard', '/student'],
        ['My Assignments', '/student/assignments'],
        ['Candidate Portal', '/candidate-portal'],
      ])
    );
  });

  it('[TC-FE-NAV-027] a failing student/candidate portal lookup hides those sections without breaking the shell', async () => {
    SESSIONS.STUDENT();
    server.use(
      http.get(`${API}/student-portal/dashboard`, () => fail(500, 'down')),
      http.get(`${API}/candidate-portal/dashboard`, () => fail(500, 'down'))
    );
    renderShell();
    await screen.findByRole('navigation');
    await waitFor(() => expect(navSections()).toEqual(['Account']));
    expect(screen.getByText('Page body')).toBeInTheDocument();
  });

  it('[TC-FE-NAV-028] the active route is highlighted; "/student" is highlighted only on the exact path', async () => {
    SESSIONS.STUDENT();
    const first = renderShell('/student/assignments');
    await waitForNav(['Student Portal', 'Account']);
    const nav = sidebarNav();
    expect(within(nav).getByRole('link', { name: 'My Assignments' })).toHaveClass('font-semibold');
    expect(within(nav).getByRole('link', { name: 'Student Dashboard' })).not.toHaveClass('font-semibold');
    first.unmount();
    SESSIONS.STUDENT();
    renderShell('/student');
    await waitForNav(['Student Portal', 'Account']);
    expect(within(sidebarNav()).getByRole('link', { name: 'Student Dashboard' })).toHaveClass('font-semibold');
    expect(within(sidebarNav()).getByRole('link', { name: 'My Assignments' })).not.toHaveClass('font-semibold');
  });

  it('[TC-FE-NAV-029] the Notifications link shows the unread count from the employer inbox (capped at 99+)', async () => {
    SESSIONS.COMPANY_OWNER();
    const params: string[] = [];
    server.use(
      http.get(`${API}/organizations/:organizationId/collaboration/notifications`, ({ request }) => {
        params.push(new URL(request.url).search);
        return ok({ notifications: [], unreadCount: 7, pagination: { page: 1, limit: 1, total: 7, pages: 7 } });
      })
    );
    const first = renderShell();
    const nav = await screen.findByRole('navigation');
    await waitFor(() => expect(within(nav).getByRole('link', { name: /Notifications/ })).toHaveTextContent('Notifications7'));
    expect(params[0]).toContain('unreadOnly=true');
    first.unmount();

    SESSIONS.COMPANY_OWNER();
    server.use(
      http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () =>
        ok({ notifications: [], unreadCount: 250, pagination: { page: 1, limit: 1, total: 250, pages: 250 } })
      )
    );
    renderShell();
    const nav2 = await screen.findByRole('navigation');
    await waitFor(() => expect(within(nav2).getByRole('link', { name: /Notifications/ })).toHaveTextContent('Notifications99+'));
  });

  it('[TC-FE-NAV-030] a failing notification count shows no badge and keeps the nav', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () => fail(500, 'down')));
    renderShell();
    await waitForNav(['Acme Hiring', 'Employer', 'Account']);
    expect(within(sidebarNav()).getByRole('link', { name: 'Notifications' })).toHaveTextContent(/^Notifications$/);
  });

  it('[TC-FE-NAV-031] the user card shows initials, name and "User"/"Admin" role label', async () => {
    SESSIONS.SUPER_ADMIN();
    const admin = renderShell();
    await screen.findByRole('navigation');
    const sidebar = sidebarNav().parentElement as HTMLElement;
    await waitFor(() => expect(within(sidebar).getByText('Sam Superadmin')).toBeInTheDocument());
    expect(within(sidebar).getByText('SS')).toBeInTheDocument();
    admin.unmount();
    SESSIONS.INDIVIDUAL_USER();
    renderShell();
    await screen.findByRole('navigation');
    const sidebar2 = sidebarNav().parentElement as HTMLElement;
    await waitFor(() => expect(within(sidebar2).getByText('Indu Individual')).toBeInTheDocument());
    expect(within(sidebar2).getByText('II')).toBeInTheDocument();
    expect(within(sidebar2).getByText('User')).toBeInTheDocument();
  });
});
