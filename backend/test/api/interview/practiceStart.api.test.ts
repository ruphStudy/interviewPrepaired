/**
 * B2C practice interview — setup, AI question generation and credit consumption (QA Phase 2, group C, module M02).
 *
 * Real Express app + real services + per-file in-memory MongoDB. AI goes to this file's own loopback OpenAI mock
 * (fixtures in ./fixtures.ts). Credits are the seeded FREE plan (1 starter interview) plus admin adjustments.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import InterviewBlueprint from '../../../src/models/InterviewBlueprint.model';
import { UserSubscription } from '../../../src/models/UserSubscription.model';
import { InterviewConversationEvent } from '../../../src/models/InterviewConversationEvent.model';
import {
  AIScript,
  COMPETENCIES,
  PROMPT,
  QUESTION_BANK,
  START_BODY,
  balanceOf,
  giveCredits,
  ledgerOf,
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
});

const interviewsOf = (userId: string) => Interview.countDocuments({ userId: new Types.ObjectId(userId) });

describe('Practice interview start (generated mode)', () => {
  it('[TC-IV-START-001] a verified individual with the FREE starter credit starts an interview: 201, first AI question, credit debited once, state persisted', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-start' });
    const res = await startHttp(token, { ...START_BODY, totalQuestions: 3, personality: 'FRIENDLY' });

    expect(res.status).toBe(201);
    const iv = res.body.data.interview;
    expect(iv).toMatchObject({
      topic: 'Node.js',
      difficulty: 'intermediate',
      status: 'in-progress',
      totalQuestions: 3,
      interviewLanguage: 'en-IN',
      interviewPhase: 'WELCOME',
      currentQuestion: { questionText: QUESTION_BANK[0], questionNumber: 1 },
    });
    expect(iv.warmUpPrompt).toMatch(/Node\.js/);
    expect(res.body.data.creditsRemaining).toBe(0);

    // The backend really used this file's mock (blueprint + first question), never another endpoint.
    expect(ai.callsMatching(PROMPT.blueprint)).toBe(1);
    expect(ai.callsMatching(PROMPT.question)).toBe(1);

    const doc = await Interview.findById(iv.id).lean();
    expect(doc).not.toBeNull();
    expect(String(doc!.userId)).toBe(String(user._id));
    expect(doc!.status).toBe('in-progress');
    expect(doc!.interviewMode).toBe('ai-generated');
    expect(doc!.personality).toBe('FRIENDLY');
    expect(doc!.experienceLevel).toBe('professional');
    expect(doc!.questions).toHaveLength(1);
    expect(doc!.questions[0]).toMatchObject({ questionText: QUESTION_BANK[0], questionSource: 'blueprint', competencyName: COMPETENCIES[0] });
    expect(doc!.questions[0].expectedPoints).toEqual(['Point A', 'Point B']);
    expect(doc!.blueprintId).toBeDefined();
    expect(doc!.competencyCoverage!.items.map((c) => c.competencyName)).toEqual(COMPETENCIES);
    expect(doc!.difficultyTracking).toBeDefined();

    const ledger = await ledgerOf(String(user._id));
    expect(ledger.map((l) => [l.type, l.amount, l.balanceAfter])).toEqual([
      ['PLAN_GRANT', 1, 1],
      ['CONSUME', -1, 0],
    ]);
    expect(ledger[1].idempotencyKey).toBe(`interview-consume:${iv.id}`);
    expect(String(ledger[1].interviewId)).toBe(iv.id);

    const credits = await api().get('/api/v1/subscription/credits').set(authHeader(token));
    expect(credits.status).toBe(200);
    expect(credits.body.data.balance).toBe(0);

    // Lifecycle analytics: the warm-up offer is recorded exactly once.
    expect(await InterviewConversationEvent.countDocuments({ interviewId: new Types.ObjectId(iv.id), eventType: 'WARM_UP_PRESENTED' })).toBe(1);
  });

  it('[TC-IV-START-002] with zero credits the start is refused with 402 INSUFFICIENT credits before any AI call, and nothing is persisted or debited', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-nocredit' });
    expect((await startHttp(token)).status).toBe(201); // spends the FREE starter credit
    ai.mock.reset();
    ai.installStandardFixtures();

    const res = await startHttp(token);
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ success: false, balance: 0 });
    expect(typeof res.body.code).toBe('string');
    expect(ai.mock.calls).toHaveLength(0);
    expect(await interviewsOf(String(user._id))).toBe(1);
    expect(await balanceOf(String(user._id))).toBe(0);
    expect(await ledgerOf(String(user._id), 'CONSUME')).toHaveLength(1);
  });

  it('[TC-IV-START-003] an unverified account cannot start (403 EMAIL_NOT_VERIFIED); no subscription, credit or interview is created', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-unverified', isVerified: false });
    const res = await startHttp(token);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await interviewsOf(String(user._id))).toBe(0);
    expect(await UserSubscription.countDocuments({ userId: user._id })).toBe(0);
    expect(ai.mock.calls).toHaveLength(0);
  });

  it('[TC-IV-START-004] a guest (no token) and a malformed token get 401', async () => {
    expect((await api().post('/api/v1/interview/start').send(START_BODY)).status).toBe(401);
    expect((await api().post('/api/v1/interview/start').set({ Authorization: 'Bearer not-a-jwt' }).send(START_BODY)).status).toBe(401);
  });

  it.each([
    ['TC-IV-START-005', 'missing topic', { ...START_BODY, topic: undefined }, 'topic'],
    ['TC-IV-START-006', 'topic too long', { ...START_BODY, topic: 'x'.repeat(101) }, 'topic'],
    ['TC-IV-START-007', 'unknown difficulty', { ...START_BODY, difficulty: 'impossible' }, 'difficulty'],
    ['TC-IV-START-008', 'experienceYears above 50', { ...START_BODY, experienceYears: 51 }, 'experienceYears'],
    ['TC-IV-START-009', 'negative experienceYears', { ...START_BODY, experienceYears: -1 }, 'experienceYears'],
    ['TC-IV-START-010', 'totalQuestions 0', { ...START_BODY, totalQuestions: 0 }, 'totalQuestions'],
    ['TC-IV-START-011', 'totalQuestions above the generated cap of 10', { ...START_BODY, totalQuestions: 11 }, 'totalQuestions'],
    ['TC-IV-START-012', 'unsupported language', { ...START_BODY, interviewLanguage: 'fr-FR' }, 'interviewLanguage'],
    ['TC-IV-START-013', 'unknown interview style', { ...START_BODY, interviewStyle: 'interrogation' }, 'interviewStyle'],
    ['TC-IV-START-014', 'unknown personality', { ...START_BODY, personality: 'SARCASTIC' }, 'personality'],
    ['TC-IV-START-015', 'questionSetId outside uploaded mode', { ...START_BODY, questionSetId: new Types.ObjectId().toString() }, 'questionSetId'],
    ['TC-IV-START-016', 'non-boolean shuffleQuestions', { ...START_BODY, shuffleQuestions: 'yes' }, 'shuffleQuestions'],
  ])('[%s] invalid start input (%s) is a 400 naming the field; no credit, subscription or interview is touched', async (_id, _label, body, field) => {
    const { user, token } = await createUserWithToken({ label: 'iv-invalid' });
    const res = await startHttp(token, body as Record<string, unknown>);
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
    expect(await interviewsOf(String(user._id))).toBe(0);
    expect(await UserSubscription.countDocuments({ userId: user._id })).toBe(0);
    expect(ai.mock.calls).toHaveLength(0);
  });

  it('[TC-IV-START-017] boundaries: totalQuestions 1 and 10 are accepted; language, style and personality are persisted as sent', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-bounds' });
    await giveCredits(String(user._id), 1);
    const one = await startHttp(token, { ...START_BODY, totalQuestions: 1, interviewLanguage: 'hi-IN', interviewStyle: 'behavioral', personality: 'CHALLENGING' });
    const ten = await startHttp(token, { ...START_BODY, totalQuestions: 10, experienceYears: 0 });
    expect(one.status).toBe(201);
    expect(ten.status).toBe(201);
    const a = await Interview.findById(one.body.data.interview.id).lean();
    const b = await Interview.findById(ten.body.data.interview.id).lean();
    expect(a).toMatchObject({ totalQuestions: 1, interviewLanguage: 'hi-IN', interviewStyle: 'behavioral', personality: 'CHALLENGING' });
    expect(b).toMatchObject({ totalQuestions: 10, experienceYears: 0 });
    expect(await balanceOf(String(user._id))).toBe(0);
  });

  it('[TC-IV-START-018] concurrent double-start with exactly one credit: one 201 and one 402, one interview, one debit, balance 0', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-race1' });
    await giveCredits(String(user._id));
    const [a, b] = await Promise.all([startHttp(token), startHttp(token)]);
    expect([a.status, b.status].sort()).toEqual([201, 402]);
    expect(await interviewsOf(String(user._id))).toBe(1);
    expect(await balanceOf(String(user._id))).toBe(0);
    expect(await ledgerOf(String(user._id), 'CONSUME')).toHaveLength(1);
    expect(await ledgerOf(String(user._id), 'REFUND')).toHaveLength(0);
  });

  it('[TC-IV-START-019] concurrent starts with enough credits create two independent interviews, each debited exactly once', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-race2' });
    expect(await giveCredits(String(user._id), 1)).toBe(2);
    const [a, b] = await Promise.all([startHttp(token), startHttp(token)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.interview.id).not.toBe(b.body.data.interview.id);
    const consumes = await ledgerOf(String(user._id), 'CONSUME');
    expect(consumes.map((l) => String(l.interviewId)).sort()).toEqual([a.body.data.interview.id, b.body.data.interview.id].sort());
    expect(await balanceOf(String(user._id))).toBe(0);
  });

  it('[TC-IV-START-020] the interview blueprint is generated once per configuration and reused (no second blueprint AI call)', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-blueprint' });
    await giveCredits(String(user._id), 1);
    const first = await startHttp(token, { ...START_BODY, topic: 'QA Blueprint Reuse' });
    const second = await startHttp(token, { ...START_BODY, topic: 'QA Blueprint Reuse' });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(ai.callsMatching(PROMPT.blueprint)).toBe(1);
    const [x, y] = await Promise.all([Interview.findById(first.body.data.interview.id).lean(), Interview.findById(second.body.data.interview.id).lean()]);
    expect(String(x!.blueprintId)).toBe(String(y!.blueprintId));
    expect(await InterviewBlueprint.countDocuments({ topic: 'QA Blueprint Reuse' })).toBe(1);
  });
});

describe('Practice interview start — AI provider failures', () => {
  it('[TC-IV-START-021] first-question generation fails (provider 400): 500 with a clear message, the consumed credit is refunded idempotently, and the shell is not resumable', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-qfail' });
    await giveCredits(String(user._id));
    ai.override({ match: PROMPT.question, status: 400, error: 'QA forced question failure' });

    const res = await startHttp(token);
    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/Failed to start interview/);
    expect(await balanceOf(String(user._id))).toBe(1);

    const ledger = await ledgerOf(String(user._id));
    expect(ledger.map((l) => [l.type, l.amount])).toEqual([
      ['PLAN_GRANT', 1],
      ['CONSUME', -1],
      ['REFUND', 1],
    ]);
    const shellId = String(ledger[1].interviewId);
    expect(ledger[2].idempotencyKey).toBe(`interview-refund-start-failure:${shellId}`);

    const shell = await Interview.findById(shellId).lean();
    expect(shell!.status).toBe('created');
    expect(shell!.questions).toHaveLength(0);
    const session = await api().get(`/api/v1/interview/${shellId}/session`).set(authHeader(token));
    expect(session.status).toBe(409);
    expect(session.body.message).toMatch(/initialization was incomplete/);
  });

  it('[TC-IV-START-022] after the provider recovers, the refunded credit is usable: the retry starts normally and balance ends at 0', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-recover' });
    await giveCredits(String(user._id));
    ai.override({ match: PROMPT.question, status: 400, error: 'QA forced question failure' });
    expect((await startHttp(token)).status).toBe(500);
    ai.installStandardFixtures();
    const retry = await startHttp(token);
    expect(retry.status).toBe(201);
    expect(await balanceOf(String(user._id))).toBe(0);
    const ledger = await ledgerOf(String(user._id));
    expect(ledger.map((l) => l.type)).toEqual(['PLAN_GRANT', 'CONSUME', 'REFUND', 'CONSUME']);
    expect(ledger.reduce((s, l) => s + l.amount, 0)).toBe(0);
  });

  it('[TC-IV-START-023] a malformed first question (too short) or non-JSON provider output fails the start and refunds the credit', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-malformed' });
    await giveCredits(String(user._id));
    ai.override({ match: PROMPT.question, content: JSON.stringify({ question: 'Why?' }) });
    expect((await startHttp(token)).status).toBe(500);
    expect(await balanceOf(String(user._id))).toBe(1);

    ai.override({ match: PROMPT.question, content: 'this is not json at all' });
    const res = await startHttp(token, { ...START_BODY, topic: 'QA Non JSON Topic' });
    expect(res.status).toBe(500);
    expect(await balanceOf(String(user._id))).toBe(1);
    expect(await ledgerOf(String(user._id), 'REFUND')).toHaveLength(2);
  });

  it('[TC-IV-START-024] blueprint generation failing on every retry returns 500 before any interview or debit exists', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-bpfail' });
    await giveCredits(String(user._id));
    ai.override({ match: PROMPT.blueprint, status: 400, error: 'QA forced blueprint failure' });
    const res = await startHttp(token, { ...START_BODY, topic: 'QA Failing Blueprint' });
    expect(res.status).toBe(500);
    expect(ai.callsMatching(PROMPT.blueprint)).toBe(3); // BlueprintService retries 3 times
    expect(ai.callsMatching(PROMPT.question)).toBe(0);
    expect(await interviewsOf(String(user._id))).toBe(0);
    expect(await balanceOf(String(user._id))).toBe(1);
    expect(await ledgerOf(String(user._id), 'CONSUME')).toHaveLength(0);
  }, 60000);

  it('[TC-IV-START-025] a transient provider 500 is retried by the OpenAI client (1 + 3 attempts); when it never recovers the start fails and the credit is refunded', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-transient' });
    await giveCredits(String(user._id));
    ai.override({ match: PROMPT.question, status: 500, error: 'QA forced provider outage' });
    const res = await startHttp(token, { ...START_BODY, topic: 'QA Provider Outage' });
    expect(res.status).toBe(500);
    expect(ai.callsMatching(PROMPT.question)).toBe(4);
    expect(await balanceOf(String(user._id))).toBe(1);
    expect(await ledgerOf(String(user._id), 'REFUND')).toHaveLength(1);
  }, 60000);

  it('[TC-IV-START-026] an unusable provider reply once, then a good one: the retry by the user starts normally and the net debit is exactly one credit', async () => {
    const { user, token } = await createUserWithToken({ label: 'iv-flaky' });
    await giveCredits(String(user._id));
    let replies = 0;
    ai.override({
      match: PROMPT.question,
      content: () => {
        replies += 1;
        return replies === 1 ? 'not json' : JSON.stringify({ question: QUESTION_BANK[5], questionType: 'technical-concept', expectedPoints: [] });
      },
    });
    expect((await startHttp(token, { ...START_BODY, topic: 'QA Flaky Provider' })).status).toBe(500);
    const retry = await startHttp(token, { ...START_BODY, topic: 'QA Flaky Provider' });
    expect(retry.status).toBe(201);
    expect(retry.body.data.interview.currentQuestion.questionText).toBe(QUESTION_BANK[5]);
    expect(await balanceOf(String(user._id))).toBe(0);
    expect((await ledgerOf(String(user._id))).reduce((s, l) => s + l.amount, 0)).toBe(0);
  });
});
