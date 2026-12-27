// QA-BL-161 — Recruiter invitation "Resend" gives no feedback: success is silent and a
//   failure is an unhandled promise rejection (EmployerRecruitersPage: resendRecruiterInvitation(...)
//   .then(fetchPendingInvitations) with no catch / message).
// QA-BL-162 — Employer job and candidate form labels are not associated with their
//   controls (<label className="label"> without htmlFor/id), so assistive technology
//   announces unlabeled fields and getByLabelText cannot find them.
// QA-BL-163 — Jobs list rows are mouse-only (<tr onClick> without tabIndex/role/Enter
//   handling), unlike the candidates list fixed in UI-7.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerRecruitersPage from '../../pages/employer/EmployerRecruitersPage';
import EmployerJobFormPage from '../../pages/employer/EmployerJobFormPage';
import EmployerCandidateFormPage from '../../pages/employer/EmployerCandidateFormPage';
import EmployerJobsPage from '../../pages/employer/EmployerJobsPage';
import type { RecruiterInvitation } from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import { ORG, orgPath, pagination, settle } from '../ws4/helpers';
import { makeJob } from '../ws4/fixtures';

const pending: RecruiterInvitation = {
  id: 'i1',
  organizationId: ORG,
  email: 'pending@qa.example.com',
  status: 'pending',
  expiresAt: '2026-12-30T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
};

function renderRecruiters(inviteResponse: () => Response) {
  SESSIONS.COMPANY_OWNER();
  server.use(
    http.get(`${API}/organizations/${ORG}/recruiters`, () => ok({ recruiters: [], pagination: pagination(0) })),
    http.get(`${API}/organizations/${ORG}/recruiters/invitations`, () => ok({ invitations: [pending], pagination: pagination(1, 1, 50) })),
    http.post(`${API}/organizations/${ORG}/recruiters/invite`, () => inviteResponse())
  );
  return renderWithProviders(<EmployerRecruitersPage />, { path: orgPath('/employer/recruiters'), route: '/organizations/:organizationId/employer/recruiters' });
}

describe('QA-BL-161 recruiter invitation resend feedback', () => {
  it('[TC-FE-EMP-154] a failed Resend tells the recruiter manager why', async () => {
    const { user } = renderRecruiters(() => fail(429, 'Too many invitations sent, try again later'));
    await screen.findByText('pending@qa.example.com');
    await settle();
    await user.click(screen.getByRole('button', { name: 'Resend' }));
    expect(await screen.findByText('Too many invitations sent, try again later')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-155] a successful Resend confirms that the invitation was sent again', async () => {
    const { user } = renderRecruiters(() => ok({ invitation: pending }, 201));
    await screen.findByText('pending@qa.example.com');
    await settle();
    await user.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(screen.getByText(/resent|sent again/i)).toBeInTheDocument());
  });
});

describe('QA-BL-162 employer form labels are associated with their controls', () => {
  it('[TC-FE-EMP-156] the job form fields can be found by their labels', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<EmployerJobFormPage />, { path: orgPath('/employer/jobs/new'), route: '/organizations/:organizationId/employer/jobs/new' });
    await screen.findByRole('button', { name: /Create Job/ });
    expect(screen.getByLabelText('Title')).toBeInTheDocument();
    expect(screen.getByLabelText('Department (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Location (optional)')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-157] the candidate form fields can be found by their labels', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<EmployerCandidateFormPage />, { path: orgPath('/employer/candidates/new'), route: '/organizations/:organizationId/employer/candidates/new' });
    await screen.findByRole('button', { name: /Create Candidate/ });
    expect(screen.getByLabelText(/^First Name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Last Name/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Email/)).toBeInTheDocument();
  });
});

describe('QA-BL-163 jobs list rows are keyboard operable', () => {
  it('[TC-FE-EMP-158] a job row can be focused and opened with Enter', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.get(`${API}/organizations/${ORG}/jobs`, () => ok({ jobs: [makeJob()], pagination: pagination(1) })));
    const { user } = renderWithProviders(<EmployerJobsPage />, { path: orgPath('/employer/jobs'), route: '/organizations/:organizationId/employer/jobs' });
    await screen.findByText('Senior Backend Engineer');
    await settle();
    const row = within(screen.getByRole('table')).getByText('Senior Backend Engineer').closest('tr') as HTMLElement;
    expect(row.tabIndex).toBeGreaterThanOrEqual(0);
    row.focus();
    expect(row).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/job-1`);
  });
});
