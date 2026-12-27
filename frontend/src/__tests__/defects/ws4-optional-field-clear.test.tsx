// QA-BL-159 — Clearing an optional field on an edit form is silently ignored.
// OrganizationProfilePage.handleSave, jobFormToPayload (job edit) and candidateFormToPayload
// (candidate edit) turn a blank field into `undefined`, which JSON drops, so the PUT body
// never mentions the field. The backend only touches fields that are present
// (OrganizationService.updateOrganizationTrusted, EmployerJobService.updateJob,
// EmployerCandidateService.updateCandidate) and accepts '' to clear them, so the old value
// stays while the page reports success. Related root cause: QA-BL-159 (trainer profile).
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import OrganizationProfilePage from '../../pages/OrganizationProfilePage';
import EmployerJobDetailPage from '../../pages/employer/EmployerJobDetailPage';
import EmployerCandidateDetailPage from '../../pages/employer/EmployerCandidateDetailPage';
import type { OrganizationDetail } from '../../api/organizationApi';
import type { EmployerCandidate, EmployerJob } from '../../api/employerApi';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, ok, server } from '../../test/fakeBackend';
import { ORG, controlAfterLabel, orgPath, pagination, recorder, settle, actAsOrganization } from '../ws4/helpers';
import { makeCandidate, makeJob } from '../ws4/fixtures';

const cleared = (value: unknown) => value === '' || value === null;

describe('QA-BL-159 clearing optional fields on edit', () => {
  it('[TC-FE-ORG-090] clearing the organization description sends a clearing value, so the description is removed', async () => {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    const org: OrganizationDetail = { ...COMPANY, description: 'We hire engineers' };
    actAsOrganization(org, 'owner');
    server.use(
      http.get(`${API}/organizations/${ORG}`, () => ok({ organization: org })),
      http.put(`${API}/organizations/${ORG}`, async ({ request }) => {
        const c = await rec.record(request);
        return ok({ organization: { ...org, ...(c.body as Partial<OrganizationDetail>) } });
      })
    );
    const { user } = renderWithProviders(<OrganizationProfilePage />, { path: orgPath('/profile'), route: '/organizations/:organizationId/profile' });
    await screen.findByText('We hire engineers');
    await settle();
    expect(screen.getByText('We hire engineers')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.clear(screen.getByLabelText('Description'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    const body = rec.calls[0].body as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'description')).toBe(true);
    expect(cleared(body.description)).toBe(true);
  });

  it('[TC-FE-EMP-150] clearing a job\'s department on edit sends a clearing value for it', async () => {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    const base = `${API}/organizations/${ORG}/jobs/job-1`;
    let job: EmployerJob = makeJob();
    server.use(
      http.get(base, () => ok({ job })),
      http.put(base, async ({ request }) => {
        const c = await rec.record(request);
        job = { ...job, ...(c.body as Partial<EmployerJob>) };
        return ok({ job });
      }),
      http.get(`${base}/status-history`, () => ok({ history: [], pagination: pagination(0) })),
      http.get(`${base}/hiring-team`, () => ok({ hiringTeam: [] })),
      http.get(`${base}/jd`, () => ok({ current: null, history: [] })),
      http.get(`${base}/jd/intelligence`, () => ok({ snapshot: null, readiness: { jdExists: false, analysisCompleted: false, skillsCompleted: false, competenciesCompleted: false, finalized: false } })),
      http.get(`${API}/organizations/${ORG}/applications`, () => ok({ applications: [], pagination: pagination(0) }))
    );
    const { user, container } = renderWithProviders(<EmployerJobDetailPage />, {
      path: orgPath('/employer/jobs/job-1'),
      route: '/organizations/:organizationId/employer/jobs/:jobId',
    });
    await screen.findByRole('heading', { level: 1, name: 'Senior Backend Engineer' });
    await settle();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(controlAfterLabel(container, 'Department'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    const body = rec.calls[0].body as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'department')).toBe(true);
    expect(cleared(body.department)).toBe(true);
  });

  it('[TC-FE-EMP-151] clearing a candidate\'s headline on edit sends a clearing value for it', async () => {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    const base = `${API}/organizations/${ORG}/candidates/cand-1`;
    let candidate: EmployerCandidate = makeCandidate();
    server.use(
      http.get(base, () => ok({ candidate })),
      http.put(base, async ({ request }) => {
        const c = await rec.record(request);
        candidate = { ...candidate, ...(c.body as Partial<EmployerCandidate>) };
        return ok({ candidate });
      }),
      http.get(`${base}/resumes`, () => ok({ current: null, history: [] })),
      http.get(`${base}/resumes/analysis`, () => ok({ analysis: null })),
      http.get(`${base}/source-attributions`, () => ok({ attributions: [] })),
      http.get(`${API}/organizations/${ORG}/applications`, () => ok({ applications: [], pagination: pagination(0) }))
    );
    const { user, container } = renderWithProviders(<EmployerCandidateDetailPage />, {
      path: orgPath('/employer/candidates/cand-1'),
      route: '/organizations/:organizationId/employer/candidates/:candidateId',
    });
    await screen.findByRole('heading', { level: 1, name: 'Kabir Mehta' });
    await settle();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(controlAfterLabel(container, 'Headline'));
    await user.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    const body = rec.calls[0].body as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'headline')).toBe(true);
    expect(cleared(body.headline)).toBe(true);
  });
});
