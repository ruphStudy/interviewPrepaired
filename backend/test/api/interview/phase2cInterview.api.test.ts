/**
 * QA Phase 2C, workstream B — regression tests for the B2C practice-interview fixes (module M02).
 *
 * Covers QA-BL-061 (competency coverage), QA-BL-062 (warm-up memory), QA-BL-064 (question-file upload rejections),
 * QA-BL-073 (personal delete scope), QA-BL-074 (final report persistence), QA-BL-085 (report dimension averages),
 * QA-BL-086 (topic bounds) and QA-BL-106 (legacy concurrent answers). Positive, negative and concurrency cases.
 *
 * Real Express app + real services + per-file in-memory MongoDB; AI goes to the deterministic loopback mock in
 * ./fixtures (no paid calls). Many requests per file, so the accepted rate-limit passthrough convention is used.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import InterviewAnswerRecoveryClaim from '../../../src/models/InterviewAnswerRecoveryClaim.model';
import { OrganizationType } from '../../../src/constants/organization';
import { InterviewService } from '../../../src/services/InterviewService';
import {
  AIScript,
  COMPETENCIES,
  PROMPT,
  START_BODY,
  answerHttp,
  answerText,
  balanceOf,
  giveCredits,
  loadInterview,
  runCompletedInterview,
  silenceInfoLogs,
  startHttp,
  startInterviewAI,
  stopInterviewAI,
} from './fixtures';
import { raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';

let ai: AIScript;
silenceInfoLogs();
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => stopInterviewAI(ai));
beforeEach(() => {
  ai.mock.reset();
  ai.installStandardFixtures();
  ai.scores.length = 0;
  ai.delays.length = 0;
  ai.questionsServed = 0;
});
afterEach(() => restoreRaceBarriers());

const PARSE = '/api/v1/interview/parse-question-file';

describe('QA-BL-061 competency coverage', () => {
  it('[TC-IV-ADAPT-030] the demonstrated competency gains the damped coverage (50% analysed -> 15) while the others stay at 0', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-cov-pos' });
    const id = (await startHttp(token, { ...START_BODY, totalQuestions: 3 })).body.data.interview.id;
    expect((await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 })).status).toBe(200);

    const coverage = (await loadInterview(id)).competencyCoverage!;
    const byName = new Map(coverage.items.map((i) => [i.competencyName, i]));
    expect(byName.get(COMPETENCIES[0])!.coveragePercentage).toBe(15);
    expect(byName.get(COMPETENCIES[0])!.lastAssessed).toBe(1);
    for (const other of COMPETENCIES.slice(1)) expect(byName.get(other)!.coveragePercentage).toBe(0);
    expect(coverage.overallCoverage).toBeGreaterThan(0);
    expect(coverage.leastCoveredCompetency).not.toBe(COMPETENCIES[0]);
  });

  it('[TC-IV-ADAPT-031] a malformed coverage reply (no assessedCompetencies) leaves coverage unchanged and the answer still succeeds', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-cov-neg' });
    const id = (await startHttp(token, { ...START_BODY, totalQuestions: 2 })).body.data.interview.id;
    ai.override({ match: PROMPT.coverage, content: JSON.stringify({ unexpected: 'shape' }) });
    expect((await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 })).status).toBe(200);
    const coverage = (await loadInterview(id)).competencyCoverage!;
    expect(coverage.items.every((i) => i.coveragePercentage === 0)).toBe(true);
  });
});

describe('QA-BL-062 warm-up memory', () => {
  const WARM_UP = 'I rewrote our payments gateway and cut API latency by 40 percent.';

  it('[TC-IV-WARM-030] extracted warm-up facts are stored with the warm-up marker (questionNumber 0) and a retry is an idempotent no-op', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-warm-idem' });
    const id = (await startHttp(token)).body.data.interview.id;
    const first = await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: WARM_UP });
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ alreadyAnswered: false });

    const doc = await loadInterview(id);
    expect(doc.interviewPhase).toBe('WARM_UP');
    const items = doc.interviewMemory!.allItems;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.questionNumber === 0)).toBe(true);

    const retry = await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: WARM_UP });
    expect(retry.status).toBe(200);
    expect(retry.body.data).toEqual({ alreadyAnswered: true });
    expect(ai.callsMatching(PROMPT.memory)).toBe(1);
    expect((await loadInterview(id)).interviewMemory!.allItems).toHaveLength(items.length);
  });

  it('[TC-IV-WARM-031] an interview with warm-up memory items can be answered to completion (warm-up facts never break later saves or callbacks)', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-warm-flow' });
    const id = (await startHttp(token, { ...START_BODY, totalQuestions: 3 })).body.data.interview.id;
    expect((await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: WARM_UP })).status).toBe(200);
    for (const n of [1, 2, 3]) {
      const res = await answerHttp(token, { interviewId: id, answer: answerText(n), questionNumber: n });
      expect(res.status).toBe(200);
    }
    const doc = await loadInterview(id);
    expect(doc.questions.filter((q) => q.answerText)).toHaveLength(3);
    expect(['completed', 'evaluated']).toContain(doc.status);
    // No persisted decision may point at a negative source question index.
    for (const q of doc.questions) {
      const source = (q as unknown as { decision?: { sourceQuestionIndex?: number } }).decision?.sourceQuestionIndex;
      if (source !== undefined) expect(source).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('QA-BL-086 topic bounds', () => {
  it('[TC-IV-START-030] a two-character topic ("Go") is stored as given and consumes exactly one credit', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-topic-go' });
    expect(await giveCredits(String(user._id), 1)).toBe(2);
    const res = await startHttp(token, { ...START_BODY, topic: 'Go' });
    expect(res.status).toBe(201);
    expect(res.body.data.interview.topic).toBe('Go');
    expect((await loadInterview(res.body.data.interview.id)).topic).toBe('Go');
    expect(await balanceOf(String(user._id))).toBe(1);
  });

  it.each([
    ['a one-character topic', 'C'],
    ['a 101-character topic', 'T'.repeat(101)],
  ])('[TC-IV-START-031] %s is rejected with 400 before any blueprint AI call and without debiting a credit', async (_label, topic) => {
    const { user, token } = await createUserWithToken({ label: 'p2c-topic-bad' });
    const before = await giveCredits(String(user._id));
    const res = await startHttp(token, { ...START_BODY, topic });
    expect(res.status).toBe(400);
    expect(ai.callsMatching(PROMPT.blueprint)).toBe(0);
    expect(await balanceOf(String(user._id))).toBe(before);
    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-IV-START-032] a direct service call with a one-character topic is refused with 400 before the AI is reached', async () => {
    const { user } = await createUserWithToken({ label: 'p2c-topic-svc' });
    await expect(
      new InterviewService().startInterview({ userId: String(user._id), topic: 'C' as never, difficulty: 'intermediate' as never, experienceYears: 2, totalQuestions: 2 })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(ai.callsMatching(PROMPT.blueprint)).toBe(0);
  });
});

describe('QA-BL-074 / QA-BL-085 final report', () => {
  it('[TC-EVAL-030] a report whose AI reply omits the summary is persisted (evaluated in the database, summary within schema bounds) and generated only once over repeated views', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-report-nosummary' });
    ai.override({ match: PROMPT.finalReport, content: JSON.stringify({ recommendations: ['QA recommendation'], nextSteps: ['QA next step'] }) });
    const id = await runCompletedInterview(token, 1);
    for (let i = 0; i < 3; i++) {
      const res = await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
      expect(res.status).toBe(200);
      expect(res.body.data.report.interview.status).toBe('evaluated');
    }
    const persisted = await Interview.findById(id).lean();
    expect(persisted!.status).toBe('evaluated');
    expect(persisted!.finalReport!.summary.length).toBeGreaterThanOrEqual(50);
    expect(persisted!.finalReport!.summary.length).toBeLessThanOrEqual(2000);
    expect(ai.callsMatching(PROMPT.finalReport)).toBe(1);
  });

  it('[TC-EVAL-031] an over-long summary and empty recommendations from the AI are normalised so the report still saves', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-report-bounds' });
    ai.override({ match: PROMPT.finalReport, content: JSON.stringify({ summary: 'S'.repeat(3000), recommendations: [], nextSteps: [] }) });
    const id = await runCompletedInterview(token, 1);
    expect((await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token))).status).toBe(200);
    const persisted = await Interview.findById(id).lean();
    expect(persisted!.status).toBe('evaluated');
    expect(persisted!.finalReport!.summary).toHaveLength(2000);
    expect(persisted!.finalReport!.recommendations.length).toBeGreaterThanOrEqual(1);
  });

  it('[TC-EVAL-032] when final-report generation fails, the report view reflects the persisted state (completed, no final report) instead of an unsaved result', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-report-fail' });
    ai.override({ match: PROMPT.finalReport, status: 400, error: 'QA final report failure' });
    const id = await runCompletedInterview(token, 1);
    const res = await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    const persisted = await Interview.findById(id).lean();
    expect(res.body.data.report.interview.status).toBe(persisted!.status);
    expect(persisted!.status).toBe('completed');
    expect(res.body.data.report.finalReport).toBeUndefined();
  });

  it('[TC-RPT-030] the report response carries the persisted per-dimension averages (additive finalReport fields)', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-report-avg' });
    ai.scores.push(6, 8);
    const id = await runCompletedInterview(token, 2);
    const res = await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.report.finalReport).toMatchObject({
      averageTechnicalScore: 7,
      averageCommunicationScore: 7,
      averageLeadershipScore: 0,
      averageProblemSolvingScore: 0,
      averageConfidenceScore: 0,
    });
  });
});

describe('QA-BL-073 personal delete scope', () => {
  it('[TC-IV-ISO-030] a user can still delete their own personal practice interview (200, removed)', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-del-own' });
    const id = (await startHttp(token)).body.data.interview.id;
    const res = await api().delete(`/api/v1/interview/${id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(await Interview.findById(id)).toBeNull();
  });

  it('[TC-IV-ISO-031] another user cannot delete a personal interview (404) and an organisation-owned attempt is refused (403); both remain stored', async () => {
    const { token: ownerToken } = await createUserWithToken({ label: 'p2c-del-owner' });
    const { token: otherToken } = await createUserWithToken({ label: 'p2c-del-other' });
    const id = (await startHttp(ownerToken)).body.data.interview.id;
    expect((await api().delete(`/api/v1/interview/${id}`).set(authHeader(otherToken))).status).toBe(404);
    expect(await Interview.findById(id)).not.toBeNull();

    const { user: student, token: studentToken } = await createUserWithToken({ label: 'p2c-del-student' });
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const orgInterview = await new InterviewService().createInstituteUploadedInterview({
      userId: String(student._id),
      organizationId: String(organization._id),
      topic: 'Institute Assessment',
      difficulty: 'intermediate',
      experienceYears: 0,
      questions: [{ questionText: 'Explain normalisation in relational databases.' }],
    });
    const res = await api().delete(`/api/v1/interview/${orgInterview._id}`).set(authHeader(studentToken));
    expect(res.status).toBe(403);
    expect(await Interview.findById(orgInterview._id)).not.toBeNull();
  });
});

describe('QA-BL-106 legacy (questionNumber-less) answer submissions', () => {
  it('[TC-IV-ANS-030] two concurrent legacy submissions: exactly one is applied (200), the other is refused with 409, one evaluation, one answered question', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-legacy-race' });
    const id = (await startHttp(token, { ...START_BODY, totalQuestions: 3 })).body.data.interview.id;
    ai.delays.push({ match: PROMPT.evaluation, ms: 200 });
    // Both requests must pass the "current question unanswered?" read before either creates its submission claim.
    raceBarrier({ model: 'InterviewAnswerRecoveryClaim', op: 'save', isNew: true, where: (d) => sameId((d as unknown as { interviewId: unknown }).interviewId, id) });
    const responses = await Promise.all([
      answerHttp(token, { interviewId: id, answer: answerText(1) }),
      answerHttp(token, { interviewId: id, answer: `${answerText(1)} (double click)` }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.status === 409)!.body.code).toBe('ANSWER_PROCESSING_IN_PROGRESS');
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(1);
    const doc = await loadInterview(id);
    expect(doc.questions.filter((q) => q.answerText)).toHaveLength(1);
    expect(doc.currentQuestion).toBe(2);
    expect(await InterviewAnswerRecoveryClaim.countDocuments({ interviewId: new Types.ObjectId(id) })).toBe(1);
  });

  it('[TC-IV-ANS-031] sequential legacy submissions keep working: each answers the then-current question in order', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-legacy-seq' });
    const id = (await startHttp(token, { ...START_BODY, totalQuestions: 2 })).body.data.interview.id;
    const first = await answerHttp(token, { interviewId: id, answer: answerText(1) });
    expect(first.status).toBe(200);
    expect(first.body.data.interview.currentQuestion).toBe(2);
    const second = await answerHttp(token, { interviewId: id, answer: answerText(2) });
    expect(second.status).toBe(200);
    expect(second.body.data.interview.isCompleted).toBe(true);
    const doc = await loadInterview(id);
    expect(doc.questions.map((q) => q.answerText)).toEqual([answerText(1), answerText(2)]);
  });

  it('[TC-IV-ANS-032] a legacy submission to a completed interview keeps the original 400 response and adds no answer', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-legacy-done' });
    const id = await runCompletedInterview(token, 1);
    const res = await answerHttp(token, { interviewId: id, answer: answerText(9) });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Interview is already completed');
    expect((await loadInterview(id)).questions.filter((q) => q.answerText)).toHaveLength(1);
  });
});

describe('QA-BL-064 question-file upload rejections (interview route)', () => {
  it('[TC-IV-FILE-030] a .pdf declared as text/html (MIME/extension mismatch) is rejected with 400, not parsed', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-file-mime' });
    const res = await api()
      .post(PARSE)
      .set(authHeader(token))
      .attach('file', Buffer.from('<html><body>Q: Why?</body></html>'), { filename: 'questions.pdf', contentType: 'text/html' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Unsupported file type/);
  });

  it.each([
    ['a .csv sent as application/vnd.ms-excel', 'bank.csv', 'application/vnd.ms-excel', 'question,answer\nWhat is a closure?,A function with its scope\n'],
    ['a .txt sent as application/octet-stream', 'bank.txt', 'application/octet-stream', 'Q: What is a closure?\nAnswer: A function with its scope.\n'],
  ])('[TC-IV-FILE-031] %s (a legitimate browser MIME type) is still accepted and parsed', async (_label, filename, contentType, body) => {
    const { token } = await createUserWithToken({ label: 'p2c-file-ok' });
    const res = await api().post(PARSE).set(authHeader(token)).attach('file', Buffer.from(body), { filename, contentType });
    expect(res.status).toBe(200);
    expect(res.body.data.questions[0].questionText).toBe('What is a closure?');
  });
});
