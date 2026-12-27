/**
 * Phase 2D — QA-BL-006: candidate data requires an explicit permission (M10 candidates, M11 applications/assessments).
 *
 * Approved policy: "Candidate data requires explicit appropriate permissions. Organization membership alone must not
 * grant candidate access." Candidate reads moved from organization:view (held by every member) to candidates:view
 * (owner, admin, recruiter, trainer — never a plain member). Candidate writes keep interviews:manage (unchanged).
 * candidates:view is a `:view` permission, so a SUSPENDED/ARCHIVED organization keeps it readable (D6, QA-BL-007).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { OrganizationStatus } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import {
  OrganizationPermission,
  ORGANIZATION_ROLE_PERMISSIONS,
  hasOrganizationPermission,
} from '../../../src/constants/organizationPermissions';
import { employerCandidateService } from '../../../src/services/EmployerCandidateService';
import { employerCandidateResumeService } from '../../../src/services/EmployerCandidateResumeService';
import { companyWithStaff, setOrgStatus, as, createCandidateViaApi, createJobViaApi, setJobStatus, CompanyContext, StaffRole } from './fixtures';

/**
 * Every organization route that exposes candidate PII or candidate-derived data and moved to candidates:view in
 * Phase 2D. Kept as an explicit list (not derived from the router) so a route silently falling back to
 * organization:view is caught here.
 */
const CANDIDATE_READ_ROUTES: string[] = [
  '/candidates',
  '/candidates/:candidateId',
  '/candidates/:candidateId/source-attributions',
  '/candidates/:candidateId/source-attributions/:attributionId',
  '/candidates/:candidateId/resumes',
  '/candidates/:candidateId/resumes/analysis',
  '/candidates/:candidateId/resumes/:resumeSourceId',
  '/candidates/:candidateId/resumes/:resumeSourceId/file',
  '/candidates/:candidateId/resumes/:resumeSourceId/analysis',
  '/candidates/:candidateId/skill-memory',
  '/candidates/:candidateId/skill-evolution',
  '/candidates/:candidateId/talent-profile',
  '/talent/skill-search',
  '/applications',
  '/applications/:applicationId',
  '/applications/:applicationId/timeline',
  '/applications/:applicationId/decisions',
  '/applications/:applicationId/notes',
  '/applications/:applicationId/collaborators',
  '/applications/:applicationId/communications',
  '/applications/:applicationId/screening',
  '/applications/:applicationId/screenings',
  '/applications/:applicationId/screening/score',
  '/applications/:applicationId/screenings/:screeningId/score',
  '/applications/:applicationId/screening/gaps',
  '/applications/:applicationId/screenings/:screeningId/gaps',
  '/applications/:applicationId/skill-graph',
  '/applications/:applicationId/skill-intelligence',
  '/applications/:applicationId/shortlist',
  '/applications/:applicationId/interview-blueprint',
  '/applications/:applicationId/interview-blueprints',
  '/applications/:applicationId/interview-blueprint/rubric',
  '/applications/:applicationId/interview-blueprints/:blueprintId/rubric',
  '/applications/:applicationId/interview-invitation',
  '/applications/:applicationId/interview-session',
  '/applications/:applicationId/interview-session/questions',
  '/applications/:applicationId/interview-session/answers',
  '/applications/:applicationId/interview-session/result',
  '/applications/:applicationId/interview-session/evidence',
  '/applications/:applicationId/interview-session/follow-up-plan',
  '/applications/:applicationId/interview-session/report',
  '/applications/:applicationId/interview-session/report/export',
  '/applications/:applicationId/interview-session/report/reviews',
  '/applications/:applicationId/interview-session/finalization',
  '/applications/:applicationId/workflows/executions',
  '/applications/:applicationId/hiring-outcome',
  '/jobs/:jobId/ranking',
  '/jobs/:jobId/candidate-comparison',
  '/jobs/:jobId/pipeline',
  '/jobs/:jobId/shortlist',
  '/interviews/:interviewId/questions/:questionId/reasoning-signals',
  '/interviews/:interviewId/questions/:questionId/confidence-signals',
  '/interviews/:interviewId/consistency',
  '/interviews/:interviewId/claim-verification',
  '/interviews/:interviewId/reasoning-confidence-aggregate',
  '/interviews/:interviewId/graph',
  '/interviews/:interviewId/questions/:questionIndex/follow-up-route',
  '/interviews/:interviewId/questions/:questionIndex/knowledge-evaluation',
  '/interviews/:interviewId/competency-coverage',
  '/interviews/:interviewId/adaptive-routes',
  '/interviews/:interviewId/scenarios/:scenarioId/responses/:questionSequence/evaluate',
  '/interviews/:interviewId/scenarios/:scenarioId/session',
  '/interviews/:interviewId/scenarios/:scenarioId/report',
  '/interviews/:interviewId/coding-session',
  '/interviews/:interviewId/coding-submissions/:submissionId/execution',
  '/interviews/:interviewId/coding-submissions/:submissionId/evaluate',
  '/interviews/:interviewId/coding-report',
  '/interviews/:interviewId/proctoring-events',
];

/** Organization-level reads a plain member keeps (no candidate PII): the policy must not over-restrict. */
const MEMBER_KEEPS: string[] = [
  '/dashboard',
  '/jobs',
  '/jobs/:jobId',
  '/jobs/:jobId/pipeline-analytics',
  '/collaboration/mentions',
  '/collaboration/notifications',
];

let ctx: CompanyContext;
let ids: Record<string, string>;

function fill(template: string, base: string): string {
  return (
    base +
    template.replace(/:(\w+)/g, (_m, name: string) => {
      if (name === 'questionId' || name === 'questionIndex') return '0';
      if (name === 'questionSequence') return '1';
      return ids[name] ?? new Types.ObjectId().toString();
    })
  );
}

beforeAll(async () => {
  ctx = await companyWithStaff();
  const jobId = await createJobViaApi(ctx, { title: 'P2D Permission Role' });
  await setJobStatus(ctx, jobId, 'open');
  const candidateId = await createCandidateViaApi(ctx, { firstName: 'Priya', lastName: 'Permissions' });
  const app = await api().post(`${ctx.base}/applications`).set(as(ctx.staff.recruiter)).send({ jobId, candidateId });
  if (app.status !== 201) throw new Error(`application create failed: ${app.status} ${JSON.stringify(app.body)}`);
  ids = { jobId, candidateId, applicationId: app.body.data.application.id as string };
});

describe('QA-BL-006 candidates:view permission matrix', () => {
  it('[TC-CAND-PERM-P2D-001] candidates:view is held by owner, admin, recruiter and trainer, never by a plain member, and is a read-only (:view) permission', () => {
    expect(OrganizationPermission.CANDIDATES_VIEW).toBe('candidates:view');
    for (const role of [OrganizationMemberRole.OWNER, OrganizationMemberRole.ADMIN, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.TRAINER]) {
      expect({ role, granted: hasOrganizationPermission(role, OrganizationPermission.CANDIDATES_VIEW) }).toEqual({ role, granted: true });
    }
    expect(hasOrganizationPermission(OrganizationMemberRole.MEMBER, OrganizationPermission.CANDIDATES_VIEW)).toBe(false);
    // Membership alone still grants organization-level reads.
    expect(ORGANIZATION_ROLE_PERMISSIONS[OrganizationMemberRole.MEMBER]).toContain(OrganizationPermission.ORGANIZATION_VIEW);
    // Every role that may write candidates (interviews:manage) can also read them — no write-only role.
    for (const role of Object.values(OrganizationMemberRole)) {
      if (hasOrganizationPermission(role, OrganizationPermission.INTERVIEWS_MANAGE)) {
        expect({ role, canRead: hasOrganizationPermission(role, OrganizationPermission.CANDIDATES_VIEW) }).toEqual({ role, canRead: true });
      }
    }
    expect(OrganizationPermission.CANDIDATES_VIEW.split(':')[1]).toBe('view');
  });

  it('[TC-CAND-PERM-P2D-002] the organization access payload lists candidates:view for a recruiter and omits it for a plain member', async () => {
    const recruiter = await api().get(`${ctx.base}/dashboard`).set(as(ctx.staff.recruiter));
    const member = await api().get(`${ctx.base}/dashboard`).set(as(ctx.staff.member));
    expect(recruiter.status).toBe(200);
    expect(member.status).toBe(200);
    expect(recruiter.body.data.access.permissions).toContain('candidates:view');
    expect(member.body.data.access.permissions).not.toContain('candidates:view');
    expect(member.body.data.access.permissions).toContain('organization:view');
  });
});

describe('QA-BL-006 candidate routes over HTTP', () => {
  it(`[TC-CAND-PERM-P2D-003] a plain member gets 403 on every one of the ${CANDIDATE_READ_ROUTES.length} candidate-data read routes`, async () => {
    const results: Array<{ route: string; status: number }> = [];
    for (const route of CANDIDATE_READ_ROUTES) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().get(fill(route, ctx.base)).set(as(ctx.staff.member));
      results.push({ route, status: res.status });
    }
    expect(results.filter((r) => r.status !== 403)).toEqual([]);
  });

  it('[TC-CAND-PERM-P2D-004] owner, admin, recruiter and trainer pass the guard on every candidate-data read route (never 401/403)', async () => {
    const denied: Array<{ role: StaffRole; route: string; status: number }> = [];
    for (const role of ['owner', 'admin', 'recruiter', 'trainer'] as StaffRole[]) {
      for (const route of CANDIDATE_READ_ROUTES) {
        // eslint-disable-next-line no-await-in-loop
        const res = await api().get(fill(route, ctx.base)).set(as(ctx.staff[role]));
        if (res.status === 401 || res.status === 403) denied.push({ role, route, status: res.status });
      }
    }
    expect(denied).toEqual([]);
  });

  it('[TC-CAND-PERM-P2D-005] recruiter, admin and owner still read real candidate data (list, detail, applications, pipeline, ranking, notes, timeline) with 200', async () => {
    for (const role of ['owner', 'admin', 'recruiter'] as StaffRole[]) {
      const h = as(ctx.staff[role]);
      // eslint-disable-next-line no-await-in-loop
      const list = await api().get(`${ctx.base}/candidates`).set(h);
      expect({ role, status: list.status }).toEqual({ role, status: 200 });
      expect(list.body.data.candidates.map((c: { id: string }) => c.id)).toContain(ids.candidateId);
      // eslint-disable-next-line no-await-in-loop
      const detail = await api().get(`${ctx.base}/candidates/${ids.candidateId}`).set(h);
      expect({ role, status: detail.status, name: detail.body.data?.candidate?.firstName }).toEqual({ role, status: 200, name: 'Priya' });
      for (const path of [
        '/applications',
        `/applications/${ids.applicationId}`,
        `/applications/${ids.applicationId}/notes`,
        `/applications/${ids.applicationId}/timeline`,
        `/jobs/${ids.jobId}/pipeline`,
        `/jobs/${ids.jobId}/ranking`,
        `/candidates/${ids.candidateId}/resumes`,
      ]) {
        // eslint-disable-next-line no-await-in-loop
        expect({ role, path, status: (await api().get(`${ctx.base}${path}`).set(h)).status }).toEqual({ role, path, status: 200 });
      }
    }
  });

  it('[TC-CAND-PERM-P2D-006] a plain member keeps organization-level reads with no candidate PII (dashboard, jobs, pipeline analytics, own mentions and notifications)', async () => {
    for (const route of MEMBER_KEEPS) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().get(fill(route, ctx.base)).set(as(ctx.staff.member));
      expect({ route, status: res.status }).toEqual({ route, status: 200 });
    }
    // The aggregate analytics carries counts only — no candidate identity.
    const analytics = await api().get(`${ctx.base}/jobs/${ids.jobId}/pipeline-analytics`).set(as(ctx.staff.member));
    expect(JSON.stringify(analytics.body)).not.toContain('Priya');
  });

  it('[TC-CAND-PERM-P2D-007] cross-tenant: another organization\'s owner and recruiter get 404 through their own path and 403 through the victim\'s; a stranger gets 403', async () => {
    const other = await companyWithStaff();
    for (const role of ['owner', 'recruiter'] as StaffRole[]) {
      const h = as(other.staff[role]);
      // eslint-disable-next-line no-await-in-loop
      expect((await api().get(`${other.base}/candidates/${ids.candidateId}`).set(h)).status).toBe(404);
      // eslint-disable-next-line no-await-in-loop
      expect((await api().get(`${other.base}/applications/${ids.applicationId}`).set(h)).status).toBe(404);
      // eslint-disable-next-line no-await-in-loop
      expect((await api().get(`${ctx.base}/candidates/${ids.candidateId}`).set(h)).status).toBe(403);
    }
    expect((await api().get(`${ctx.base}/candidates`).set(as(ctx.outsider))).status).toBe(403);
    expect((await api().get(`${ctx.base}/candidates`)).status).toBe(401);
  });

  it('[TC-CAND-PERM-P2D-008] a suspended organization: recruiter reads stay 200, recruiter writes are 409, a plain member is still 403', async () => {
    const s = await companyWithStaff();
    const candidateId = await createCandidateViaApi(s);
    await setOrgStatus(s, OrganizationStatus.SUSPENDED);
    expect((await api().get(`${s.base}/candidates`).set(as(s.staff.recruiter))).status).toBe(200);
    expect((await api().get(`${s.base}/candidates/${candidateId}`).set(as(s.staff.recruiter))).status).toBe(200);
    expect((await api().put(`${s.base}/candidates/${candidateId}`).set(as(s.staff.recruiter)).send({ firstName: 'Changed' })).status).toBe(409);
    expect((await api().get(`${s.base}/candidates`).set(as(s.staff.member))).status).toBe(403);
    expect((await api().get(`${s.base}/candidates/${candidateId}`).set(as(s.staff.member))).status).toBe(403);
  });
});

describe('QA-BL-006 service-level defence in depth', () => {
  it('[TC-CAND-PERM-P2D-009] candidate services re-check candidates:view: a MEMBER role is refused 403 even if a route guard were bypassed', async () => {
    await expect(employerCandidateService.getCandidates(ctx.orgId, OrganizationMemberRole.MEMBER, { page: 1, limit: 10 } as never)).rejects.toMatchObject({ statusCode: 403 });
    await expect(employerCandidateService.getCandidateById(ctx.orgId, OrganizationMemberRole.MEMBER, ids.candidateId)).rejects.toMatchObject({ statusCode: 403 });
    await expect(employerCandidateResumeService.getResumes(ctx.orgId, OrganizationMemberRole.MEMBER, ids.candidateId)).rejects.toMatchObject({ statusCode: 403 });
    const ok = await employerCandidateService.getCandidateById(ctx.orgId, OrganizationMemberRole.RECRUITER, ids.candidateId);
    expect(ok).toMatchObject({ firstName: 'Priya' });
  });
});
