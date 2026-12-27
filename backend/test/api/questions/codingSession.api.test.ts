/**
 * QA Phase 2, group D — coding assessment session, employer side and candidate (public token) side:
 *   POST/GET /api/v1/organizations/:organizationId/interviews/:interviewId/coding-session
 *   GET  /api/v1/public/employer-interview-invitations/:token/session/coding
 *   PUT  /api/v1/public/employer-interview-invitations/:token/session/coding/:codingQuestionId/draft
 *   POST /api/v1/public/employer-interview-invitations/:token/session/coding/:codingQuestionId/submit
 *
 * Works on real hiring-assessment interview records (see fixtures.hiringChain). Proves the employer can attach only
 * READY questions of its own organization, the list freezes once the candidate starts, the candidate sees question
 * content and SAMPLE test cases only (hidden test data never appears in any candidate response), draft upsert, the
 * three-attempt submission cap, progression to "submitted", and token handling (unknown/revoked/expired/not accepted).
 * No code is executed in this file.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import EmployerCodingAssessmentSession from '../../../src/models/EmployerCodingAssessmentSession.model';
import EmployerCodingSubmission from '../../../src/models/EmployerCodingSubmission.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import Interview from '../../../src/models/interview.model';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import { OrganizationType } from '../../../src/constants/organization';
import { HIDDEN_INPUT, HIDDEN_OUTPUT, hiringChain, orgWithStaff, OrgWithStaff, rawToken, seedCodingQuestion } from './fixtures';
import { InterviewStatus } from '../../../src/constants/interview';

const sessionUrl = (orgId: string, interviewId: Types.ObjectId | string) => `/api/v1/organizations/${orgId}/interviews/${interviewId}/coding-session`;
const pub = (token: string) => `/api/v1/public/employer-interview-invitations/${token}/session/coding`;

let acme: OrgWithStaff;
let rival: OrgWithStaff;

beforeAll(async () => {
  acme = await orgWithStaff(OrganizationType.COMPANY);
  rival = await orgWithStaff(OrganizationType.COMPANY);
});

/** A hiring chain plus `n` READY questions on the same job. */
async function assessment(n = 1) {
  const chain = await hiringChain(acme.organization, acme.owner.member);
  const questions = [];
  for (let i = 0; i < n; i++) {
    questions.push((await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId, { title: `Problem ${i + 1}` })).question);
  }
  return { chain, questions, ids: questions.map((q) => q._id.toString()) };
}

/** Attaches the questions through the model (setup only) so a test can spend its request budget on the behaviour under test. */
const attach = (chain: { interviewId: Types.ObjectId; applicationId: Types.ObjectId; jobId: Types.ObjectId }, ids: string[]) =>
  EmployerCodingAssessmentSession.create({
    organizationId: acme.organization._id,
    applicationId: chain.applicationId,
    jobId: chain.jobId,
    interviewId: chain.interviewId,
    sessionVersion: 'coding-assessment-session-v1',
    questionIds: ids.map((id) => new Types.ObjectId(id)),
  });

describe('Coding session — employer configuration', () => {
  it('[TC-CODE-020] the owner attaches READY questions to a hiring interview; the session is persisted not_started and readable by a recruiter, not by a plain member (QA-BL-006)', async () => {
    const { chain, ids } = await assessment(2);
    const res = await api().post(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.owner.token)).send({ codingQuestionIds: ids });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ configured: true, status: 'not_started', totalQuestions: 2, currentQuestionIndex: 0 });
    expect(res.body.data.questions.map((q: { codingQuestionId: string; title: string }) => [q.codingQuestionId, q.title])).toEqual([
      [ids[0], 'Problem 1'],
      [ids[1], 'Problem 2'],
    ]);
    const stored = await EmployerCodingAssessmentSession.findOne({ interviewId: chain.interviewId }).lean();
    expect(stored!.questionIds.map(String)).toEqual(ids);
    expect(stored!.applicationId.toString()).toBe(chain.applicationId.toString());

    // QA-BL-006 (Phase 2D policy): candidate coding data needs candidates:view; a plain member is refused.
    await api().get(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.member.token)).expect(403);
    const read = await api().get(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.recruiter.token));
    expect(read.status).toBe(200);
    expect(read.body.data.totalQuestions).toBe(2);
  });

  it('[TC-CODE-021] before the candidate starts, a recruiter can replace the list; there is still exactly one session for the interview', async () => {
    const { chain, ids } = await assessment(3);
    await attach(chain, ids.slice(0, 2));
    const res = await api().post(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.recruiter.token)).send({ codingQuestionIds: [ids[2]] });
    expect(res.status).toBe(200);
    expect(res.body.data.totalQuestions).toBe(1);
    const sessions = await EmployerCodingAssessmentSession.find({ interviewId: chain.interviewId }).lean();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].questionIds.map(String)).toEqual([ids[2]]);
  });

  it('[TC-CODE-022] a session is only built from READY questions of the same organization, without duplicates, 1 to 5 of them', async () => {
    const { chain, ids } = await assessment(1);
    const draftQ = (await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId, { status: 'draft' })).question._id.toString();
    const archivedQ = (await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId, { status: 'archived' })).question._id.toString();
    const rivalJob = new Types.ObjectId();
    const foreignQ = (await seedCodingQuestion(rival.organization, rival.owner.member, rivalJob)).question._id.toString();
    const url = sessionUrl(acme.orgId, chain.interviewId);
    const send = (codingQuestionIds: unknown) => api().post(url).set(authHeader(acme.owner.token)).send({ codingQuestionIds });

    const draft = await send([ids[0], draftQ]);
    const archived = await send([archivedQ]);
    const foreign = await send([foreignQ]);
    const dup = await send([ids[0], ids[0]]);
    const tooMany = await send(Array.from({ length: 6 }, () => new Types.ObjectId().toString()));
    const empty = await send([]);
    expect([draft.status, archived.status, foreign.status, dup.status, tooMany.status, empty.status]).toEqual([400, 400, 404, 400, 400, 400]);
    expect(draft.body.message).toBe('All selected coding questions must be status "ready".');
    expect(dup.body.message).toBe('Duplicate coding question IDs are not allowed.');
    expect(await EmployerCodingAssessmentSession.countDocuments({ interviewId: chain.interviewId })).toBe(0);
  });

  it('[TC-CODE-023] a member cannot configure (403); a practice interview or another organization\'s interview is 404', async () => {
    const { chain, ids } = await assessment(1);
    expect((await api().post(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.member.token)).send({ codingQuestionIds: ids })).status).toBe(403);
    const practice = await Interview.create({ organizationId: acme.organization._id, userId: acme.owner.user._id, topic: 'Practice', difficulty: 'beginner', experienceYears: 1, totalQuestions: 1, currentQuestion: 1, status: InterviewStatus.IN_PROGRESS });
    expect((await api().post(sessionUrl(acme.orgId, practice._id)).set(authHeader(acme.owner.token)).send({ codingQuestionIds: ids })).status).toBe(404);
    const rivalChain = await hiringChain(rival.organization, rival.owner.member);
    expect((await api().post(sessionUrl(acme.orgId, rivalChain.interviewId)).set(authHeader(acme.owner.token)).send({ codingQuestionIds: ids })).status).toBe(404);
    expect((await api().get(sessionUrl(rival.orgId, chain.interviewId)).set(authHeader(rival.owner.token))).status).toBe(404);
    expect(await EmployerCodingAssessmentSession.countDocuments({ interviewId: { $in: [chain.interviewId, practice._id, rivalChain.interviewId] } })).toBe(0);
  });

  it('[TC-CODE-024] GET before configuration is {configured:false} and creates nothing', async () => {
    const { chain } = await assessment(0);
    const res = await api().get(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.recruiter.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ configured: false });
    expect(await EmployerCodingAssessmentSession.countDocuments({ interviewId: chain.interviewId })).toBe(0);
  });
});

describe('Coding session — candidate view and hidden test data', () => {
  it('[TC-CODE-025] the candidate\'s first GET starts the session; it lists the questions with SAMPLE test cases only — hidden inputs/outputs, weights and test-case ids never appear', async () => {
    const { chain, ids } = await assessment(2);
    await attach(chain, ids);
    const res = await api().get(pub(chain.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'in_progress', totalQuestions: 2, currentQuestionIndex: 0 });
    const first = res.body.data.questions[0];
    expect(first).toMatchObject({ id: ids[0], title: 'Problem 1', supportedLanguages: ['javascript', 'python'], timeLimitMs: 2000, draft: null, submissions: [] });
    expect(first.examples).toEqual([{ input: '1 2', output: '3' }]);
    expect(first.progress).toEqual({ index: 0, submittedAttemptCount: 0, maxAttempts: 3 });

    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain(HIDDEN_INPUT);
    expect(raw).not.toContain(HIDDEN_OUTPUT);
    expect(raw).not.toMatch(/"weight"|"type":"hidden"|testCaseId|organizationId|applicationId|candidateId/);

    const stored = await EmployerCodingAssessmentSession.findOne({ interviewId: chain.interviewId }).lean();
    expect(stored!.status).toBe('in_progress');
    expect(stored!.startedAt).toBeInstanceOf(Date);
  });

  it('[TC-CODE-026] once the candidate has started, the employer can no longer change the question list (409) and it is unchanged', async () => {
    const { chain, ids } = await assessment(2);
    await attach(chain, [ids[0]]);
    expect((await api().get(pub(chain.token))).status).toBe(200);
    const res = await api().post(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.owner.token)).send({ codingQuestionIds: [ids[1]] });
    expect(res.status).toBe(409);
    expect((await EmployerCodingAssessmentSession.findOne({ interviewId: chain.interviewId }).lean())!.questionIds.map(String)).toEqual([ids[0]]);
  });

  it('[TC-CODE-027] without a configured coding session the candidate gets {configured:false}', async () => {
    const { chain } = await assessment(0);
    const res = await api().get(pub(chain.token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ configured: false });
  });

  it('[TC-CODE-028] token handling: a too-short token is 400; unknown tokens, revoked and not-yet-accepted invitations are the same 404; an expired active invitation is 410', async () => {
    const revoked = await hiringChain(acme.organization, acme.owner.member, { invitationStatus: EmployerInterviewInvitationStatus.REVOKED });
    const active = await hiringChain(acme.organization, acme.owner.member, { invitationStatus: EmployerInterviewInvitationStatus.ACTIVE });
    const expired = await hiringChain(acme.organization, acme.owner.member, { invitationStatus: EmployerInterviewInvitationStatus.ACTIVE, expiresAt: new Date(Date.now() - 60_000) });
    const responses = [
      await api().get(pub('short')),
      await api().get(pub(rawToken())),
      await api().get(pub(revoked.token)),
      await api().get(pub(active.token)),
    ];
    expect(responses.map((r) => r.status)).toEqual([400, 404, 404, 404]);
    expect(new Set(responses.slice(1).map((r) => r.body.message))).toEqual(new Set(['Invitation not found']));
    const gone = await api().get(pub(expired.token));
    expect(gone.status).toBe(410);
    expect((await EmployerInterviewInvitation.findById(expired.invitationId).lean())!.status).toBe('expired');
  });
});

describe('Coding session — drafts and submissions', () => {
  it('[TC-CODE-029] saving a draft twice upserts a single draft row; the candidate view returns the latest draft', async () => {
    const { chain, ids } = await assessment(1);
    await attach(chain, ids);
    await api().get(pub(chain.token));
    const url = `${pub(chain.token)}/${ids[0]}/draft`;
    const first = await api().put(url).send({ language: 'python', sourceCode: 'print(1)' });
    const second = await api().put(url).send({ language: 'javascript', sourceCode: 'console.log(3)' });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.data.questions[0].draft).toMatchObject({ language: 'javascript', sourceCode: 'console.log(3)' });
    const drafts = await EmployerCodingSubmission.find({ interviewId: chain.interviewId, status: 'draft' }).lean();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ attemptNumber: 0, language: 'javascript', sourceCode: 'console.log(3)' });
  });

  it('[TC-CODE-030] draft/submit validation: an unsupported language is 400, empty source is 400, a question outside the session is 404; nothing is stored', async () => {
    const { chain, ids } = await assessment(1);
    const outside = (await seedCodingQuestion(acme.organization, acme.owner.member, chain.jobId)).question._id.toString();
    await attach(chain, ids);
    await api().get(pub(chain.token));
    const lang = await api().put(`${pub(chain.token)}/${ids[0]}/draft`).send({ language: 'typescript', sourceCode: 'let a = 1;' });
    const empty = await api().post(`${pub(chain.token)}/${ids[0]}/submit`).send({ language: 'python', sourceCode: '' });
    const foreign = await api().post(`${pub(chain.token)}/${outside}/submit`).send({ language: 'python', sourceCode: 'print(1)' });
    expect([lang.status, empty.status, foreign.status]).toEqual([400, 400, 404]);
    expect(lang.body.message).toBe('This language is not supported for this question.');
    expect(await EmployerCodingSubmission.countDocuments({ interviewId: chain.interviewId })).toBe(0);
  });

  it('[TC-CODE-031] submitting is refused (409) before the candidate has opened the session (not started)', async () => {
    const { chain, ids } = await assessment(1);
    await attach(chain, ids);
    const res = await api().post(`${pub(chain.token)}/${ids[0]}/submit`).send({ language: 'python', sourceCode: 'print(1)' });
    expect(res.status).toBe(409);
    expect(await EmployerCodingSubmission.countDocuments({ interviewId: chain.interviewId })).toBe(0);
  });

  it('[TC-CODE-032] each submit is a new immutable attempt; the 4th attempt on a question is 409; attempts 1..3 are stored in order with their own code', async () => {
    const { chain, ids } = await assessment(2);
    await attach(chain, ids);
    await api().get(pub(chain.token));
    const url = `${pub(chain.token)}/${ids[0]}/submit`;
    const statuses = [];
    for (let i = 1; i <= 4; i++) {
      statuses.push((await api().post(url).send({ language: 'python', sourceCode: `print(${i})` })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 409]);
    const attempts = await EmployerCodingSubmission.find({ codingQuestionId: ids[0], interviewId: chain.interviewId }).sort({ attemptNumber: 1 }).lean();
    expect(attempts.map((a) => [a.attemptNumber, a.status, a.sourceCode])).toEqual([
      [1, 'submitted', 'print(1)'],
      [2, 'submitted', 'print(2)'],
      [3, 'submitted', 'print(3)'],
    ]);
    const session = await EmployerCodingAssessmentSession.findOne({ interviewId: chain.interviewId }).lean();
    expect(session!.status).toBe('in_progress');
    expect(session!.currentQuestionIndex).toBe(1);
  });

  it('[TC-CODE-033] submitting every question moves the session to submitted; afterwards drafts and submits are 409; the employer sees each attempt with its code', async () => {
    const { chain, ids } = await assessment(2);
    await attach(chain, ids);
    await api().get(pub(chain.token));
    expect((await api().post(`${pub(chain.token)}/${ids[0]}/submit`).send({ language: 'python', sourceCode: 'a = 1' })).status).toBe(200);
    const last = await api().post(`${pub(chain.token)}/${ids[1]}/submit`).send({ language: 'javascript', sourceCode: 'const b = 2;' });
    expect(last.status).toBe(200);
    expect(last.body.data.status).toBe('submitted');
    expect(last.body.data.submittedAt).toBeDefined();

    expect((await api().put(`${pub(chain.token)}/${ids[0]}/draft`).send({ language: 'python', sourceCode: 'late' })).status).toBe(409);
    expect((await api().post(`${pub(chain.token)}/${ids[0]}/submit`).send({ language: 'python', sourceCode: 'late' })).status).toBe(409);

    const employer = await api().get(sessionUrl(acme.orgId, chain.interviewId)).set(authHeader(acme.recruiter.token));
    expect(employer.body.data.status).toBe('submitted');
    expect(employer.body.data.questions.map((q: { submissions: Array<{ sourceCode: string }> }) => q.submissions.map((s) => s.sourceCode))).toEqual([['a = 1'], ['const b = 2;']]);
  });

  it('[TC-CODE-034] two submits fired in parallel never produce duplicate attempt numbers, and every stored attempt corresponds to a 200 response', async () => {
    const { chain, ids } = await assessment(2);
    await attach(chain, ids);
    await api().get(pub(chain.token));
    const url = `${pub(chain.token)}/${ids[0]}/submit`;
    const responses = await Promise.all([api().post(url).send({ language: 'python', sourceCode: 'x = 1' }), api().post(url).send({ language: 'python', sourceCode: 'x = 2' })]);
    const ok = responses.filter((r) => r.status === 200).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    expect(responses.every((r) => r.status < 500)).toBe(true);
    const attempts = await EmployerCodingSubmission.find({ codingQuestionId: ids[0], interviewId: chain.interviewId, status: { $ne: 'draft' } }).lean();
    expect(attempts).toHaveLength(ok);
    expect(attempts.map((a) => a.attemptNumber).sort()).toEqual(Array.from({ length: ok }, (_, i) => i + 1));
  });

  it('[TC-CODE-035] one candidate\'s token cannot reach another candidate\'s session: the question id of another interview\'s session is 404', async () => {
    const a = await assessment(1);
    const b = await assessment(1);
    await attach(a.chain, a.ids);
    await attach(b.chain, b.ids);
    await api().get(pub(a.chain.token));
    const res = await api().post(`${pub(a.chain.token)}/${b.ids[0]}/submit`).send({ language: 'python', sourceCode: 'print(0)' });
    expect(res.status).toBe(404);
    expect(await EmployerCodingSubmission.countDocuments({ interviewId: { $in: [a.chain.interviewId, b.chain.interviewId] } })).toBe(0);
  });
});
