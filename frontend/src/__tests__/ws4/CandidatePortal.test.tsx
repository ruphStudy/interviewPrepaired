import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import CandidatePortalPage from '../../pages/CandidatePortalPage';
import type { CandidateAssessmentRow, CandidateDashboardBlock } from '../../api/candidatePortalApi';
import { renderApp, renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, USERS, fail, ok, server, signedInSession } from '../../test/fakeBackend';
import { useAuth } from '../../contexts/AuthContext';
import { recorder, settle } from './helpers';

const row = (id: string, org: { id: string; name: string }, title: string, status: CandidateAssessmentRow['status'], extra: Partial<CandidateAssessmentRow> = {}): CandidateAssessmentRow => ({
  invitationId: id,
  organization: org,
  job: { id: `job-${id}`, title },
  status,
  invitedAt: '2026-12-01T10:00:00.000Z',
  expiresAt: '2026-12-31T10:00:00.000Z',
  ...extra,
});
const ACME = { id: COMPANY.id, name: COMPANY.name };
const GLOBEX = { id: 'org-globex', name: 'Globex Talent' };
const DASHBOARDS: CandidateDashboardBlock[] = [
  { organization: ACME, candidate: { id: 'c1' }, summary: { total: 3, invited: 1, inProgress: 1, completed: 1 }, upcoming: [row('i1', ACME, 'Backend Engineer', 'invited'), row('i2', ACME, 'API Designer', 'in_progress')] },
  { organization: GLOBEX, candidate: { id: 'c2' }, summary: { total: 1, invited: 0, inProgress: 0, completed: 1 }, upcoming: [] },
];

function renderPortal(dashboards: CandidateDashboardBlock[] = DASHBOARDS) {
  SESSIONS.CANDIDATE();
  const rec = recorder();
  server.use(
    http.get(`${API}/candidate-portal/dashboard`, async ({ request }) => {
      await rec.record(request);
      return ok({ dashboards });
    }),
    http.get(`${API}/candidate-portal/history`, async ({ request }) => {
      await rec.record(request);
      return ok({
        history: [row('h1', ACME, 'Data Engineer', 'completed', { completedAt: '2026-11-20T10:00:00.000Z' }), row('h2', GLOBEX, 'QA Analyst', 'expired')],
        pagination: { page: 1, limit: 50, total: 2, pages: 1 },
      });
    })
  );
  const view = renderWithProviders(<CandidatePortalPage />, { path: '/candidate-portal' });
  return { ...view, rec };
}

function AfterSignIn({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return user ? <>{children}</> : null;
}

const block = (orgName: string) => screen.getByRole('heading', { level: 2, name: orgName }).closest('.card') as HTMLElement;
const tile = (scope: HTMLElement, label: string) => within(scope).getByText(label, { selector: '.stat-tile-label' }).previousElementSibling?.textContent;

describe('CandidatePortalPage (M16)', () => {
  it('[TC-FE-CPORT-001] shows one block per employer with its own summary and upcoming assessments, never mixed', async () => {
    renderPortal();
    await screen.findByRole('heading', { level: 2, name: 'Acme Hiring' });
    await settle();
    const acme = block('Acme Hiring');
    expect(tile(acme, 'Total')).toBe('3');
    expect(tile(acme, 'In Progress')).toBe('1');
    expect(within(acme).getByText('Backend Engineer')).toBeInTheDocument();
    expect(within(acme).getByText('Invited', { selector: 'span' })).toBeInTheDocument();
    expect(within(acme).getByText('In Progress', { selector: 'span' })).toBeInTheDocument();
    const globex = block('Globex Talent');
    expect(within(globex).queryByText('Backend Engineer')).not.toBeInTheDocument();
    expect(within(globex).getByText('Nothing pending right now.')).toBeInTheDocument();
    expect(screen.getByText(/Matched by candidate@qa\.example\.com/)).toBeInTheDocument();
  });

  it('[TC-FE-CPORT-002] the portal is read-only: invited rows show the expiry, in-progress rows the invite date, and both point to the email link', async () => {
    renderPortal();
    await screen.findByRole('heading', { level: 2, name: 'Acme Hiring' });
    await settle();
    const acme = block('Acme Hiring');
    expect(within(acme).getByText(`Expires ${new Date('2026-12-31T10:00:00.000Z').toLocaleDateString()}`)).toBeInTheDocument();
    expect(within(acme).getByText(`Invited ${new Date('2026-12-01T10:00:00.000Z').toLocaleDateString()}`)).toBeInTheDocument();
    expect(within(acme).getAllByText('Check your email from Acme Hiring to continue.')).toHaveLength(2);
    expect(within(acme).queryByRole('button', { name: /Start|Resume|Continue/ })).not.toBeInTheDocument();
    expect(within(acme).queryByRole('link')).not.toBeInTheDocument();
  });

  it('[TC-FE-CPORT-003] with no employer records the portal shows "No assessments yet"', async () => {
    renderPortal([]);
    await screen.findByText('No assessments yet');
    await settle();
    expect(screen.getByText('No assessments yet')).toBeInTheDocument();
    expect(screen.queryByText('Assessment History')).not.toBeInTheDocument();
  });

  it('[TC-FE-CPORT-004] history loads on first expand only, lists completed and expired rows with their employer, and hides again', async () => {
    const { user, rec } = renderPortal();
    await screen.findByRole('heading', { level: 2, name: 'Acme Hiring' });
    await settle();
    const toggle = screen.getByRole('button', { name: /Assessment History/ });
    await user.click(toggle);
    expect(await screen.findByText('Data Engineer')).toBeInTheDocument();
    expect(screen.getByText(`Completed ${new Date('2026-11-20T10:00:00.000Z').toLocaleDateString()}`)).toBeInTheDocument();
    expect(screen.getByText(`Expired ${new Date('2026-12-31T10:00:00.000Z').toLocaleDateString()}`)).toBeInTheDocument();
    expect(rec.find('GET', '/candidate-portal/history')[0].query).toEqual({ limit: '50' });
    await user.click(toggle);
    expect(screen.queryByText('Data Engineer')).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText('Data Engineer')).toBeInTheDocument();
    expect(rec.find('GET', '/candidate-portal/history')).toHaveLength(1);
  });

  it('[TC-FE-CPORT-005] a history failure offers Try Again inside the section', async () => {
    const { user } = renderPortal();
    await screen.findByRole('heading', { level: 2, name: 'Acme Hiring' });
    await settle();
    server.use(http.get(`${API}/candidate-portal/history`, () => fail(500, 'History unavailable')));
    await user.click(screen.getByRole('button', { name: /Assessment History/ }));
    expect(await screen.findByText('History unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it('[TC-FE-CPORT-006] an unverified account is asked to verify its email and the page does not request the assessments itself (QA-BL-001)', async () => {
    signedInSession({ user: { ...USERS.candidate, isVerified: false }, candidateOf: [COMPANY] });
    let calls = 0;
    server.use(
      http.get(`${API}/candidate-portal/dashboard`, () => {
        calls += 1;
        return fail(403, 'Please verify your email to continue', 'EMAIL_NOT_VERIFIED');
      })
    );
    // baseline: the providers alone (organization context probe) without the page
    const baseline = renderWithProviders(<AfterSignIn><p>shell</p></AfterSignIn>, { path: '/candidate-portal' });
    await screen.findByText('shell');
    await settle();
    const providerCalls = calls;
    baseline.unmount();
    calls = 0;
    // mounted only once the session is known, as ProtectedRoute does in the app
    renderWithProviders(<AfterSignIn><CandidatePortalPage /></AfterSignIn>, { path: '/candidate-portal' });
    expect(await screen.findByText('Verify your email to see your assessments')).toBeInTheDocument();
    await settle();
    expect(calls).toBe(providerCalls);
    expect(screen.queryByText("Couldn't load your dashboard")).not.toBeInTheDocument();
  });

  it('[TC-FE-CPORT-007] a 403 EMAIL_NOT_VERIFIED from the server (email changed elsewhere) switches to the verify state and re-reads the account', async () => {
    SESSIONS.CANDIDATE();
    let meCalls = 0;
    let dashboardCalls = 0;
    server.use(
      http.get(`${API}/candidate-portal/dashboard`, () => {
        dashboardCalls += 1;
        return fail(403, 'Please verify your email to continue', 'EMAIL_NOT_VERIFIED');
      }),
      http.get(`${API}/auth/me`, () => {
        meCalls += 1;
        // the bootstrap read still saw a verified account; the re-read reflects the change
        return ok(meCalls === 1 ? USERS.candidate : { ...USERS.candidate, isVerified: false });
      })
    );
    renderWithProviders(<CandidatePortalPage />, { path: '/candidate-portal' });
    expect(await screen.findByText('Verify your email to see your assessments')).toBeInTheDocument();
    await waitFor(() => expect(meCalls).toBeGreaterThanOrEqual(2));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByText('Verify your email to see your assessments')).toBeInTheDocument();
    expect(dashboardCalls).toBeLessThanOrEqual(3);
  });

  it('[TC-FE-CPORT-008] other failures show "Couldn\'t load your dashboard" with Try Again that recovers', async () => {
    SESSIONS.CANDIDATE();
    let healthy = false;
    server.use(http.get(`${API}/candidate-portal/dashboard`, () => (healthy ? ok({ dashboards: DASHBOARDS }) : fail(500, 'Portal unavailable'))));
    const { user } = renderWithProviders(<CandidatePortalPage />, { path: '/candidate-portal' });
    expect(await screen.findByText("Couldn't load your dashboard")).toBeInTheDocument();
    expect(screen.getByText('Portal unavailable')).toBeInTheDocument();
    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Globex Talent' })).toBeInTheDocument();
  });

  it('[TC-FE-CPORT-009] the candidate portal route requires sign-in: a guest is sent to /login', async () => {
    SESSIONS.GUEST();
    renderApp('/candidate-portal');
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(screen.queryByRole('heading', { name: 'Candidate Portal' })).not.toBeInTheDocument();
  });
});
