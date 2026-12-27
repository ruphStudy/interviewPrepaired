/**
 * QA Phase 2 (group H, M12/M16) — institute student interview assignments
 * (12D/12E): bulk assign with per-row results, list filters/pagination,
 * start (exactly one ORGANIZATION credit, one real uploaded-mode Interview,
 * idempotent and race-safe), failure rollback/refund, cancel lifecycle, role
 * permissions and cross-tenant isolation.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUser, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import Organization, { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import { IUser } from '../../../src/models/user.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import QuestionSet from '../../../src/models/QuestionSet.model';
import Interview from '../../../src/models/interview.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { InstituteStudentStatus } from '../../../src/constants/instituteStudent';
import { InstituteInterviewTemplateStatus } from '../../../src/constants/instituteInterviewTemplate';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { InstituteStudentInterviewAssignmentStatus } from '../../../src/constants/instituteStudentInterviewAssignment';

const asgPath = (orgId: string) => `/api/v1/organizations/${orgId}/interview-assignments`;

interface InstituteCtx {
  org: IOrganization;
  owner: IUser;
  ownerMember: IOrganizationMember;
  ownerToken: string;
  templateId: string;
}

let inst: InstituteCtx;
let trainerToken: string;
let memberToken: string;
let other: InstituteCtx;

async function institute(questionLimit = 2): Promise<InstituteCtx> {
  const { organization, owner, ownerMember } = await createOrganization({ type: OrganizationType.INSTITUTE });
  const set = await QuestionSet.create({
    userId: owner._id,
    organizationId: organization._id,
    name: 'QA set',
    source: 'manual',
    questions: [
      { questionText: 'Explain the difference between a process and a thread.' },
      { questionText: 'What is a database index and when would you add one?' },
      { questionText: 'Describe how HTTP caching headers work.' },
    ],
  });
  const template = await InstituteInterviewTemplate.create({
    organizationId: organization._id,
    name: 'QA mock interview',
    questionSetId: set._id,
    interviewConfig: { questionLimit },
    status: InstituteInterviewTemplateStatus.ACTIVE,
  });
  return { org: organization, owner, ownerMember, ownerToken: await tokenFor(owner), templateId: template._id.toString() };
}

async function student(ctx: InstituteCtx, options: { linked?: boolean; status?: InstituteStudentStatus; courseId?: Types.ObjectId } = {}): Promise<string> {
  const user = options.linked === false ? undefined : await createUser({ label: 'student' });
  const row = await InstituteStudent.create({
    organizationId: ctx.org._id,
    firstName: 'Sam',
    lastName: 'Student',
    userId: user?._id,
    status: options.status ?? InstituteStudentStatus.ACTIVE,
    courseId: options.courseId,
  });
  return row._id.toString();
}

async function assignOne(ctx: InstituteCtx, studentId: string, token = ctx.ownerToken): Promise<string> {
  const res = await api().post(asgPath(ctx.org._id.toString())).set(authHeader(token)).send({ templateId: ctx.templateId, studentIds: [studentId] }).expect(200);
  expect(res.body.data.results[0].status).toBe('assigned');
  return res.body.data.results[0].assignmentId;
}

beforeAll(async () => {
  inst = await institute();
  const trainer = await createUserWithToken({ label: 'asgn-trainer' });
  await addMember(inst.org, trainer.user, OrganizationMemberRole.TRAINER);
  trainerToken = trainer.token;
  const member = await createUserWithToken({ label: 'asgn-member' });
  await addMember(inst.org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  other = await institute();
});

describe('Assigning (12D)', () => {
  it('[TC-ASGN-001] owner bulk-assigns; duplicate ids are processed once; one ASSIGNED row per student, attributed to the assigner', async () => {
    const s1 = await student(inst);
    const s2 = await student(inst);
    const res = await api()
      .post(asgPath(inst.org._id.toString()))
      .set(authHeader(inst.ownerToken))
      .send({ templateId: inst.templateId, studentIds: [s1, s2, s1], dueAt: '2030-01-31T00:00:00.000Z', instructions: '  Practise first  ' })
      .expect(200);
    expect(res.body.data).toMatchObject({ total: 2, assigned: 2, failed: 0 });
    const rows = await InstituteStudentInterviewAssignment.find({ organizationId: inst.org._id, studentId: { $in: [s1, s2] } }).lean();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ status: 'assigned', instructions: 'Practise first' });
      expect(row.assignedByMembershipId.toString()).toBe(inst.ownerMember._id.toString());
      expect(row.dueAt?.toISOString()).toBe('2030-01-31T00:00:00.000Z');
    }
  });

  it('[TC-ASGN-002] per-row failures never abort the others: duplicate active assignment, other-org, inactive and scope-mismatched students', async () => {
    const dup = await student(inst);
    await assignOne(inst, dup);
    const inactive = await student(inst, { status: InstituteStudentStatus.INACTIVE });
    const foreign = await student(other);
    const fresh = await student(inst);
    const res = await api().post(asgPath(inst.org._id.toString())).set(authHeader(trainerToken)).send({ templateId: inst.templateId, studentIds: [dup, foreign, inactive, fresh] }).expect(200);
    expect(res.body.data).toMatchObject({ total: 4, assigned: 1, failed: 3 });
    const byId = Object.fromEntries(res.body.data.results.map((r: { studentId: string; status: string; error?: string }) => [r.studentId, [r.status, r.error]]));
    expect(byId).toEqual({
      [dup]: ['failed', 'This student already has an active assignment for this template'],
      [foreign]: ['failed', 'Student not found'],
      [inactive]: ['failed', 'Student is not active'],
      [fresh]: ['assigned', undefined],
    });
    expect(await InstituteStudentInterviewAssignment.countDocuments({ studentId: foreign })).toBe(0);
    const scoped = await InstituteInterviewTemplate.create({ organizationId: inst.org._id, name: 'Course scoped', questionSetId: new Types.ObjectId(), courseId: new Types.ObjectId() });
    const mismatch = await api().post(asgPath(inst.org._id.toString())).set(authHeader(inst.ownerToken)).send({ templateId: scoped._id.toString(), studentIds: [fresh] }).expect(200);
    expect(mismatch.body.data.results[0]).toMatchObject({ status: 'failed', error: "Student's course does not match the template's course" });
  });

  it('[TC-ASGN-003] request validation: forged server fields, empty/oversized lists, bad ids; inactive or foreign templates', async () => {
    const s = await student(inst);
    for (const body of [
      { templateId: inst.templateId, studentIds: [s], status: 'completed' },
      { templateId: inst.templateId, studentIds: [s], organizationId: other.org._id.toString() },
      { templateId: inst.templateId, studentIds: [] },
      { templateId: inst.templateId, studentIds: ['nope'] },
      { studentIds: [s] },
      { templateId: inst.templateId, studentIds: Array.from({ length: 201 }, () => new Types.ObjectId().toString()) },
    ]) {
      const res = await api().post(asgPath(inst.org._id.toString())).set(authHeader(inst.ownerToken)).send(body);
      expect(res.status).toBe(400);
    }
    const archived = await InstituteInterviewTemplate.create({ organizationId: inst.org._id, name: 'Old', questionSetId: new Types.ObjectId(), status: InstituteInterviewTemplateStatus.INACTIVE });
    const r1 = await api().post(asgPath(inst.org._id.toString())).set(authHeader(inst.ownerToken)).send({ templateId: archived._id.toString(), studentIds: [s] }).expect(400);
    expect(r1.body.message).toBe('Template is not active');
    await api().post(asgPath(inst.org._id.toString())).set(authHeader(inst.ownerToken)).send({ templateId: other.templateId, studentIds: [s] }).expect(404);
    expect(await InstituteStudentInterviewAssignment.countDocuments({ studentId: s })).toBe(0);
  });

  it('[TC-ASGN-004] list filters by student, template and status and paginates with correct totals; a trainer can list, a plain member cannot (QA-BL-434)', async () => {
    const s = await student(inst);
    const id = await assignOne(inst, s);
    // QA-BL-434 (QA-6C): student assignment records need candidates:view — listed as the trainer; a member is 403.
    await api().get(asgPath(inst.org._id.toString())).set(authHeader(memberToken)).query({ studentId: s }).expect(403);
    const byStudent = await api().get(asgPath(inst.org._id.toString())).set(authHeader(trainerToken)).query({ studentId: s }).expect(200);
    expect(byStudent.body.data.assignments.map((a: { assignmentId: string }) => a.assignmentId)).toEqual([id]);
    const total = await InstituteStudentInterviewAssignment.countDocuments({ organizationId: inst.org._id, status: InstituteStudentInterviewAssignmentStatus.ASSIGNED });
    const page = await api().get(asgPath(inst.org._id.toString())).set(authHeader(trainerToken)).query({ status: 'assigned', templateId: inst.templateId, page: 2, limit: 2 }).expect(200);
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 2, total, pages: Math.ceil(total / 2) });
    expect(page.body.data.assignments.every((a: { status: string }) => a.status === 'assigned')).toBe(true);
    for (const query of [{ page: 0 }, { limit: 101 }, { status: 'done' }, { studentId: 'x' }]) {
      const res = await api().get(asgPath(inst.org._id.toString())).set(authHeader(memberToken)).query(query);
      expect({ query, status: res.status }).toEqual({ query, status: 400 });
    }
  });
});

describe('Starting and cancelling (12E)', () => {
  it('[TC-ASGN-005] start consumes exactly one organization credit and creates one uploaded-mode Interview for the linked student', async () => {
    await organizationInterviewCreditService.grantCredits({ organizationId: inst.org._id.toString(), amount: 3, description: 'QA grant' });
    const s = await student(inst);
    const id = await assignOne(inst, s);
    const studentRow = await InstituteStudent.findById(s).lean();
    const res = await api().post(`${asgPath(inst.org._id.toString())}/${id}/start`).set(authHeader(trainerToken)).expect(200);
    expect(res.body.data.assignment).toMatchObject({ assignmentId: id, status: 'in_progress' });
    const interview = await Interview.findById(res.body.data.assignment.interviewId).lean();
    expect(interview).toMatchObject({ interviewMode: 'uploaded', status: 'in-progress', topic: 'QA mock interview', totalQuestions: 2 });
    expect(interview?.userId?.toString()).toBe(studentRow!.userId!.toString());
    expect(interview?.organizationId?.toString()).toBe(inst.org._id.toString());
    expect(await organizationInterviewCreditService.getBalance(inst.org._id.toString())).toBe(2);
    const consumes = await OrganizationInterviewCreditLedger.find({ organizationId: inst.org._id, type: 'CONSUME', referenceId: id }).lean();
    expect(consumes).toHaveLength(1);

    const again = await api().post(`${asgPath(inst.org._id.toString())}/${id}/start`).set(authHeader(inst.ownerToken)).expect(200);
    expect(again.body.data.assignment.interviewId).toBe(res.body.data.assignment.interviewId);
    expect(await organizationInterviewCreditService.getBalance(inst.org._id.toString())).toBe(2);
  });

  it('[TC-ASGN-006] concurrent starts of one assignment create exactly one Interview and consume exactly one credit', async () => {
    const before = await organizationInterviewCreditService.getBalance(inst.org._id.toString());
    const s = await student(inst);
    const id = await assignOne(inst, s);
    const results = await Promise.all([1, 2, 3].map(() => api().post(`${asgPath(inst.org._id.toString())}/${id}/start`).set(authHeader(inst.ownerToken))));
    expect(results.filter((r) => r.status >= 500)).toHaveLength(0);
    const studentRow = await InstituteStudent.findById(s).lean();
    expect(await Interview.countDocuments({ userId: studentRow!.userId })).toBe(1);
    expect(await organizationInterviewCreditService.getBalance(inst.org._id.toString())).toBe(before - 1);
    expect((await InstituteStudentInterviewAssignment.findById(id).lean())?.interviewId).toBeDefined();
  });

  it('[TC-ASGN-007] with no organization credits, start is 402; nothing is created and the assignment returns to assigned', async () => {
    const poor = await institute();
    const s = await student(poor);
    const id = await assignOne(poor, s);
    const res = await api().post(`${asgPath(poor.org._id.toString())}/${id}/start`).set(authHeader(poor.ownerToken)).expect(402);
    expect(res.body.code).toBe('INSUFFICIENT_INTERVIEW_CREDITS'); // QA-BL-317 (QA-5B): one shared insufficient-credit code
    expect(await InstituteStudentInterviewAssignment.findById(id).lean()).toMatchObject({ status: 'assigned' });
    expect(await Interview.countDocuments({ organizationId: poor.org._id })).toBe(0);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: poor.org._id })).toBe(0);
  });

  it('[TC-ASGN-008] a student without a linked user cannot be started (400); no credit is consumed and the claim is reverted', async () => {
    const before = await organizationInterviewCreditService.getBalance(inst.org._id.toString());
    const s = await student(inst, { linked: false });
    const id = await assignOne(inst, s);
    const res = await api().post(`${asgPath(inst.org._id.toString())}/${id}/start`).set(authHeader(inst.ownerToken)).expect(400);
    expect(res.body.message).toBe('Student is not linked to a user account');
    expect(await organizationInterviewCreditService.getBalance(inst.org._id.toString())).toBe(before);
    expect((await InstituteStudentInterviewAssignment.findById(id).lean())?.status).toBe('assigned');
  });

  it('[TC-ASGN-009] cancel: assigned -> cancelled, repeat is idempotent, a cancelled assignment cannot start, an in-progress one cannot be cancelled', async () => {
    const s = await student(inst);
    const id = await assignOne(inst, s);
    const c1 = await api().post(`${asgPath(inst.org._id.toString())}/${id}/cancel`).set(authHeader(trainerToken)).expect(200);
    const c2 = await api().post(`${asgPath(inst.org._id.toString())}/${id}/cancel`).set(authHeader(trainerToken)).expect(200);
    expect([c1.body.data.assignment.status, c2.body.data.assignment.status]).toEqual(['cancelled', 'cancelled']);
    const st = await api().post(`${asgPath(inst.org._id.toString())}/${id}/start`).set(authHeader(inst.ownerToken)).expect(409);
    expect(st.body.message).toBe('Assignment has been cancelled');

    const s2 = await student(inst);
    const started = await assignOne(inst, s2);
    await api().post(`${asgPath(inst.org._id.toString())}/${started}/start`).set(authHeader(inst.ownerToken)).expect(200);
    const res = await api().post(`${asgPath(inst.org._id.toString())}/${started}/cancel`).set(authHeader(inst.ownerToken)).expect(409);
    expect(res.body.message).toBe('Assignment cannot be cancelled while in_progress');
    // A cancelled assignment frees the slot: the same student/template can be assigned again.
    await assignOne(inst, s);
  });

  it('[TC-ASGN-010] a member can neither read an assignment (QA-BL-434) nor assign, start or cancel; the trainer reads it', async () => {
    const s = await student(inst);
    const id = await assignOne(inst, s);
    // QA-BL-434 (QA-6C): a plain member no longer reads student assignment records.
    await api().get(`${asgPath(inst.org._id.toString())}/${id}`).set(authHeader(memberToken)).expect(403);
    const got = await api().get(`${asgPath(inst.org._id.toString())}/${id}`).set(authHeader(trainerToken)).expect(200);
    expect(got.body.data.assignment).toMatchObject({ assignmentId: id, studentId: s, templateId: inst.templateId, status: 'assigned' });
    await api().post(asgPath(inst.org._id.toString())).set(authHeader(memberToken)).send({ templateId: inst.templateId, studentIds: [s] }).expect(403);
    await api().post(`${asgPath(inst.org._id.toString())}/${id}/start`).set(authHeader(memberToken)).expect(403);
    await api().post(`${asgPath(inst.org._id.toString())}/${id}/cancel`).set(authHeader(memberToken)).expect(403);
    expect((await InstituteStudentInterviewAssignment.findById(id).lean())?.status).toBe('assigned');
  });

  it('[TC-ASGN-011] another institute cannot read, start or cancel the assignment through its own path (404); malformed id is 400', async () => {
    const s = await student(inst);
    const id = await assignOne(inst, s);
    await api().get(`${asgPath(other.org._id.toString())}/${id}`).set(authHeader(other.ownerToken)).expect(404);
    await api().post(`${asgPath(other.org._id.toString())}/${id}/start`).set(authHeader(other.ownerToken)).expect(404);
    await api().post(`${asgPath(other.org._id.toString())}/${id}/cancel`).set(authHeader(other.ownerToken)).expect(404);
    await api().get(`${asgPath(inst.org._id.toString())}/${id}`).set(authHeader(other.ownerToken)).expect(403);
    await api().get(`${asgPath(inst.org._id.toString())}/not-an-id`).set(authHeader(inst.ownerToken)).expect(400);
    expect((await InstituteStudentInterviewAssignment.findById(id).lean())?.status).toBe('assigned');
  });

  it('[TC-ASGN-012] assignments are institute-only (company 400) and an archived institute is read-only (409 on writes)', async () => {
    const company = await createOrganization({ type: OrganizationType.COMPANY });
    const res = await api().get(asgPath(company.organization._id.toString())).set(authHeader(await tokenFor(company.owner))).expect(400);
    expect(res.body.message).toBe('This organization is not an institute');
    const arch = await institute();
    const s = await student(arch);
    const id = await assignOne(arch, s);
    await Organization.updateOne({ _id: arch.org._id }, { $set: { status: OrganizationStatus.ARCHIVED } });
    await api().get(asgPath(arch.org._id.toString())).set(authHeader(arch.ownerToken)).expect(200);
    await api().post(asgPath(arch.org._id.toString())).set(authHeader(arch.ownerToken)).send({ templateId: arch.templateId, studentIds: [s] }).expect(409);
    await api().post(`${asgPath(arch.org._id.toString())}/${id}/cancel`).set(authHeader(arch.ownerToken)).expect(409);
  });
});
