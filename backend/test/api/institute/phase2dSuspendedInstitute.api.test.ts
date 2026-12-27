/**
 * Phase 2D — QA-BL-138 (module M08): a SUSPENDED institute cannot initiate a NEW assessment from the student portal.
 *
 * Approved policy: "Suspended organizations cannot initiate new assessments. Existing in-progress journeys stay
 * unchanged pending a product decision." POST /student-portal/assignments/:id/start has no organization middleware,
 * so before the fix a student of a suspended institute could start an assignment: an Interview was created and an
 * organization credit consumed. The refusal reuses the candidate-safe 409 ASSESSMENT_UNAVAILABLE of the public
 * employer assessment flow (the suspension is never revealed). An attempt that already started before the
 * suspension can still be resumed/answered (pinned current behaviour), and ARCHIVED behaviour is unchanged.
 *
 * AI: answer evaluation goes to this file's own loopback instance of the local OpenAI mock (no paid call possible).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import Interview from '../../../src/models/interview.model';
import Organization from '../../../src/models/Organization.model';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import {
  ASSESSMENT_UNAVAILABLE_CODE,
  ASSESSMENT_UNAVAILABLE_MESSAGE,
} from '../../../src/services/PublicEmployerInterviewInvitationService';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { api } from '../helpers/app';
import { authHeader, createUser, tokenFor } from '../helpers/factories';
import {
  as,
  assignInterview,
  createBatch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  grantInstituteCredits,
  instituteCreditBalance,
  InstituteWorld,
  Json,
  markAccountProvisionedBy,
} from './fixtures';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface MockServer {
  baseURL: string;
  addFixture(f: Json): void;
  close(): Promise<void>;
}

let mock: MockServer;
let previousBase: string | undefined;

beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  mock.addFixture({
    match: /IMPORTANT: For EACH dimension, provide/,
    content: JSON.stringify({
      dimensions: [
        { name: 'technical', label: 'Technical Knowledge', score: 8, description: 'Accuracy' },
        { name: 'problemSolving', label: 'Problem Solving', score: 7, description: 'Approach' },
        { name: 'communication', label: 'Communication', score: 6, description: 'Clarity' },
        { name: 'confidence', label: 'Confidence', score: 9, description: 'Presence' },
      ],
      overallScore: 7.5,
      strengths: ['Clear structure'],
      weaknesses: ['Limited depth'],
      suggestions: ['Add examples'],
      missingPoints: [],
    }),
  });
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});

interface World {
  world: InstituteWorld;
  token: string;
  templateId: string;
  studentId: string;
}

/** An institute with one linked student, a 2-question template and `credits` organization credits. */
async function suspendedWorld(credits: number): Promise<World> {
  const world = await createInstituteWorld();
  const course = await createCourse(world, { name: 'P2D course' });
  const batch = await createBatch(world, course.id, { name: 'P2D batch' });
  const { templateId } = await createTemplate(world, { batchId: batch.id });
  const user = await markAccountProvisionedBy(world, await createUser({ label: 'p2d-student' })); // QA-BL-009
  const student = await createStudent(world, { firstName: 'P2D', email: user.email, batchId: batch.id });
  await grantInstituteCredits(world, credits);
  return { world, token: await tokenFor(user), templateId, studentId: student.id };
}

const setStatus = (w: World, status: OrganizationStatus) => Organization.updateOne({ _id: w.world.organization._id }, { $set: { status } });
const start = (token: string, assignmentId: string) =>
  api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
const orgInterviews = (w: World) => Interview.countDocuments({ organizationId: w.world.organization._id });

describe('QA-BL-138: a suspended institute cannot initiate a new student assessment', () => {
  it('[TC-INST-P2D-001] a student of a SUSPENDED institute starting an assignment gets the candidate-safe 409 ASSESSMENT_UNAVAILABLE; no Interview is created, no credit consumed, the assignment stays assigned', async () => {
    const w = await suspendedWorld(3);
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    await setStatus(w, OrganizationStatus.SUSPENDED);

    const res = await start(w.token, assignmentId);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ASSESSMENT_UNAVAILABLE_CODE);
    expect(res.body.message).toBe(ASSESSMENT_UNAVAILABLE_MESSAGE);
    expect(JSON.stringify(res.body).toLowerCase()).not.toContain('suspend');

    expect(await orgInterviews(w)).toBe(0);
    expect(await instituteCreditBalance(w.world)).toBe(3);
    const ledger = await organizationInterviewCreditService.getLedger(w.world.orgId);
    expect(ledger.transactions.map((t) => t.type)).toEqual(['GRANT']);
    const assignment = await InstituteStudentInterviewAssignment.findById(assignmentId).lean();
    expect(assignment!.status).toBe('assigned');
    expect(assignment!.interviewId).toBeUndefined();

    // Reads stay allowed while suspended.
    const detail = await api().get(`/api/v1/student-portal/assignments/${assignmentId}`).set(authHeader(w.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.assignment.status).toBe('assigned');
  });

  it('[TC-INST-P2D-002] after the institute is reactivated the same assignment starts normally: one Interview, exactly one credit consumed', async () => {
    const w = await suspendedWorld(3);
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    await setStatus(w, OrganizationStatus.SUSPENDED);
    expect((await start(w.token, assignmentId)).status).toBe(409);

    await setStatus(w, OrganizationStatus.ACTIVE);
    const res = await start(w.token, assignmentId);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ assignmentId, status: 'in_progress' });
    expect(res.body.data.interviewId).toEqual(expect.any(String));
    expect(await orgInterviews(w)).toBe(1);
    expect(await instituteCreditBalance(w.world)).toBe(2);
  });

  it('[TC-INST-P2D-003] an attempt started BEFORE the suspension continues unchanged: the idempotent re-start returns the same Interview, the session is readable and answering still works (evaluation held, QA-BL-130), with no extra credit or Interview', async () => {
    const w = await suspendedWorld(3);
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    const started = await start(w.token, assignmentId);
    expect(started.status).toBe(200);
    const interviewId = started.body.data.interviewId as string;
    await setStatus(w, OrganizationStatus.SUSPENDED);

    const again = await start(w.token, assignmentId);
    expect(again.status).toBe(200);
    expect(again.body.data.interviewId).toBe(interviewId);

    const session = await api().get(`/api/v1/student-portal/assignments/${assignmentId}/session`).set(authHeader(w.token));
    expect(session.status).toBe(200);
    expect(session.body.data.session).toMatchObject({ interviewId, status: 'in-progress' });

    const answer = await api()
      .post('/api/v1/interview/answer')
      .set(authHeader(w.token))
      .send({ interviewId, questionNumber: 1, answer: 'A closure keeps access to its lexical scope after the outer function returns.' });
    expect(answer.status).toBe(200);
    // QA-6B (QA-BL-130, approved): the answer is saved but its AI evaluation is HELD until reactivation (previously
    // pinned as evaluated immediately, score 7.5). See qa6bSuspendedEvaluationHold.api.test.ts for the release.
    expect(answer.body.data.evaluationHeld).toBe(true);
    const interview = await Interview.findById(interviewId).lean();
    expect(interview!.questions[0].answerText).toBeTruthy();
    expect(interview!.questions[0].evaluation).toBeUndefined();
    expect(interview!.evaluationHold).toMatchObject({ status: 'held', reason: 'organization_suspended' });

    expect(await orgInterviews(w)).toBe(1);
    expect(await instituteCreditBalance(w.world)).toBe(2);
  });

  it('[TC-INST-P2D-004] other assignments of the same student stay unstartable while suspended even when another attempt is in progress', async () => {
    const w = await suspendedWorld(3);
    const [first] = await assignInterview(w.world, w.templateId, [w.studentId]);
    const extra = await createTemplate(w.world, {}, { name: 'P2D second mock' });
    const [second] = await assignInterview(w.world, extra.templateId, [w.studentId]);
    expect((await start(w.token, first)).status).toBe(200);
    await setStatus(w, OrganizationStatus.SUSPENDED);

    const res = await start(w.token, second);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ASSESSMENT_UNAVAILABLE_CODE);
    expect(await orgInterviews(w)).toBe(1);
    expect(await instituteCreditBalance(w.world)).toBe(2);
  });

  it('[TC-INST-P2D-005] the institute admin start route is also refused while suspended (organization read-only middleware), with no Interview or credit change', async () => {
    const w = await suspendedWorld(3);
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    await setStatus(w, OrganizationStatus.SUSPENDED);
    const res = await as(w.world.owner.token).post(`${w.world.base}/interview-assignments/${assignmentId}/start`);
    expect(res.status).toBe(409);
    expect(await orgInterviews(w)).toBe(0);
    expect(await instituteCreditBalance(w.world)).toBe(3);
  });

  it('[TC-INST-P2D-006] ARCHIVED behaviour is unchanged: the student start is still 409 "Organization is archived" with no Interview or credit change', async () => {
    const w = await suspendedWorld(3);
    const [assignmentId] = await assignInterview(w.world, w.templateId, [w.studentId]);
    await setStatus(w, OrganizationStatus.ARCHIVED);
    const res = await start(w.token, assignmentId);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Organization is archived');
    expect(res.body.code).not.toBe(ASSESSMENT_UNAVAILABLE_CODE);
    expect(await orgInterviews(w)).toBe(0);
    expect(await instituteCreditBalance(w.world)).toBe(3);
  });
});
