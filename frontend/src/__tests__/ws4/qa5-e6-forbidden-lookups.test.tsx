// QA-BL-360 / QA-BL-361 (found by the QA-5 connected smoke, TC-E2E-P0-12): pages fired lookups the role is not
// permitted to make, so the real backend answered 403. A plain company member on a job saw a "Collaboration
// Analytics" card with the 403 error and a "Try Again" that could never succeed (the endpoint needs analytics:view);
// a plain institute member on Interview Assignments requested the template list (question-sets:view). Both
// lookups are now skipped for roles without the permission; roles that hold it are unchanged.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import EmployerJobDetailPage from '../../pages/employer/EmployerJobDetailPage';
import InstituteInterviewAssignmentsPage from '../../pages/institute/InstituteInterviewAssignmentsPage';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, ok, server, type RoleCode } from '../../test/fakeBackend';
import { unhandledApiCalls } from '../../test/server';
import { ORG, orgPath, settle } from './helpers';
import { makeJob } from './fixtures';
import { INST, instPath, instituteSession, makeAssignment, pagination, trackNetwork } from '../ws6/helpers';

trackNetwork();

async function openJob(role: RoleCode) {
  SESSIONS[role]();
  const requested: string[] = [];
  server.use(
    http.get(`${API}/organizations/${ORG}/jobs/job-1`, () => ok({ job: makeJob() })),
    http.get(`${API}/organizations/${ORG}/jobs/job-1/collaboration-analytics`, ({ request }) => {
      requested.push(new URL(request.url).pathname);
      return ok({ coverage: { totalApplications: 0 } });
    })
  );
  renderWithProviders(<EmployerJobDetailPage />, { path: orgPath('/employer/jobs/job-1'), route: '/organizations/:organizationId/employer/jobs/:jobId' });
  await screen.findByRole('heading', { level: 1, name: 'Senior Backend Engineer' });
  await settle();
  return requested;
}

describe('Lookups a role is not permitted to make (QA-BL-360, QA-BL-361)', () => {
  it('[TC-FE-SEC-360] a plain company member opening a job makes no collaboration-analytics request and sees no analytics card', async () => {
    const requested = await openJob('ORG_MEMBER');
    expect(requested).toEqual([]);
    expect(unhandledApiCalls().filter((c) => c.includes('collaboration-analytics'))).toEqual([]);
    expect(screen.queryByRole('heading', { name: /Collaboration Analytics/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-SEC-361] a recruiter (analytics:view) still loads and sees Collaboration Analytics', async () => {
    const requested = await openJob('RECRUITER');
    expect(requested.length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: /Collaboration Analytics/ })).toBeInTheDocument();
  });

  it('[TC-FE-SEC-362] a plain institute member on Interview Assignments makes no template-list (and, since QA-BL-434, no assignment or student) request and sees "No access"', async () => {
    // Changed in QA-6C (approved QA-BL-434): a plain member is no longer offered student assignment records at all,
    // so the "row names come from the rows" half of this case no longer applies to any standard role.
    instituteSession('member');
    const templateCalls: string[] = [];
    server.use(
      http.get(`${API}/organizations/:id/students`, () => ok({ students: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/interview-templates`, ({ request }) => {
        templateCalls.push(new URL(request.url).pathname);
        return ok({ templates: [], pagination: pagination(0, 1, 100) });
      }),
      http.get(`${API}/organizations/:id/interview-assignments`, () =>
        ok({ assignments: [makeAssignment({ assignmentId: 'as-1', studentName: 'Asha Student', templateName: 'Frontend Mock Round' })], pagination: pagination(1) })
      )
    );
    renderWithProviders(<InstituteInterviewAssignmentsPage />, { path: instPath('/institute/interview-assignments'), route: '/organizations/:organizationId/institute/interview-assignments' });
    await screen.findByText("You don't have permission to view interview assignments.");
    await settle();
    // react-router 7 renders navigations in a transition, so the first node found can be replaced by an identical
    // re-render; assert the settled page still shows the refusal exactly once.
    expect(screen.getAllByText("You don't have permission to view interview assignments.")).toHaveLength(1);
    expect(screen.queryByText('Frontend Mock Round')).not.toBeInTheDocument();
    expect(templateCalls).toEqual([]);
    expect(unhandledApiCalls().filter((c) => c.includes(`/organizations/${INST}/interview-templates`))).toEqual([]);
  });

  it('[TC-FE-SEC-363] a trainer (question-sets:view) still loads the template list for the filters', async () => {
    instituteSession('trainer');
    const templateCalls: string[] = [];
    server.use(
      http.get(`${API}/organizations/:id/students`, () => ok({ students: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/interview-templates`, ({ request }) => {
        templateCalls.push(new URL(request.url).pathname);
        return ok({ templates: [], pagination: pagination(0, 1, 100) });
      }),
      http.get(`${API}/organizations/:id/interview-assignments`, () => ok({ assignments: [], pagination: pagination(0) }))
    );
    renderWithProviders(<InstituteInterviewAssignmentsPage />, { path: instPath('/institute/interview-assignments'), route: '/organizations/:organizationId/institute/interview-assignments' });
    await screen.findByRole('heading', { level: 1, name: 'Interview Assignments' });
    await settle();
    expect(templateCalls.length).toBeGreaterThan(0);
  });
});
