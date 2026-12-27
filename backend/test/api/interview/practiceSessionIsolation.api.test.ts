/**
 * B2C practice interview — session recovery, client telemetry, uploaded-question mode, question-file parsing,
 * per-user isolation and the Super Admin read-only view of a real interview (QA Phase 2, group C, module M02).
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import { InterviewConversationEvent } from '../../../src/models/InterviewConversationEvent.model';
import {
  AIScript,
  PROMPT,
  START_BODY,
  answerHttp,
  answerText,
  balanceOf,
  giveCredits,
  ledgerOf,
  loadInterview,
  silenceInfoLogs,
  startHttp,
  startInterviewAI,
  stopInterviewAI,
} from './fixtures';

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
  ai.questionsServed = 0;
});

const session = (token: string, id: string) => api().get(`/api/v1/interview/${id}/session`).set(authHeader(token));

async function startedInterview(label: string, body: Record<string, unknown> = {}) {
  const { user, token } = await createUserWithToken({ label });
  const res = await startHttp(token, { ...START_BODY, ...body });
  expect(res.status).toBe(201);
  return { user, token, id: res.body.data.interview.id as string };
}

describe('Session recovery after interruption', () => {
  it('[TC-IV-SESS-001] an in-progress interview is resumable at the active question; recovery never leaks expected answers or evaluations and makes no AI or credit change', async () => {
    const { user, token, id } = await startedInterview('sess-resume', { totalQuestions: 3 });
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    ai.mock.reset();
    ai.installStandardFixtures();
    const balance = await balanceOf(String(user._id));

    const res = await session(token, id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      interviewId: id,
      status: 'in-progress',
      interviewMode: 'ai-generated',
      totalQuestions: 3,
      answeredQuestions: 1,
      currentQuestionIndex: 1,
      resumable: true,
      reportAvailable: false,
      progress: { answered: 1, total: 3, percentage: 33 },
    });
    const doc = await loadInterview(id);
    expect(res.body.data.currentQuestion.questionText).toBe(doc.questions[1].questionText);
    expect(JSON.stringify(res.body)).not.toMatch(/evaluation|modelAnswer|referenceAnswer|answerText/);
    expect(ai.mock.calls).toHaveLength(0);
    expect(await balanceOf(String(user._id))).toBe(balance);
  });

  it('[TC-IV-SESS-002] a stale persisted question pointer (interrupted write) is repaired to the first unanswered question, and answering continues from there', async () => {
    const { token, id } = await startedInterview('sess-repair', { totalQuestions: 3 });
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    await Interview.updateOne({ _id: id }, { $set: { currentQuestion: 1 } }); // simulate a crash that lost the pointer move

    const res = await session(token, id);
    expect(res.body.data).toMatchObject({ currentQuestionIndex: 1, resumable: true });
    expect((await loadInterview(id)).currentQuestion).toBe(2);
    const next = await answerHttp(token, { interviewId: id, answer: answerText(2), questionNumber: 2 });
    expect(next.status).toBe(200);
    expect(next.body.data.interview.currentQuestion).toBe(3);
  });

  it('[TC-IV-SESS-003] a paused interview (stored state; pause/resume is not implemented) is reported as not resumable and refuses answers', async () => {
    const { token, id } = await startedInterview('sess-paused');
    await Interview.updateOne({ _id: id }, { $set: { status: 'paused' } });
    const res = await session(token, id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'paused', resumable: false, reportAvailable: false, currentQuestion: null });
    const answer = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(answer.status).toBe(400);
    expect(answer.body.message).toMatch(/not ready to accept answers \(status: paused\)/);
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(0);
  });

  it('[TC-IV-SESS-004] inconsistent in-progress records are refused with 409 instead of being "repaired" with new AI questions', async () => {
    const { token, id } = await startedInterview('sess-inconsistent', { totalQuestions: 2 });
    await Interview.updateOne({ _id: id }, { $set: { questions: [] } });
    const empty = await session(token, id);
    expect(empty.status).toBe(409);
    expect(empty.body.message).toMatch(/inconsistent state/);
    expect(ai.callsMatching(PROMPT.question)).toBe(1);
  });

  it('[TC-IV-SESS-005] session ids are validated (400 malformed, 404 unknown) and the route requires authentication', async () => {
    const { token } = await createUserWithToken({ label: 'sess-ids' });
    expect((await session(token, 'nope')).status).toBe(400);
    expect((await session(token, new Types.ObjectId().toString())).status).toBe(404);
    expect((await api().get(`/api/v1/interview/${new Types.ObjectId()}/session`)).status).toBe(401);
  });
});

describe('Client telemetry', () => {
  it('[TC-IV-TEL-001] allow-listed client events are stored (origin client, sanitised data); unknown event types and non-scalar data are dropped; the response is 202', async () => {
    const { token, id } = await startedInterview('tel-ok');
    const res = await api()
      .post(`/api/v1/interview/${id}/client-telemetry`)
      .set(authHeader(token))
      .send({
        events: [
          { eventType: 'TTS_PLAYBACK_STARTED', questionNumber: 1, data: { voice: 'en-IN', ms: 120, nested: { a: 1 } } },
          { eventType: 'ANSWER_ROUND_TRIP_MEASURED', questionNumber: 1, data: { ms: 900 } },
          { eventType: 'NOT_A_REAL_EVENT', data: { x: 'y' } },
          { eventType: 'INTERVIEW_COMPLETED' }, // server-only event type: never accepted from the client
        ],
      });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ accepted: true });
    const events = await InterviewConversationEvent.find({ interviewId: new Types.ObjectId(id), origin: 'client' }).sort({ eventType: 1 }).lean();
    expect(events.map((e) => e.eventType)).toEqual(['ANSWER_ROUND_TRIP_MEASURED', 'TTS_PLAYBACK_STARTED']);
    const tts = events.find((e) => e.eventType === 'TTS_PLAYBACK_STARTED')!;
    expect(tts.data).toEqual({ voice: 'en-IN', ms: '120' });
    expect(await InterviewConversationEvent.countDocuments({ interviewId: new Types.ObjectId(id), eventType: 'INTERVIEW_COMPLETED' })).toBe(0);
  });

  it('[TC-IV-TEL-002] telemetry payload validation: more than 50 events or a non-array is 400', async () => {
    const { token, id } = await startedInterview('tel-invalid');
    const tooMany = Array.from({ length: 51 }, () => ({ eventType: 'TTS_PLAYBACK_STARTED' }));
    expect((await api().post(`/api/v1/interview/${id}/client-telemetry`).set(authHeader(token)).send({ events: tooMany })).status).toBe(400);
    expect((await api().post(`/api/v1/interview/${id}/client-telemetry`).set(authHeader(token)).send({ events: 'x' })).status).toBe(400);
    expect(await InterviewConversationEvent.countDocuments({ interviewId: new Types.ObjectId(id), origin: 'client' })).toBe(0);
  });
});

describe('Per-user isolation of practice interviews', () => {
  it('[TC-IV-ISO-001] another individual user cannot read, answer, warm up, export, delete or inject telemetry into someone else\'s interview, and the owner\'s record is unchanged', async () => {
    const { token: ownerToken, id } = await startedInterview('iso-owner', { totalQuestions: 2 });
    const { token: other } = await createUserWithToken({ label: 'iso-intruder' });
    const before = await Interview.findById(id).lean();

    expect((await session(other, id)).status).toBe(404);
    expect((await answerHttp(other, { interviewId: id, answer: answerText(1), questionNumber: 1 })).status).toBe(404);
    expect((await answerHttp(other, { interviewId: id, answer: answerText(1) })).status).toBe(404);
    expect((await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(other)).send({ answer: 'intruder warm-up' })).status).toBe(404);
    expect((await api().get(`/api/v1/interview/report/${id}`).set(authHeader(other))).status).toBe(404);
    expect((await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(other))).status).toBe(404);
    expect((await api().delete(`/api/v1/interview/${id}`).set(authHeader(other))).status).toBe(404);
    const tel = await api().post(`/api/v1/interview/${id}/client-telemetry`).set(authHeader(other)).send({ events: [{ eventType: 'TTS_PLAYBACK_STARTED' }] });
    expect(tel.status).toBe(202); // fail-open by design, but nothing is recorded
    expect(await InterviewConversationEvent.countDocuments({ interviewId: new Types.ObjectId(id), origin: 'client' })).toBe(0);

    const after = await Interview.findById(id).lean();
    expect(after!.questions[0].answerText).toBeUndefined();
    expect(after!.warmUpAnsweredAt).toBeUndefined();
    expect(after!.updatedAt).toEqual(before!.updatedAt);
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(0);
    // The owner still has full access.
    expect((await session(ownerToken, id)).status).toBe(200);
  });

  it('[TC-IV-ISO-002] a Super Admin gets no access to a user\'s interview through the practice routes (owner-scoped), but can read its AI usage through the admin route; an individual user cannot', async () => {
    const { token: ownerToken, id } = await startedInterview('iso-admin-owner', { totalQuestions: 1 });
    await answerHttp(ownerToken, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    const { token: admin } = await createUserWithToken({ label: 'iso-superadmin', role: 'admin' });

    expect((await session(admin, id)).status).toBe(404);
    expect((await api().get(`/api/v1/interview/report/${id}`).set(authHeader(admin))).status).toBe(404);

    const usage = await api().get(`/api/v1/admin/usage/interview/${id}`).set(authHeader(admin));
    expect(usage.status).toBe(200);
    const doc = await Interview.findById(id).select('aiUsage userId').lean();
    expect(usage.body.data).toMatchObject({ interviewId: id, userId: String(doc!.userId), callCount: doc!.aiUsage!.calls.length });
    expect(usage.body.data.callCount).toBeGreaterThanOrEqual(3); // first question, evaluation, memory/coverage extraction

    expect((await api().get(`/api/v1/admin/usage/interview/${id}`).set(authHeader(ownerToken))).status).toBe(403);
  });
});

describe('Uploaded-question mode (questions supplied in the request)', () => {
  const uploaded = [
    { questionText: 'Explain the difference between let and const.' },
    { questionText: 'What is a closure in JavaScript?', referenceAnswer: 'A closure is a function bundled with references to its surrounding lexical scope.' },
    { questionText: 'How does Array.prototype.map differ from forEach?' },
    { questionText: '  what is a closure in   JavaScript?  ' }, // duplicate after normalisation
  ];
  // totalQuestions is sent explicitly: omitting it ("use all questions") is QA-BL-063 (see the defects file).
  const uploadedBody = { interviewMode: 'uploaded', questions: uploaded, topic: 'JavaScript', difficulty: 'beginner', experienceYears: 1, totalQuestions: 3 };

  it('[TC-IV-UPL-001] starting from supplied questions de-duplicates them, stores them in order with reference answers, makes no question-generation AI call and debits one credit', async () => {
    const { user, token } = await createUserWithToken({ label: 'upl-start' });
    const res = await startHttp(token, uploadedBody);
    expect(res.status).toBe(201);
    expect(res.body.data.interview).toMatchObject({ totalQuestions: 3, status: 'in-progress', currentQuestion: { questionNumber: 1, questionText: uploaded[0].questionText } });
    expect(res.body.data.interview.warmUpPrompt).toBeUndefined();
    expect(ai.callsMatching(PROMPT.question)).toBe(0);
    expect(ai.callsMatching(PROMPT.blueprint)).toBe(0);

    const doc = await loadInterview(res.body.data.interview.id);
    expect(doc.interviewMode).toBe('uploaded');
    expect(doc.questions.map((q) => q.questionText)).toEqual(uploaded.slice(0, 3).map((q) => q.questionText));
    expect(doc.questions[1]).toMatchObject({ questionSource: 'uploaded', answerSource: 'uploaded', referenceAnswer: uploaded[1].referenceAnswer });
    expect(doc.questions[0].referenceAnswer).toBeUndefined();
    expect(await ledgerOf(String(user._id), 'CONSUME')).toHaveLength(1);
    expect(await balanceOf(String(user._id))).toBe(0);
  });

  it('[TC-IV-UPL-002] an uploaded interview runs to completion on the stored questions: the evaluator gets the reference answer, no question is generated, the report keeps the uploaded reference and generates a model answer only where none exists', async () => {
    const { token } = await createUserWithToken({ label: 'upl-flow' });
    const start = await startHttp(token, uploadedBody);
    const id = start.body.data.interview.id;
    for (let n = 1; n <= 3; n++) {
      const res = await answerHttp(token, { interviewId: id, answer: answerText(n), questionNumber: n });
      expect(res.status).toBe(200);
      if (n < 3) expect(res.body.data.nextQuestion.question).toBe(uploaded[n].questionText);
    }
    expect(ai.callsMatching(PROMPT.question)).toBe(0);
    const evalPrompts = ai.mock.calls
      .map((c) => (c.body?.messages ?? []).map((m) => m.content ?? '').join('\n'))
      .filter((t) => PROMPT.evaluation.test(t));
    expect(evalPrompts).toHaveLength(3);
    expect(evalPrompts[1]).toContain(`Reference Answer: "${uploaded[1].referenceAnswer}"`);
    expect(evalPrompts[0]).not.toContain('Reference Answer:');

    const report = await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    expect(report.status).toBe(200);
    const qs = report.body.data.report.questions;
    expect(qs[1]).toMatchObject({ answerSource: 'uploaded', referenceAnswer: uploaded[1].referenceAnswer, modelAnswer: uploaded[1].referenceAnswer });
    expect(qs[0]).toMatchObject({ answerSource: 'ai-generated', modelAnswer: expect.stringContaining('QA model answer') });
    expect(ai.callsMatching(PROMPT.modelAnswer)).toBe(2);
    expect(report.body.data.report.interview.status).toBe('evaluated');
  });

  it('[TC-IV-UPL-003] totalQuestions selects the first N supplied questions in order when shuffle is off', async () => {
    const { token } = await createUserWithToken({ label: 'upl-subset' });
    const res = await startHttp(token, { ...uploadedBody, totalQuestions: 2 });
    expect(res.status).toBe(201);
    const doc = await loadInterview(res.body.data.interview.id);
    expect(doc.questions.map((q) => q.questionText)).toEqual([uploaded[0].questionText, uploaded[1].questionText]);
  });

  it.each([
    ['TC-IV-UPL-004', 'no questions and no questionSetId', { interviewMode: 'uploaded', questions: [] }],
    ['TC-IV-UPL-005', 'more questions requested than supplied', { ...uploadedBody, totalQuestions: 4 }],
    ['TC-IV-UPL-006', 'both questions and questionSetId', { ...uploadedBody, questionSetId: new Types.ObjectId().toString() }],
    ['TC-IV-UPL-007', 'only blank/punctuation questions', { interviewMode: 'uploaded', questions: [{ questionText: '   ' }, { questionText: '???' }] }],
    ['TC-IV-UPL-008', 'totalQuestions above the 200 cap', { ...uploadedBody, totalQuestions: 201 }],
  ])('[%s] invalid uploaded start (%s) is a 400 and consumes no credit', async (_id, _label, body) => {
    const { user, token } = await createUserWithToken({ label: 'upl-invalid' });
    await giveCredits(String(user._id));
    const res = await startHttp(token, body as Record<string, unknown>);
    expect(res.status).toBe(400);
    expect(await balanceOf(String(user._id))).toBe(1);
    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
  });
});

describe('Question-file parsing (POST /interview/parse-question-file)', () => {
  it('[TC-IV-FILE-001] a .txt file with Q:/A: markers is parsed into questions with and without reference answers, without creating an interview or touching credits', async () => {
    const { user, token } = await createUserWithToken({ label: 'file-txt' });
    const txt = 'Q: What is event delegation?\nA: Handling events on a parent element using bubbling.\n\nQ: What does the defer attribute do?\n';
    const res = await api().post('/api/v1/interview/parse-question-file').set(authHeader(token)).attach('file', Buffer.from(txt, 'utf8'), 'questions.txt');
    expect(res.status).toBe(200);
    expect(res.body.data.questions).toEqual([
      { questionText: 'What is event delegation?', referenceAnswer: 'Handling events on a parent element using bubbling.', hasAnswer: true },
      { questionText: 'What does the defer attribute do?', hasAnswer: false },
    ]);
    expect(res.body.data.summary).toEqual({ totalQuestions: 2, questionsWithAnswers: 1, questionsWithoutAnswers: 1 });
    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
    expect(await ledgerOf(String(user._id))).toHaveLength(0);
  });

  it('[TC-IV-FILE-002] a request without a file is 400 and a guest is 401', async () => {
    const { token } = await createUserWithToken({ label: 'file-none' });
    const res = await api().post('/api/v1/interview/parse-question-file').set(authHeader(token));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('No file uploaded');
    expect((await api().post('/api/v1/interview/parse-question-file').attach('file', Buffer.from('Q: x?'), 'a.txt')).status).toBe(401);
  });
});
