/**
 * Header (route titles, profile menu, theme toggle, logout), the mobile
 * sidebar drawer of AuthenticatedLayout, and AppShell composition.
 */
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { Route } from 'react-router-dom';
import { http } from 'msw';
import AuthenticatedLayout from '../../components/AuthenticatedLayout';
import AppShell from '../../components/AppShell';
import { API, bearerOf, ok, server, SESSIONS } from '../../test/fakeBackend';
import { currentLocation, renderWithProviders } from '../../test/render';

const renderShell = (path: string) =>
  renderWithProviders(
    <AuthenticatedLayout>
      <p>Page body</p>
    </AuthenticatedLayout>,
    { path, extraRoutes: <Route path="/login" element={<p>Login landing</p>} /> }
  );

const title = () => within(screen.getByRole('banner')).getByRole('heading', { level: 1 }).textContent;

async function expectTitles(rows: [string, string][]) {
  for (const [path, expected] of rows) {
    const view = renderShell(path);
    await screen.findByRole('banner');
    expect({ path, title: title() }).toEqual({ path, title: expected });
    view.unmount();
  }
}

describe('Header page titles', () => {
  it('[TC-FE-NAV-040] employer routes fixed in UI-7 QA-BL-028 show their own title, not "Organization Profile"', async () => {
    SESSIONS.COMPANY_OWNER();
    await expectTitles([
      ['/organizations/org-company/employer/recruiters', 'Recruiters'],
      ['/organizations/org-company/employer/knowledge-base', 'Knowledge Base'],
      ['/organizations/org-company/employer/knowledge-base/kb-1', 'Knowledge Base'],
      ['/organizations/org-company/employer/integrations', 'Integrations'],
      ['/organizations/org-company/employer/coding-questions', 'Coding Assessments'],
      ['/organizations/org-company/employer/coding-questions/cq-1', 'Coding Assessments'],
      ['/organizations/org-company/employer/notifications', 'Notifications'],
      ['/organizations/org-company/employer/mentions', 'Mentions'],
      ['/organizations/org-company/employer/talent-intelligence', 'Talent Intelligence'],
      ['/organizations/org-company/employer/talent-skills', 'Talent Skills'],
    ]);
  });

  it('[TC-FE-NAV-041] personal, account and billing routes show their titles (incl. QA-BL-028 Billing History, Receipt, Candidate Portal)', async () => {
    SESSIONS.INDIVIDUAL_USER();
    await expectTitles([
      ['/dashboard', 'Dashboard'],
      ['/setup', 'New Interview'],
      ['/history', 'Interview History'],
      ['/report/iv-1', 'Interview Report'],
      ['/interview/iv-1', 'Mock Interview'],
      ['/pricing', 'Pricing'],
      ['/account', 'Account & Credits'],
      ['/account/credits', 'Credit History'],
      ['/billing/history', 'Billing History'],
      ['/billing/orders/ord-1/receipt', 'Receipt'],
      ['/candidate-portal', 'Candidate Portal'],
      ['/profile', 'Profile'],
      ['/settings', 'Settings'],
    ]);
  });

  it('[TC-FE-NAV-042] organization and employer job/candidate routes show their titles', async () => {
    SESSIONS.COMPANY_OWNER();
    await expectTitles([
      ['/organizations/new', 'Create Organization'],
      ['/organizations/org-company/dashboard', 'Organization Dashboard'],
      ['/organizations/org-company/profile', 'Organization Profile'],
      ['/organizations/org-company/members', 'Members'],
      ['/organizations/org-company/settings', 'Organization Settings'],
      ['/organizations/org-company/employer/profile', 'Employer Profile'],
      ['/organizations/org-company/employer/jobs', 'Jobs'],
      ['/organizations/org-company/employer/jobs/new', 'New Job'],
      ['/organizations/org-company/employer/jobs/job-1', 'Job Detail'],
      ['/organizations/org-company/employer/jobs/job-1/jd', 'Job Description'],
      ['/organizations/org-company/employer/candidates', 'Candidates'],
      ['/organizations/org-company/employer/candidates/new', 'New Candidate'],
      ['/organizations/org-company/employer/candidates/cand-1', 'Candidate Detail'],
      ['/organizations/org-company/employer/applications/app-1', 'Application Detail'],
      ['/organizations/org-company/employer/billing', 'Billing & Subscription'],
    ]);
  });

  it('[TC-FE-NAV-043] institute and trainer routes show their titles', async () => {
    SESSIONS.TRAINER();
    await expectTitles([
      ['/organizations/org-institute/institute/profile', 'Institute Profile'],
      ['/organizations/org-institute/institute/branches', 'Branches'],
      ['/organizations/org-institute/institute/courses', 'Courses'],
      ['/organizations/org-institute/institute/batches', 'Batches'],
      ['/organizations/org-institute/institute/students', 'Students'],
      ['/organizations/org-institute/institute/students/stu-1', 'Students'],
      ['/organizations/org-institute/institute/trainers', 'Trainers'],
      ['/organizations/org-institute/institute/templates', 'Interview Templates'],
      ['/organizations/org-institute/institute/interview-assignments', 'Interview Assignments'],
      ['/organizations/org-institute/institute/readiness', 'Placement Readiness'],
      ['/organizations/org-institute/institute/billing', 'Billing & Credits'],
      ['/organizations/org-institute/trainer', 'Trainer Dashboard'],
      ['/organizations/org-institute/trainer/students/stu-1/reports', 'Student Reports'],
      ['/organizations/org-institute/trainer/students/stu-1/reports/asg-1', 'Student Reports'],
      ['/organizations/org-institute/trainer/batches/b-1/analytics', 'Batch Analytics'],
      ['/organizations/org-institute/trainer/batches/b-1/skill-gaps', 'Skill Gap Analytics'],
      ['/organizations/org-institute/trainer/batches/b-1/readiness', 'Batch Readiness'],
    ]);
  });

  it('[TC-FE-NAV-044] student portal and admin routes show their titles', async () => {
    SESSIONS.STUDENT();
    await expectTitles([
      ['/student', 'Student Dashboard'],
      ['/student/assignments', 'My Assignments'],
      ['/student/assignments/asg-1', 'Assignment'],
      ['/student/assignments/asg-1/result', 'Interview Result'],
      ['/student/history', 'Interview History'],
      ['/student/readiness', 'Placement Readiness'],
    ]);
    SESSIONS.SUPER_ADMIN();
    await expectTitles([
      ['/admin', 'Admin Dashboard'],
      ['/admin/organizations', 'Organizations'],
    ]);
  });
});

describe('Header profile menu', () => {
  it('[TC-FE-NAV-045] the profile menu shows name, email and interview stats, and closes on the backdrop', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(
      http.get(`${API}/auth/me`, () =>
        ok({ id: 'u-individual', name: 'Indu Individual', email: 'individual@qa.example.com', role: 'user', isVerified: true, stats: { totalInterviews: 12, completedInterviews: 10, averageScore: 7.456 } })
      )
    );
    const { user } = renderShell('/profile');
    const banner = await screen.findByRole('banner');
    const trigger = await within(banner).findByRole('button', { name: /Indu Individual/ });
    await user.click(trigger);
    expect(within(banner).getByText('individual@qa.example.com')).toBeInTheDocument();
    expect(within(banner).getByText('12 interviews')).toBeInTheDocument();
    expect(within(banner).getByText('7.5 avg')).toBeInTheDocument();
    const backdrop = banner.querySelector('.fixed.inset-0') as HTMLElement;
    await user.click(backdrop);
    expect(within(banner).queryByText('individual@qa.example.com')).not.toBeInTheDocument();
  });

  it('[TC-FE-NAV-046] Logout in the menu revokes the session (POST /auth/logout) and navigates to /login', async () => {
    const { token } = SESSIONS.COMPANY_OWNER();
    const revoked: (string | null)[] = [];
    server.use(
      http.post(`${API}/auth/logout`, ({ request }) => {
        revoked.push(bearerOf(request));
        return ok({});
      })
    );
    const { user } = renderShell('/organizations/org-company/dashboard');
    const banner = await screen.findByRole('banner');
    await user.click(await within(banner).findByRole('button', { name: /Cora Owner/ }));
    await user.click(within(banner).getByRole('button', { name: 'Logout' }));
    await waitFor(() => expect(currentLocation()).toBe('/login'));
    expect(localStorage.getItem('authToken')).toBeNull();
    await waitFor(() => expect(revoked).toEqual([token]));
    // The organization selection is reset for the next sign-in.
    await waitFor(() => expect(localStorage.getItem('activeOrganizationId')).toBeNull());
  });
});

describe('Mobile sidebar drawer', () => {
  const drawer = () => screen.getByRole('button', { name: 'Close menu', hidden: true }).closest('[aria-hidden]') as HTMLElement;

  it('[TC-FE-NAV-050] the drawer is hidden from assistive tech until "Open menu", then exposes its nav and a Close button', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const { user } = renderShell('/profile');
    await screen.findByRole('banner');
    expect(drawer()).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(drawer()).toHaveAttribute('aria-hidden', 'false');
    expect(screen.getAllByRole('navigation')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(drawer()).toHaveAttribute('aria-hidden', 'true');
  });

  it('[TC-FE-NAV-051] Escape and the backdrop close the drawer', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const { user } = renderShell('/profile');
    await screen.findByRole('banner');
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    await user.keyboard('{Escape}');
    expect(drawer()).toHaveAttribute('aria-hidden', 'true');
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const backdrop = drawer().firstElementChild as HTMLElement;
    await user.click(backdrop);
    expect(drawer()).toHaveAttribute('aria-hidden', 'true');
  });

  it('[TC-FE-NAV-052] choosing a link in the drawer navigates and closes the drawer', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const { user } = renderShell('/profile');
    await screen.findByRole('banner');
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    const drawerNav = within(drawer()).getByRole('navigation');
    await user.click(within(drawerNav).getByRole('link', { name: 'History' }));
    expect(currentLocation()).toBe('/history');
    expect(drawer()).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('QA-5 keyboard focus in shell overlays', () => {
  const drawer = () => screen.getByRole('button', { name: 'Close menu', hidden: true }).closest('[aria-hidden]') as HTMLElement;

  it('[TC-QA5A-SHELL-020] the open mobile drawer keeps Tab and Shift+Tab inside it (QA-BL-287) and Escape returns focus to "Open menu"', async () => {
    SESSIONS.COMPANY_OWNER();
    const { user } = renderShell('/organizations/org-company/dashboard');
    await screen.findByRole('banner');
    await waitFor(() => expect(within(drawer()).getAllByRole('link', { hidden: true }).length).toBeGreaterThan(3));
    const openMenu = screen.getByRole('button', { name: 'Open menu' });
    await user.click(openMenu);
    const closeMenu = within(drawer()).getByRole('button', { name: 'Close menu' });
    expect(closeMenu).toHaveFocus();
    // Shift+Tab from the first control wraps to the drawer's last control instead of leaving for the page.
    await user.tab({ shift: true });
    expect(drawer()).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).not.toBe(closeMenu);
    const links = within(drawer()).getAllByRole('link');
    for (let i = 0; i < links.length + 4; i += 1) {
      await user.tab();
      expect(drawer()).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard('{Escape}');
    expect(drawer()).toHaveAttribute('aria-hidden', 'true');
    await waitFor(() => expect(openMenu).toHaveFocus());
  });

  it('[TC-QA5A-SHELL-021] the account menu reports its expanded state, closes on Escape and returns focus to the profile button (QA-BL-286)', async () => {
    SESSIONS.COMPANY_OWNER();
    const { user } = renderShell('/profile');
    const banner = await screen.findByRole('banner');
    const profile = await within(banner).findByRole('button', { name: /Cora Owner/ });
    expect(profile).toHaveAttribute('aria-expanded', 'false');
    await user.click(profile);
    expect(profile).toHaveAttribute('aria-expanded', 'true');
    await user.tab();
    expect(within(banner).getByRole('button', { name: /Dark Mode|Light Mode/ })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(within(banner).queryByRole('button', { name: 'Logout' })).not.toBeInTheDocument();
    expect(profile).toHaveFocus();
    expect(profile).toHaveAttribute('aria-expanded', 'false');
  });

  it('[TC-QA5A-SHELL-022] the organization switcher reports its expanded state, closes on Escape or when focus leaves it, and returns focus (QA-BL-286)', async () => {
    SESSIONS.COMPANY_OWNER();
    const { user } = renderShell('/profile');
    const sidebar = (await screen.findByRole('navigation')).parentElement as HTMLElement;
    const trigger = await within(sidebar).findByRole('button', { name: 'Acme Hiring' });
    await waitFor(() => expect(trigger).toBeEnabled());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(within(sidebar).getByRole('button', { name: 'Create Organization' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(within(sidebar).queryByRole('button', { name: 'Create Organization' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    // Keyboard focus moving past the list closes it.
    await user.click(trigger);
    within(sidebar).getByRole('button', { name: 'Create Organization' }).focus();
    await user.tab();
    expect(within(sidebar).queryByRole('button', { name: 'Create Organization' })).not.toBeInTheDocument();
  });
});

describe('AppShell', () => {
  it('[TC-FE-UI-030] renders header, main content and the sidebar slot only when a sidebar is supplied', () => {
    const { unmount } = render(
      <AppShell header={<header>Top bar</header>} sidebar={<nav aria-label="Side">Side nav</nav>}>
        <p>Content</p>
      </AppShell>
    );
    expect(screen.getByRole('main')).toHaveTextContent('Content');
    expect(screen.getByRole('banner')).toHaveTextContent('Top bar');
    expect(screen.getByRole('navigation', { name: 'Side' })).toBeInTheDocument();
    unmount();
    const { container } = render(
      <AppShell header={<header>Top bar</header>}>
        <p>Content</p>
      </AppShell>
    );
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(container.querySelector('.md\\:w-\\[232px\\]')).toBeNull();
    expect(screen.getByRole('main')).toHaveTextContent('Content');
  });
});
