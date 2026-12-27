/**
 * Phase 2D (QA-BL-030) — behavioural replacements for guarantees that were previously protected only by
 * source-text / router-stack assertions:
 *   - src/models/__tests__/employerCandidateStaffIsolation.structural.test.ts (candidate never becomes staff)
 *   - src/routes/__tests__/employerPeople.routes.security.test.ts and institutePeople.routes.security.test.ts
 *     (the upload routes carry the size-bounded multer layer)
 *   - src/routes/__tests__/candidatePortal.routes.security.test.ts (portal is read-only)
 *   - src/routes/__tests__/organizationProvisioning.routes.security.test.ts (no owner-reachable
 *     suspend / reactivate / change-owner / owner-invitation equivalent)
 * The structural tests are kept; these exercise the same guarantees over real HTTP and an isolated in-memory
 * database, so they still hold if the source is reformatted and fail if the behaviour regresses.
 * The OpenAI endpoint is the loopback mock from ../assessments/fixtures; emails are captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUser, tokenFor, authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { companyWithStaff, as, csv } from '../employer/fixtures';
import { Types } from 'mongoose';
import { answerAll, createEmployer, invitedApplication, pub, startAssessment, startHiringAIMock } from '../assessments/fixtures';
import Interview from '../../../src/models/interview.model';
import { InterviewPurpose } from '../../../src/constants/interview';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import Organization from '../../../src/models/Organization.model';
import { User } from '../../../src/models/user.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { MAX_PEOPLE_IMPORT_FILE_SIZE_BYTES } from '../../../src/constants/institutePeopleImport';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

/** Org routes a non-member must never reach, read through the member-less user's own token. */
async function expectNoStaffAccess(orgBase: string, token: string): Promise<void> {
  for (const path of ['/candidates', '/members', '/jobs']) {
    const res = await api().get(`${orgBase}${path}`).set(authHeader(token));
    expect({ path, status: res.status }).toEqual({ path, status: 403 });
  }
}

describe('M10 Employer candidates never become staff (behavioural, replaces source-text checks)', () => {
  it('[TC-SEC-P2D-001] the compiled EmployerCandidate schema has no account, role or permission path, and its only OrganizationMember reference is createdByMembershipId', () => {
    const schema = EmployerCandidate.schema;
    const paths = Object.keys(schema.paths);
    expect(paths.filter((p) => /^(userId|user|role|roles|permissions?|membershipId|memberId)$/i.test(p))).toEqual([]);
    const memberRefs = paths.filter((p) => (schema.paths[p] as unknown as { options?: { ref?: unknown } }).options?.ref === 'OrganizationMember');
    expect(memberRefs).toEqual(['createdByMembershipId']);
  });

  it('[TC-SEC-P2D-002] creating a candidate for a registered non-member\'s email (with injected userId/role/permissions) stores none of them, creates no membership or invitation, and the user still has no staff access', async () => {
    const c = await companyWithStaff();
    const person = await createUser({ label: 'p2d-cand-user' });
    const personToken = await tokenFor(person);
    const res = await api()
      .post(`${c.base}/candidates`)
      .set(as(c.staff.recruiter))
      .send({ firstName: 'Ina', lastName: 'Jected', email: person.email, userId: person._id.toString(), role: 'admin', permissions: ['members:manage'] });
    expect(res.status).toBe(201);

    const stored = await EmployerCandidate.findById(res.body.data.candidate.id).lean();
    expect(stored).not.toBeNull();
    for (const key of ['userId', 'role', 'permissions']) expect(Object.prototype.hasOwnProperty.call(stored, key)).toBe(false);
    expect(stored!.createdByMembershipId.toString()).toBe(c.staff.recruiter.member._id.toString());

    expect(await OrganizationMember.countDocuments({ organizationId: c.organization._id, userId: person._id })).toBe(0);
    expect(await OrganizationInvitation.countDocuments({ organizationId: c.organization._id, email: person.email })).toBe(0);
    await expectNoStaffAccess(c.base, personToken);
  });

  it('[TC-SEC-P2D-003] a committed people import of a CANDIDATE row for a registered user creates only a candidate record: no membership, no invitation, no email, no staff access', async () => {
    const c = await companyWithStaff();
    const person = await createUser({ label: 'p2d-import-user' });
    const personToken = await tokenFor(person);
    const file = csv([
      ['name', 'email', 'userType'],
      ['Imogen Port', person.email, 'CANDIDATE'],
    ]);
    const res = await api()
      .post(`${c.base}/employer-people/import/commit`)
      .set(as(c.staff.owner))
      .attach('file', file, { filename: 'people.csv', contentType: 'text/csv' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 1, invited: 0, conflict: 0, failed: 0 });

    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id, email: person.email })).toBe(1);
    expect(await OrganizationMember.countDocuments({ organizationId: c.organization._id, userId: person._id })).toBe(0);
    expect(await OrganizationInvitation.countDocuments({ organizationId: c.organization._id, email: person.email })).toBe(0);
    expect(mail.to(person.email)).toHaveLength(0);
    await expectNoStaffAccess(c.base, personToken);
  });
});

describe('M15 Public assessment token is the only credential (behavioural, replaces source-text checks)', () => {
  let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
  beforeAll(async () => {
    ai = await startHiringAIMock();
  });
  afterAll(async () => ai.restore());

  it('[TC-SEC-P2D-004] the public invitation routes run no staff authentication: a garbage or a staff bearer token changes nothing, and the invited registered user gains no membership or staff access', async () => {
    const employer = await createEmployer('QA P2D Token Employer');
    const candidateUser = await createUser({ label: 'p2d-invitee' });
    const candidateToken = await tokenFor(candidateUser);
    const app = await invitedApplication(employer, mail, { email: candidateUser.email });

    const plain = await api().get(pub(app.token));
    expect(plain.status).toBe(200);
    // `protect` would answer 401 for an invalid bearer token; the public route never runs it.
    const garbage = await api().get(pub(app.token)).set({ Authorization: 'Bearer not-a-real-jwt' });
    expect(garbage.status).toBe(200);
    expect(garbage.body.data.invitation).toEqual(plain.body.data.invitation);
    // A staff session grants nothing extra on the public surface: an unknown token is still the generic 404.
    const staffOnUnknown = await api().get(pub('a'.repeat(64))).set(authHeader(employer.ownerToken));
    expect(staffOnUnknown.status).toBe(404);

    expect((await api().post(pub(app.token, '/accept')).send({})).status).toBe(200);
    expect(await OrganizationMember.countDocuments({ organizationId: employer.organization._id, userId: candidateUser._id })).toBe(0);
    await expectNoStaffAccess(employer.base, candidateToken);
  });

  it('[TC-SEC-P2D-010] answering and completing a hiring assessment with the token makes no AI call and writes no evaluation (no B2C adaptive pipeline); the purpose stays hiring_assessment', async () => {
    const employer = await createEmployer('QA P2D Pipeline Employer');
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    const callsBefore = ai.mock.calls.length;

    await answerAll(app.token);
    expect((await api().post(pub(app.token, '/session/complete')).send({})).status).toBe(200);

    expect(ai.mock.calls.length).toBe(callsBefore);
    const interview = await Interview.findOne({ employerApplicationId: new Types.ObjectId(app.applicationId) }).lean();
    expect(interview).not.toBeNull();
    expect(String(interview!.purpose)).toBe(InterviewPurpose.HIRING_ASSESSMENT);
    expect(interview!.questions.length).toBeGreaterThan(0);
    for (const q of interview!.questions) {
      expect(q.answerText).toBeTruthy();
      expect(q.evaluation).toBeUndefined();
    }
  });
});

describe('M18 Upload routes are size-bounded (behavioural, replaces the multer-layer stack checks)', () => {
  const oversized = () => Buffer.alloc(MAX_PEOPLE_IMPORT_FILE_SIZE_BYTES + 1, 0x61);

  it('[TC-SEC-P2D-005] employer people import preview and commit refuse a file over the limit with 413 FILE_TOO_LARGE and import nothing', async () => {
    const c = await companyWithStaff();
    for (const kind of ['preview', 'commit']) {
      const res = await api()
        .post(`${c.base}/employer-people/import/${kind}`)
        .set(as(c.staff.owner))
        .attach('file', oversized(), { filename: 'people.csv', contentType: 'text/csv' });
      expect({ kind, status: res.status, code: res.body.code }).toEqual({ kind, status: 413, code: 'FILE_TOO_LARGE' });
    }
    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id })).toBe(0);
    expect(await OrganizationInvitation.countDocuments({ organizationId: c.organization._id, email: { $ne: c.staff.owner.user.email } })).toBe(0);
  });

  it('[TC-SEC-P2D-006] institute people import preview and commit refuse a file over the limit with 413 FILE_TOO_LARGE and import nothing', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const usersBefore = await User.countDocuments({});
    for (const kind of ['preview', 'commit']) {
      const res = await api()
        .post(`${inst.base}/people/import/${kind}`)
        .set(as(inst.staff.owner))
        .attach('file', oversized(), { filename: 'people.csv', contentType: 'text/csv' });
      expect({ kind, status: res.status, code: res.body.code }).toEqual({ kind, status: 413, code: 'FILE_TOO_LARGE' });
    }
    expect(await InstituteStudent.countDocuments({ organizationId: inst.organization._id })).toBe(0);
    expect(await User.countDocuments({})).toBe(usersBefore);
  });
});

describe('M18 Route surface (behavioural, replaces router-stack checks)', () => {
  const ROUTE_NOT_FOUND = /^Route \S+ not found$/;

  it('[TC-SEC-P2D-007] the candidate portal has no mutation endpoint: POST/PUT/PATCH/DELETE on every portal path are 404 for an authenticated user', async () => {
    const user = await createUser({ label: 'p2d-portal' });
    const token = await tokenFor(user);
    const paths = ['/api/v1/candidate-portal/dashboard', '/api/v1/candidate-portal/assessments', '/api/v1/candidate-portal/assessments/507f1f77bcf86cd799439011', '/api/v1/candidate-portal/history'];
    for (const path of paths) {
      for (const method of ['post', 'put', 'patch', 'delete'] as const) {
        const res = await api()[method](path).set(authHeader(token)).send({});
        // The app's catch-all "Route ... not found": no handler is registered for this method at all.
        expect({ path, method, status: res.status, unrouted: ROUTE_NOT_FOUND.test(res.body.message) }).toEqual({ path, method, status: 404, unrouted: true });
      }
      // ...while the read endpoint itself is routed (an unknown invitation id is a handler 404, not the catch-all).
      const read = await api().get(path).set(authHeader(token));
      expect({ path, unrouted: read.status === 404 && ROUTE_NOT_FOUND.test(read.body.message) }).toEqual({ path, unrouted: false });
    }
  });

  it('[TC-SEC-P2D-008] an organization owner has no owner-reachable suspend / reactivate / change-owner / owner-invitation endpoint, and the organization is unchanged', async () => {
    const c = await companyWithStaff();
    const other = await createUser({ label: 'p2d-new-owner' });
    for (const suffix of ['/suspend', '/reactivate', '/change-owner', '/owner-invitation', '/owner-invitation/resend', '/owner-invitation/revoke']) {
      const res = await api().post(`${c.base}${suffix}`).set(as(c.staff.owner)).send({ newOwnerUserId: other._id.toString(), reason: 'QA' });
      expect({ suffix, status: res.status, unrouted: ROUTE_NOT_FOUND.test(res.body.message) }).toEqual({ suffix, status: 404, unrouted: true });
    }
    // The Super Admin equivalents refuse the organization owner (not an admin).
    const adminSuspend = await api().post(`/api/v1/admin/organizations/${c.orgId}/suspend`).set(as(c.staff.owner)).send({ reason: 'QA' });
    expect(adminSuspend.status).toBe(403);

    const org = await Organization.findById(c.organization._id).lean();
    expect(org!.status).toBe(OrganizationStatus.ACTIVE);
    expect(String(org!.ownerUserId)).toBe(c.staff.owner.user._id.toString());
  });
});

