/**
 * B2C practice interview — answer submission, AI evaluation, adaptive questioning, interview memory and completion
 * (QA Phase 2, group C, module M02).
 *
 * Every interview here is a real record produced over HTTP (start -> answer -> complete). Evaluation scores and
 * question texts come from this file's deterministic OpenAI mock (./fixtures.ts), so each persisted value is known.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { InterviewConversationEvent } from '../../../src/models/InterviewConversationEvent.model';
import {
  AIScript,
  PROMPT,
  QUESTION_BANK,
  START_BODY,
  answerHttp,
  answerText,
  balanceOf,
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
  ai.delays.length = 0;
  ai.questionsServed = 0;
});

const promptsMatching = (re: RegExp): string[] =>
  ai.mock.calls
    .filter((c) => c.path === '/v1/chat/completions')
    .map((c) => (c.body?.messages ?? []).map((m) => m.content ?? '').join('\n'))
    .filter((t) => re.test(t));

async function startedInterview(label: string, body: Record<string, unknown> = {}) {
  const { user, token } = await createUserWithToken({ label });
  const res = await startHttp(token, { ...START_BODY, ...body });
  expect(res.status).toBe(201);
  return { user, token, id: res.body.data.interview.id as string };
}

describe('Answer submission and evaluation', () => {
  it('[TC-IV-ANS-001] answering question 1 returns the AI evaluation and the next AI question; answer, evaluation, signal and next question are persisted', async () => {
    const { token, id } = await startedInterview('ans-happy', { totalQuestions: 3 });
    ai.scores.push(6);
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1, duration: 42 });

    expect(res.status).toBe(200);
    expect(res.body.data.interview).toMatchObject({ id, currentQuestion: 2, totalQuestions: 3, status: 'in-progress', isCompleted: false });
    expect(res.body.data.evaluation.overallScore).toBe(6);
    expect(res.body.data.evaluation.strengths).toEqual(['QA strength one', 'QA strength two']);
    expect(res.body.data.nextQuestion.question).toBe(QUESTION_BANK[1]);

    const doc = await loadInterview(id);
    expect(doc.questions).toHaveLength(2);
    expect(doc.currentQuestion).toBe(2);
    expect(doc.questions[0].answerText).toBe(answerText(1));
    expect(doc.questions[0].duration).toBe(42);
    expect(doc.questions[0].answeredAt).toBeInstanceOf(Date);
    expect(doc.questions[0].evaluation!.overallScore).toBe(6);
    expect(doc.questions[0].evaluation!.dimensions!.map((d) => [d.name, d.score])).toEqual([
      ['technical', 6],
      ['communication', 6],
    ]);
    expect(doc.questions[0].answerSignal).toBeDefined();
    expect(doc.questions[1].questionText).toBe(QUESTION_BANK[1]);
    expect(doc.questions[1].answerText).toBeUndefined();
    // The deferred STAR/model-answer enrichment is enqueued once, after the answer was durably saved.
    expect(await OperationalJob.countDocuments({ idempotencyKey: `deferred-enrichment:${id}:0` })).toBe(1);
  });

  it('[TC-IV-ANS-002] completing the last question marks the interview completed (status, completedAt, phase, closing presentation) and consumes no further credit', async () => {
    const { user, token, id } = await startedInterview('ans-complete', { totalQuestions: 2 });
    const first = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    const last = await answerHttp(token, { interviewId: id, answer: answerText(2), questionNumber: 2 });
    expect(first.body.data.interview.isCompleted).toBe(false);
    expect(last.status).toBe(200);
    expect(last.body.data.interview).toMatchObject({ status: 'completed', isCompleted: true, interviewPhase: 'COMPLETED' });
    expect(last.body.data.nextQuestion).toBeUndefined();
    expect(last.body.data.presentation).toBeDefined();
    // No third question is generated.
    expect(ai.callsMatching(PROMPT.question)).toBe(2);

    const doc = await loadInterview(id);
    expect(doc.status).toBe('completed');
    expect(doc.completedAt).toBeInstanceOf(Date);
    expect(doc.questions).toHaveLength(2);
    expect(doc.questions.every((q) => q.answerText && q.evaluation)).toBe(true);
    expect(await InterviewConversationEvent.countDocuments({ interviewId: new Types.ObjectId(id), eventType: 'INTERVIEW_COMPLETED' })).toBe(1);
    expect(await ledgerOf(String(user._id), 'CONSUME')).toHaveLength(1);
    expect(await balanceOf(String(user._id))).toBe(0);
  });

  it('[TC-IV-ANS-003] legacy clients (no questionNumber) can still answer, and answering a completed interview is refused with 400 without any AI call', async () => {
    const { token, id } = await startedInterview('ans-legacy', { totalQuestions: 1 });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1) });
    expect(res.status).toBe(200);
    expect(res.body.data.interview.isCompleted).toBe(true);
    ai.mock.reset();
    ai.installStandardFixtures();
    const again = await answerHttp(token, { interviewId: id, answer: 'A different late answer for a finished interview.' });
    expect(again.status).toBe(400);
    expect(again.body.message).toBe('Interview is already completed');
    expect(ai.mock.calls).toHaveLength(0);
    expect((await loadInterview(id)).questions[0].answerText).toBe(answerText(1));
  });

  it.each([
    ['TC-IV-ANS-004', 'missing interviewId', { answer: 'A valid answer text' }, 'interviewId'],
    ['TC-IV-ANS-005', 'malformed interviewId', { interviewId: 'abc', answer: 'A valid answer text' }, 'interviewId'],
    ['TC-IV-ANS-006', 'missing answer', { interviewId: '__ID__' }, 'answer'],
    ['TC-IV-ANS-007', 'answer shorter than 3 characters', { interviewId: '__ID__', answer: 'ok' }, 'answer'],
    ['TC-IV-ANS-008', 'answer longer than 5000 characters', { interviewId: '__ID__', answer: 'x'.repeat(5001) }, 'answer'],
    ['TC-IV-ANS-009', 'non-string answer', { interviewId: '__ID__', answer: 12345 }, 'answer'],
    ['TC-IV-ANS-010', 'negative duration', { interviewId: '__ID__', answer: 'A valid answer text', duration: -5 }, 'duration'],
    ['TC-IV-ANS-011', 'questionNumber 0', { interviewId: '__ID__', answer: 'A valid answer text', questionNumber: 0 }, 'questionNumber'],
    ['TC-IV-ANS-012', 'questionNumber above 200', { interviewId: '__ID__', answer: 'A valid answer text', questionNumber: 201 }, 'questionNumber'],
    ['TC-IV-ANS-013', 'detectedConcepts not an array', { interviewId: '__ID__', answer: 'A valid answer text', detectedConcepts: 'closures' }, 'detectedConcepts'],
  ])('[%s] invalid answer payload (%s) is a 400 naming the field and leaves the interview untouched', async (_id, _label, payload, field) => {
    const { token, id } = await startedInterview('ans-invalid');
    const body = JSON.parse(JSON.stringify(payload).replace('__ID__', id));
    const res = await answerHttp(token, body);
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
    const doc = await loadInterview(id);
    expect(doc.questions[0].answerText).toBeUndefined();
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(0);
  });

  it('[TC-IV-ANS-014] a well-formed but unknown interview id returns 404', async () => {
    const { token } = await createUserWithToken({ label: 'ans-unknown' });
    const res = await answerHttp(token, { interviewId: new Types.ObjectId().toString(), answer: 'A valid answer text', questionNumber: 1 });
    expect(res.status).toBe(404);
  });

  it('[TC-IV-ANS-015] a retried submit of the SAME answer after success replays the persisted result: 200, no new AI call, no duplicate question', async () => {
    const { token, id } = await startedInterview('ans-replay', { totalQuestions: 3 });
    const first = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    const callsAfterFirst = ai.mock.calls.length;
    const replay = await answerHttp(token, { interviewId: id, answer: `  ${answerText(1)}  `, questionNumber: 1 });
    expect(replay.status).toBe(200);
    expect(replay.body.data.evaluation.overallScore).toBe(first.body.data.evaluation.overallScore);
    expect(replay.body.data.nextQuestion.question).toBe(first.body.data.nextQuestion.question);
    expect(ai.mock.calls.length).toBe(callsAfterFirst);
    expect((await loadInterview(id)).questions).toHaveLength(2);
  });

  it('[TC-IV-ANS-016] a DIFFERENT answer for an already-answered question is refused with 409 INTERVIEW_ANSWER_CONFLICT and never overwrites the saved answer', async () => {
    const { token, id } = await startedInterview('ans-conflict', { totalQuestions: 3 });
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    const res = await answerHttp(token, { interviewId: id, answer: 'A completely different answer from a stale tab.', questionNumber: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INTERVIEW_ANSWER_CONFLICT');
    expect((await loadInterview(id)).questions[0].answerText).toBe(answerText(1));
  });

  it('[TC-IV-ANS-017] answering a question number that is not the active one is refused with 409 INTERVIEW_QUESTION_STALE', async () => {
    const { token, id } = await startedInterview('ans-stale', { totalQuestions: 3 });
    const ahead = await answerHttp(token, { interviewId: id, answer: answerText(3), questionNumber: 3 });
    expect(ahead.status).toBe(409);
    expect(ahead.body.code).toBe('INTERVIEW_QUESTION_STALE');
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(0);
  });

  it('[TC-IV-ANS-018] a double-submitted answer (two identical requests in flight) is evaluated once: one 200, one 409 ANSWER_PROCESSING_IN_PROGRESS, one next question', async () => {
    const { token, id } = await startedInterview('ans-double', { totalQuestions: 3 });
    ai.delays.push({ match: PROMPT.evaluation, ms: 600 });
    const body = { interviewId: id, answer: answerText(1), questionNumber: 1 };
    const [a, b] = await Promise.all([answerHttp(token, body), new Promise((r) => setTimeout(r, 150)).then(() => answerHttp(token, body))]);
    expect([a.status, b.status]).toEqual([200, 409]);
    expect(b.body.code).toBe('ANSWER_PROCESSING_IN_PROGRESS');
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(1);
    const doc = await loadInterview(id);
    expect(doc.questions).toHaveLength(2);
    expect(doc.currentQuestion).toBe(2);
  });

  it('[TC-IV-ANS-019] the evaluator receives the real question, answer and expected points, and detected concepts are accepted without error', async () => {
    const { token, id } = await startedInterview('ans-prompt', { totalQuestions: 2 });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1, detectedConcepts: ['event-loop', 'timers'] });
    expect(res.status).toBe(200);
    const [evalPrompt] = promptsMatching(PROMPT.evaluation);
    expect(evalPrompt).toContain(`Question: "${QUESTION_BANK[0]}"`);
    expect(evalPrompt).toContain(`Answer: "${answerText(1)}"`);
    expect(evalPrompt).toContain('1. Point A');
  });
});

describe('Adaptive questioning and interview memory', () => {
  it('[TC-IV-ADAPT-001] two consecutive high scores raise the difficulty one level, recorded in adjustmentHistory and used for the next generated question', async () => {
    const { token, id } = await startedInterview('adapt-up', { totalQuestions: 3, difficulty: 'intermediate' });
    ai.scores.push(9, 9);
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    await answerHttp(token, { interviewId: id, answer: answerText(2), questionNumber: 2 });
    const doc = await loadInterview(id);
    expect(doc.difficultyTracking!.startingLevel).toBe(3);
    expect(doc.difficultyTracking!.currentLevel).toBe(4);
    expect(doc.difficultyTracking!.adjustmentHistory).toHaveLength(1);
    expect(doc.difficultyTracking!.adjustmentHistory[0]).toMatchObject({ questionNumber: 2, previousLevel: 3, newLevel: 4, trigger: 'high_score' });
    expect(doc.questions[2].difficultyAtGeneration).toBe('advanced');
    const questionPrompts = promptsMatching(PROMPT.question);
    expect(questionPrompts[questionPrompts.length - 1]).toContain('Generate a advanced level question');
  });

  it('[TC-IV-ADAPT-002] two consecutive low scores lower the difficulty one level', async () => {
    const { token, id } = await startedInterview('adapt-down', { totalQuestions: 3, difficulty: 'advanced' });
    ai.scores.push(2, 3);
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    await answerHttp(token, { interviewId: id, answer: answerText(2), questionNumber: 2 });
    const doc = await loadInterview(id);
    expect(doc.difficultyTracking!.currentLevel).toBe(3);
    expect(doc.difficultyTracking!.adjustmentHistory[0]).toMatchObject({ previousLevel: 4, newLevel: 3, trigger: 'low_score' });
    expect(doc.questions[2].difficultyAtGeneration).toBe('intermediate');
  });

  it('[TC-IV-ADAPT-003] mid-range scores leave the difficulty unchanged', async () => {
    const { token, id } = await startedInterview('adapt-flat', { totalQuestions: 3 });
    ai.scores.push(6, 6);
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    await answerHttp(token, { interviewId: id, answer: answerText(2), questionNumber: 2 });
    const doc = await loadInterview(id);
    expect(doc.difficultyTracking!.currentLevel).toBe(3);
    expect(doc.difficultyTracking!.adjustmentHistory).toHaveLength(0);
  });

  it('[TC-IV-MEM-001] facts extracted from an answer are persisted in interview memory (tagged with the question) and fed into the next question prompt', async () => {
    const { token, id } = await startedInterview('mem-facts', { totalQuestions: 2 });
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    const doc = await loadInterview(id);
    const memory = doc.interviewMemory!;
    expect(memory.achievements).toEqual(['Cut API latency by 40 percent']);
    expect(memory.projects).toEqual(['Payments gateway rewrite']);
    expect(memory.totalFacts).toBe(4);
    expect(memory.allItems.length).toBe(4);
    expect(memory.allItems.every((item) => item.questionNumber === 1)).toBe(true);
    const questionPrompts = promptsMatching(PROMPT.question);
    expect(questionPrompts).toHaveLength(2);
    expect(questionPrompts[1]).toContain("WHAT WE'VE LEARNED ABOUT THE CANDIDATE SO FAR");
    expect(questionPrompts[1]).toContain('Cut API latency by 40 percent');
    expect(questionPrompts[1]).toContain(QUESTION_BANK[0]); // previous questions are passed to avoid duplicates
  });

  it('[TC-IV-MEM-002] a memory-extraction provider failure is non-critical: the answer is still evaluated and the interview advances', async () => {
    const { token, id } = await startedInterview('mem-fail', { totalQuestions: 2 });
    ai.override({ match: PROMPT.memory, status: 400, error: 'QA memory failure' });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(res.status).toBe(200);
    const doc = await loadInterview(id);
    expect(doc.questions[0].evaluation!.overallScore).toBe(7);
    expect(doc.currentQuestion).toBe(2);
    expect(doc.interviewMemory?.totalFacts ?? 0).toBe(0);
  });
});

describe('Warm-up exchange', () => {
  it('[TC-IV-WARM-001] the warm-up answer is recorded once (memory extraction runs, phase becomes WARM_UP); no question is added, nothing is evaluated or charged, a repeat is a no-op', async () => {
    const { user, token, id } = await startedInterview('warm-ok');
    // Extraction finds no facts here; a warm-up answer that DOES yield facts is QA-BL-062 (see the defects file).
    ai.override({ match: PROMPT.memory, content: JSON.stringify({ claims: [], achievements: [], experienceDetails: [], numbers: [], projects: [], leadershipExamples: [], certifications: [], contradictions: [] }) });
    const balanceBefore = await balanceOf(String(user._id));
    const res = await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: 'I have been building payment APIs in Node.js for four years.' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ alreadyAnswered: false });

    const doc = await loadInterview(id);
    expect(doc.warmUpAnsweredAt).toBeInstanceOf(Date);
    expect(doc.interviewPhase).toBe('WARM_UP');
    expect(doc.questions).toHaveLength(1);
    expect(doc.currentQuestion).toBe(1);
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(0);
    expect(await balanceOf(String(user._id))).toBe(balanceBefore);

    const again = await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: 'Second attempt' });
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ alreadyAnswered: true });
    expect(ai.callsMatching(PROMPT.memory)).toBe(1);
    expect(await InterviewConversationEvent.countDocuments({ interviewId: new Types.ObjectId(id), eventType: 'WARM_UP_ANSWERED' })).toBe(1);
  });

  it('[TC-IV-WARM-002] warm-up validation: empty answer and malformed id are 400; an unknown id is 404', async () => {
    const { token, id } = await startedInterview('warm-invalid');
    expect((await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: '' })).status).toBe(400);
    expect((await api().post('/api/v1/interview/not-an-id/warmup-answer').set(authHeader(token)).send({ answer: 'hello' })).status).toBe(400);
    expect((await api().post(`/api/v1/interview/${new Types.ObjectId()}/warmup-answer`).set(authHeader(token)).send({ answer: 'hello' })).status).toBe(404);
  });
});

describe('Answer-time AI failures and recovery', () => {
  it('[TC-IV-REC-001] evaluation provider failure: 503 with a safe AI error code; the answer is kept, the question does not advance, no credit is touched', async () => {
    const { user, token, id } = await startedInterview('rec-evalfail', { totalQuestions: 3 });
    ai.override({ match: PROMPT.evaluation, status: 400, error: 'QA evaluation failure with internal detail' });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(res.status).toBe(503);
    expect(res.body.code).toMatch(/^AI_/);
    expect(res.body.message).not.toMatch(/internal detail/);

    const doc = await loadInterview(id);
    expect(doc.questions[0].answerText).toBe(answerText(1));
    expect(doc.questions[0].evaluation).toBeUndefined();
    expect(doc.currentQuestion).toBe(1);
    expect(doc.questions).toHaveLength(1);
    expect(await balanceOf(String(user._id))).toBe(0);
    expect(await ledgerOf(String(user._id), 'CONSUME')).toHaveLength(1);
  });

  it('[TC-IV-REC-002] after an evaluation failure, retrying the same answer recovers: evaluation persisted, next question generated, interview continues', async () => {
    const { token, id } = await startedInterview('rec-evalretry', { totalQuestions: 3 });
    ai.override({ match: PROMPT.evaluation, status: 400, error: 'QA evaluation failure' });
    expect((await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 })).status).toBe(503);

    ai.installStandardFixtures();
    ai.scores.push(8);
    const retry = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(retry.status).toBe(200);
    expect(retry.body.data.evaluation.overallScore).toBe(8);
    expect(retry.body.data.nextQuestion.question).toBe(QUESTION_BANK[1]);
    const doc = await loadInterview(id);
    expect(doc.questions[0].evaluation!.overallScore).toBe(8);
    expect(doc.questions).toHaveLength(2);
    expect(doc.currentQuestion).toBe(2);

    // A stale tab sending a different answer for the recovered question is still refused.
    const stale = await answerHttp(token, { interviewId: id, answer: 'Another answer from a stale tab.', questionNumber: 1 });
    expect(stale.status).toBe(409);
  });

  it('[TC-IV-REC-003] next-question generation failure after a successful evaluation: 503; the retry reuses the saved evaluation (no second evaluation call) and only generates the question', async () => {
    const { token, id } = await startedInterview('rec-nextq', { totalQuestions: 3 });
    ai.override({ match: PROMPT.question, status: 400, error: 'QA next question failure' });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(res.status).toBe(503);
    let doc = await loadInterview(id);
    expect(doc.questions[0].evaluation!.overallScore).toBe(7);
    expect(doc.questions).toHaveLength(1);
    expect(doc.currentQuestion).toBe(1);

    ai.installStandardFixtures();
    const evaluationsBefore = ai.callsMatching(PROMPT.evaluation);
    const retry = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(retry.status).toBe(200);
    expect(retry.body.data.nextQuestion.question).toBeDefined();
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(evaluationsBefore);
    doc = await loadInterview(id);
    expect(doc.questions).toHaveLength(2);
    expect(doc.currentQuestion).toBe(2);
  });

  it('[TC-IV-REC-004] invalid (non-JSON) evaluator output is a retryable 503 AI_INVALID_RESPONSE, not a 500', async () => {
    const { token, id } = await startedInterview('rec-badjson', { totalQuestions: 2 });
    ai.override({ match: PROMPT.evaluation, content: 'definitely not json' });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_INVALID_RESPONSE');
  });

  it('[TC-IV-REC-005] a provider rate limit (429) is surfaced as 503 AI_RATE_LIMITED after the client retries are exhausted', async () => {
    const { token, id } = await startedInterview('rec-429', { totalQuestions: 2 });
    ai.override({ match: PROMPT.evaluation, status: 429, error: 'QA rate limited' });
    const res = await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('AI_RATE_LIMITED');
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(4);
  }, 60000);
});
