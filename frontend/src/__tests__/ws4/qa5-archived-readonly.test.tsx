/**
 * QA-5 workstream A-1 (E) — archived / suspended organization read-only policy on the EMPLOYER and ORGANIZATION pages.
 *
 * Approved policy (D6, QA-BL-007/015/016/057/138): an archived or suspended organization stays readable and every write
 * is refused by the backend with 409 "Organization is archived" / "Organization is suspended" (helper:
 * frontend/src/utils/organizationReadOnly.ts isOrganizationReadOnly). The UI must not offer a write control the backend refuses.
 *
 * Data-driven: each page is rendered for the OWNER (every permission) of an archived company against a permissive
 * fake backend (every organization GET answers with empty lists plus one pending invitation and one unread
 * notification), and must render no enabled write control and send no write request. The same pages on an ACTIVE
 * company are rendered as a control, so the check provably detects the controls it looks for.
 *
 * Detail pages that need a specific job / candidate / application are covered by their own archived tests
 * (TC-FE-EMP-101 candidate detail, TC-FE-EMP-142 billing, TC-FE-HIRE-010/-080/-092 application detail, QA-BL-168
 * coding question detail) and are not repeated here.
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import OrganizationDashboardPage from '../../pages/OrganizationDashboardPage';
import OrganizationProfilePage from '../../pages/OrganizationProfilePage';
import OrganizationMembersPage from '../../pages/OrganizationMembersPage';
import OrganizationSettingsPage from '../../pages/OrganizationSettingsPage';
import EmployerProfilePage from '../../pages/employer/EmployerProfilePage';
import EmployerJobsPage from '../../pages/employer/EmployerJobsPage';
import EmployerJobFormPage from '../../pages/employer/EmployerJobFormPage';
import EmployerCandidatesPage from '../../pages/employer/EmployerCandidatesPage';
import EmployerCandidateFormPage from '../../pages/employer/EmployerCandidateFormPage';
import EmployerRecruitersPage from '../../pages/employer/EmployerRecruitersPage';
import EmployerKnowledgeBasesPage from '../../pages/employer/EmployerKnowledgeBasesPage';
import EmployerCodingQuestionsPage from '../../pages/employer/EmployerCodingQuestionsPage';
import EmployerIntegrationsPage from '../../pages/employer/EmployerIntegrationsPage';
import EmployerNotificationsPage from '../../pages/employer/EmployerNotificationsPage';
import EmployerMentionsPage from '../../pages/employer/EmployerMentionsPage';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, ok, server } from '../../test/fakeBackend';
import { ORG, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';

const NOTIFICATION = {
  id: 'ntf-1',
  type: 'note_mention',
  read: false,
  createdAt: '2026-12-02T10:00:00.000Z',
  actor: { membershipId: 'mem-admin', displayName: 'Asha Admin' },
  applicationId: 'app-1',
  jobId: 'job-1',
  candidate: { id: 'cand-1', firstName: 'Ravi', lastName: 'Kumar' },
  context: {},
};
const INVITATION = {
  id: 'inv-1',
  organizationId: ORG,
  email: 'pending.recruiter@example.test',
  role: 'recruiter',
  status: 'pending',
  expiresAt: '2027-01-15T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
};

/** Every organization-scoped GET answers with a superset of empty list payloads (plus one invitation / notification). */
function permissiveBackend(rec: ReturnType<typeof recorder>) {
  const body = {
    jobs: [],
    candidates: [],
    recruiters: [],
    members: [],
    invitations: [INVITATION],
    knowledgeBases: [],
    questions: [],
    connections: [],
    deliveries: [],
    mentions: [],
    notifications: [NOTIFICATION],
    unreadCount: 1,
    profile: {},
    pagination: pagination(1),
  };
  server.use(
    http.all(`${API}/organizations/${ORG}/*`, async ({ request }) => {
      await rec.record(request);
      if (request.method !== 'GET') return HttpResponse.json({ success: false, message: 'Organization is archived' }, { status: 409 });
      return ok(body);
    })
  );
}

const WRITE_CONTROL =
  /^(create|new |add|invite|edit|save|delete|remove|archive|restore|upload|import|connect|disconnect|enable|disable|mark all|resend|revoke|generate|buy|upgrade|subscribe|purchase|schedule|transfer|suspend)/i;

/** Controls of the page body only: the shared app header (e.g. the personal "New Interview" link) is not organization-scoped. */
function pageBody(): HTMLElement {
  return (document.querySelector('main') as HTMLElement | null) ?? document.body;
}

function enabledWriteControls(): string[] {
  const body = within(pageBody());
  const controls = [...body.queryAllByRole('button'), ...body.queryAllByRole('link'), ...body.queryAllByRole('tab')];
  return controls
    .filter((el) => !(el as HTMLButtonElement).disabled && el.getAttribute('aria-disabled') !== 'true')
    .map((el) => (el.textContent || el.getAttribute('aria-label') || '').trim())
    .filter((name) => WRITE_CONTROL.test(name));
}

interface PageCase {
  name: string;
  element: React.ReactElement;
  suffix: string;
  /** Text proving the page rendered its body (not a loader / error). */
  ready: RegExp;
  /** A write control the ACTIVE organization offers (proves the detector works on this page). */
  activeControl?: RegExp;
}

const PAGES: PageCase[] = [
  { name: 'Organization Dashboard', element: <OrganizationDashboardPage />, suffix: '/dashboard', ready: /archived|suspended/i },
  { name: 'Organization Profile', element: <OrganizationProfilePage />, suffix: '/profile', ready: /archived|suspended/i, activeControl: /^edit/i },
  { name: 'Organization Members', element: <OrganizationMembersPage />, suffix: '/members', ready: /Members/, activeControl: /^invite by email/i },
  { name: 'Organization Settings', element: <OrganizationSettingsPage />, suffix: '/settings', ready: /archived|suspended/i },
  { name: 'Employer Profile', element: <EmployerProfilePage />, suffix: '/employer/profile', ready: /Employer Profile/i, activeControl: /^edit/i },
  { name: 'Jobs', element: <EmployerJobsPage />, suffix: '/employer/jobs', ready: /archived|suspended/i, activeControl: /^(new|create)/i },
  { name: 'New Job form', element: <EmployerJobFormPage />, suffix: '/employer/jobs/new', ready: /./ },
  { name: 'Candidates', element: <EmployerCandidatesPage />, suffix: '/employer/candidates', ready: /Candidates/, activeControl: /^(add|new|import)/i },
  { name: 'New Candidate form', element: <EmployerCandidateFormPage />, suffix: '/employer/candidates/new', ready: /./ },
  { name: 'Recruiters', element: <EmployerRecruitersPage />, suffix: '/employer/recruiters', ready: /archived|suspended/i, activeControl: /^invite recruiter/i },
  { name: 'Knowledge Bases', element: <EmployerKnowledgeBasesPage />, suffix: '/employer/knowledge-base', ready: /Knowledge/i, activeControl: /^(new|create)/i },
  { name: 'Coding Questions', element: <EmployerCodingQuestionsPage />, suffix: '/employer/coding-questions', ready: /Coding/i, activeControl: /^(new|create)/i },
  { name: 'Integrations', element: <EmployerIntegrationsPage />, suffix: '/employer/integrations', ready: /Integrations/i },
  { name: 'Notifications', element: <EmployerNotificationsPage />, suffix: '/employer/notifications', ready: /Notifications/, activeControl: /^mark all as read/i },
  { name: 'Mentions', element: <EmployerMentionsPage />, suffix: '/employer/mentions', ready: /Mentions/i },
];

function renderPage(page: PageCase, status: 'active' | 'archived' | 'suspended') {
  SESSIONS.COMPANY_OWNER();
  const rec = recorder();
  permissiveBackend(rec);
  actAsOrganization({ ...COMPANY, status }, 'owner');
  const utils = renderWithProviders(page.element, { path: orgPath(page.suffix), route: `/organizations/:organizationId${page.suffix}` });
  return { rec, ...utils };
}

describe('QA-5 archived organization: employer and organization pages offer no write control the backend refuses', () => {
  it.each([
    ['TC-QA5A-EMP-070', 'archived'],
    ['TC-QA5A-EMP-080', 'suspended'],
  ] as const)('[%s] every employer / organization page of a %s company renders read-only for the owner and sends no write request', async (_id, status) => {
    const failures: string[] = [];
    for (const page of PAGES) {
      const { rec, unmount } = renderPage(page, status);
      await waitFor(() => expect(document.body.textContent || '').toMatch(page.ready), { timeout: 3000 });
      await settle();
      const offered = enabledWriteControls();
      if (offered.length > 0) failures.push(`${page.name}: offers ${offered.join(', ')}`);
      const writes = rec.calls.filter((c) => c.method !== 'GET');
      if (writes.length > 0) failures.push(`${page.name}: sent ${writes.map((w) => `${w.method} ${w.path}`).join(', ')}`);
      // The read-only notice names the actual status (a suspended organization is not called archived).
      if (status === 'suspended' && /This organization is archived/.test(document.body.textContent || '')) failures.push(`${page.name}: notice says archived`);
      unmount();
    }
    expect(failures).toEqual([]);
  }, 60000);

  it('[TC-QA5A-EMP-071] control: the same pages on an ACTIVE company do offer their write controls to the owner', async () => {
    const missing: string[] = [];
    for (const page of PAGES.filter((p) => p.activeControl)) {
      const { unmount } = renderPage(page, 'active');
      await settle(60);
      const names = [...screen.queryAllByRole('button'), ...screen.queryAllByRole('link')].map((el) => (el.textContent || '').trim());
      if (!names.some((n) => page.activeControl!.test(n))) missing.push(`${page.name}: no ${String(page.activeControl)} in [${names.join(' | ')}]`);
      unmount();
    }
    expect(missing).toEqual([]);
  }, 60000);

  it('[TC-QA5A-EMP-072] QA-BL-310: opening an unread notification of an archived company navigates without the refused mark-read request', async () => {
    const page = PAGES.find((p) => p.name === 'Notifications')!;
    const { rec, user } = renderPage(page, 'archived');
    const item = await screen.findByText(/Asha Admin/);
    expect(screen.queryByRole('button', { name: /mark all as read/i })).not.toBeInTheDocument();
    await user.click(item);
    await settle();
    expect(rec.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('[TC-QA5A-EMP-073] QA-BL-311 / QA-BL-312: recruiter invitations and the member Invitations tab are not offered (nor fetched) for an archived company', async () => {
    const recruiters = renderPage(PAGES.find((p) => p.name === 'Recruiters')!, 'archived');
    await screen.findByText(/This organization is archived/);
    await settle();
    expect(screen.queryByText(INVITATION.email)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /resend|revoke|invite recruiter/i })).not.toBeInTheDocument();
    expect(recruiters.rec.calls.filter((c) => c.path.includes('/recruiters/invitations'))).toEqual([]);
    recruiters.unmount();

    const members = renderPage(PAGES.find((p) => p.name === 'Organization Members')!, 'archived');
    await screen.findByRole('heading', { level: 1, name: 'Members' });
    await settle();
    expect(screen.queryByRole('button', { name: 'Invitations' })).not.toBeInTheDocument();
    expect(members.rec.calls.filter((c) => /\/invitations/.test(c.path))).toEqual([]);
    members.unmount();
  });
});
