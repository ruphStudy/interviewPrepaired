/**
 * QA Phase 2, group D — starting an interview from a saved manual question set (POST /api/v1/interview/start with
 * interviewMode "uploaded" and questionSetId), verified at the boundary only: the interview receives exactly the set's
 * questions (text, reference answers, order, count), exactly one credit is debited with a ledger entry, and rejected
 * starts write nothing and debit nothing. The rest of the interview lifecycle (answers, completion) is group C's.
 *
 * Uploaded-mode starts make no AI call (no question generation); nothing here reaches the OpenAI mock.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import Interview from '../../../src/models/interview.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import QuestionSet from '../../../src/models/QuestionSet.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { InterviewStatus } from '../../../src/constants/interview';
import { seedQuestionSet, setCreditBalance } from './fixtures';

const START = '/api/v1/interview/start';
/** The same fixed context fields the web client sends for an uploaded-question start (InterviewSetupPage). */
const UPLOADED = { interviewMode: 'uploaded', topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0 };

const sevenQuestions = Array.from({ length: 7 }, (_, i) => ({
  questionText: `Set question ${i + 1}: explain topic ${i + 1}?`,
  ...(i % 2 === 0 ? { referenceAnswer: `Reference answer ${i + 1}` } : {}),
}));

async function individualWithSet(credits: number, label: string) {
  const actor = await createUserWithToken({ label });
  const set = await seedQuestionSet(actor.user._id, { name: 'Seven questions', questions: sevenQuestions });
  await setCreditBalance(actor.user._id.toString(), credits);
  return { ...actor, userId: actor.user._id.toString(), set };
}

const consumeEntries = (userId: string) => InterviewCreditLedger.find({ userId: new Types.ObjectId(userId), type: 'CONSUME', interviewId: { $exists: true } }).lean();

describe('Interview start from a saved question set', () => {
  it('[TC-QSET-021] starting with the full count snapshots exactly the set\'s questions, in order, with reference answers, and debits exactly one credit', async () => {
    const { token, userId, set } = await individualWithSet(3, 'start-full');
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 7 });

    expect(res.status).toBe(201);
    expect(res.body.data.interview).toMatchObject({
      totalQuestions: 7,
      status: InterviewStatus.IN_PROGRESS,
      currentQuestion: { questionText: sevenQuestions[0].questionText, questionNumber: 1 },
    });
    expect(res.body.data.creditsRemaining).toBe(2);

    const interview = await Interview.findById(res.body.data.interview.id).lean();
    expect(interview!.userId!.toString()).toBe(userId);
    expect(interview!.interviewMode).toBe('uploaded');
    expect(interview!.organizationId).toBeUndefined();
    expect(interview!.questions.map((q) => q.questionText)).toEqual(sevenQuestions.map((q) => q.questionText));
    expect(interview!.questions.map((q) => q.referenceAnswer ?? null)).toEqual(sevenQuestions.map((q) => q.referenceAnswer ?? null));
    expect(interview!.questions.every((q) => q.questionSource === 'uploaded')).toBe(true);
    expect(interview!.questions.map((q) => q.answerSource ?? null)).toEqual(sevenQuestions.map((q) => (q.referenceAnswer ? 'uploaded' : null)));

    expect(await interviewCreditService.getBalance(userId)).toBe(2);
    const consumed = await consumeEntries(userId);
    expect(consumed).toHaveLength(1);
    expect(consumed[0]).toMatchObject({ amount: -1, balanceAfter: 2 });
    expect(consumed[0].interviewId!.toString()).toBe(res.body.data.interview.id);
  });

  it('[TC-QSET-022] a smaller count without shuffle takes the first N questions in set order', async () => {
    const { token, set } = await individualWithSet(1, 'start-firstn');
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 3 });
    expect(res.status).toBe(201);
    const interview = await Interview.findById(res.body.data.interview.id).lean();
    expect(interview!.totalQuestions).toBe(3);
    expect(interview!.questions.map((q) => q.questionText)).toEqual(sevenQuestions.slice(0, 3).map((q) => q.questionText));
  });

  it('[TC-QSET-023] shuffle selects N distinct questions drawn only from the set, each keeping its own reference answer', async () => {
    const { token, set } = await individualWithSet(1, 'start-shuffle');
    const res = await api()
      .post(START)
      .set(authHeader(token))
      .send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 5, shuffleQuestions: true });
    expect(res.status).toBe(201);
    const interview = await Interview.findById(res.body.data.interview.id).lean();
    const byText = new Map(sevenQuestions.map((q) => [q.questionText, q.referenceAnswer ?? null]));
    expect(interview!.questions).toHaveLength(5);
    expect(new Set(interview!.questions.map((q) => q.questionText)).size).toBe(5);
    for (const q of interview!.questions) {
      expect(byText.has(q.questionText)).toBe(true);
      expect(q.referenceAnswer ?? null).toBe(byText.get(q.questionText));
    }
  });

  it('[TC-QSET-024] the interview is a snapshot: editing or deleting the set afterwards does not change it', async () => {
    const { token, set } = await individualWithSet(1, 'start-snapshot');
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 7 });
    expect(res.status).toBe(201);
    const edit = await api().put(`/api/v1/question-sets/${set._id}`).set(authHeader(token)).send({ questions: [{ questionText: 'Replaced entirely?' }] });
    expect(edit.status).toBe(200);
    const del = await api().delete(`/api/v1/question-sets/${set._id}`).set(authHeader(token));
    expect(del.status).toBe(200);
    expect(await QuestionSet.findById(set._id)).toBeNull();

    const interview = await Interview.findById(res.body.data.interview.id).lean();
    expect(interview!.questions.map((q) => q.questionText)).toEqual(sevenQuestions.map((q) => q.questionText));
  });
});

describe('Interview start from a set — rejected starts write nothing and debit nothing', () => {
  it('[TC-QSET-025] a count above the set size is 400 with no interview and no debit', async () => {
    const { token, userId, set } = await individualWithSet(2, 'start-over');
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 8 });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Total questions cannot exceed the number of available uploaded questions');
    expect(await Interview.countDocuments({ userId: new Types.ObjectId(userId) })).toBe(0);
    expect(await interviewCreditService.getBalance(userId)).toBe(2);
  });

  it('[TC-QSET-026] another user\'s set id is 404 (indistinguishable from a missing set) with no interview and no debit', async () => {
    const owner = await individualWithSet(1, 'start-owner');
    const intruder = await individualWithSet(2, 'start-intruder');
    const res = await api().post(START).set(authHeader(intruder.token)).send({ ...UPLOADED, questionSetId: owner.set._id.toString(), totalQuestions: 2 });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Question set not found');
    expect(await Interview.countDocuments({ userId: intruder.user._id })).toBe(0);
    expect(await interviewCreditService.getBalance(intruder.userId)).toBe(2);
  });

  it('[TC-QSET-027] an organization-scoped set of the same user cannot seed a personal interview (404)', async () => {
    const { token, user, userId } = await individualWithSet(1, 'start-orgset');
    const orgSet = await seedQuestionSet(user._id, { organizationId: new Types.ObjectId(), name: 'Org set' });
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: orgSet._id.toString(), totalQuestions: 2 });
    expect(res.status).toBe(404);
    expect(await interviewCreditService.getBalance(userId)).toBe(1);
  });

  it.each([
    ['questionSetId together with inline questions', { ...UPLOADED, questions: [{ questionText: 'Inline?' }], totalQuestions: 1 }, 'questionSetId'],
    ['questionSetId outside uploaded mode', { topic: 'React', difficulty: 'beginner', experienceYears: 1, totalQuestions: 2 }, 'questionSetId'],
    ['a malformed questionSetId', { ...UPLOADED, totalQuestions: 1, questionSetId: 'not-an-id' }, 'questionSetId'],
    ['neither questions nor questionSetId', { ...UPLOADED, totalQuestions: 1, questionSetId: undefined }, 'questions'],
  ])('[TC-QSET-028] rejects %s with 400 and debits nothing', async (_label, extra, field) => {
    const { token, userId, set } = await individualWithSet(1, 'start-val');
    const body: Record<string, unknown> = { questionSetId: set._id.toString(), ...extra };
    const res = await api().post(START).set(authHeader(token)).send(body);
    expect(res.status).toBe(400);
    expect((res.body.errors ?? []).map((e: { field: string }) => e.field)).toContain(field);
    expect(await Interview.countDocuments({ userId: new Types.ObjectId(userId) })).toBe(0);
    expect(await interviewCreditService.getBalance(userId)).toBe(1);
  });

  it('[TC-QSET-029] with zero credits the start is 402 INSUFFICIENT credits and no interview is left behind', async () => {
    const { token, userId, set } = await individualWithSet(0, 'start-broke');
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 2 });
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ success: false, balance: 0 });
    expect(await Interview.countDocuments({ userId: new Types.ObjectId(userId) })).toBe(0);
    expect(await consumeEntries(userId)).toHaveLength(0);
  });

  it('[TC-QSET-030] an unverified account cannot start from a set (403) and nothing is debited', async () => {
    const actor = await createUserWithToken({ label: 'start-unverified', isVerified: false });
    const set = await seedQuestionSet(actor.user._id);
    const res = await api().post(START).set(authHeader(actor.token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 1 });
    expect(res.status).toBe(403);
    expect(await Interview.countDocuments({ userId: actor.user._id })).toBe(0);
  });
});

describe('Interview start from a set — concurrency and billing consistency', () => {
  it('[TC-QSET-031] two parallel starts with one credit left: exactly one interview survives, the other gets 402, balance ends at 0 with one CONSUME entry', async () => {
    const { token, userId, set } = await individualWithSet(1, 'start-race');
    const send = () => api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 2 });
    const responses = await Promise.all([send(), send()]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 402]);
    const survivors = await Interview.find({ userId: new Types.ObjectId(userId) }).lean();
    expect(survivors).toHaveLength(1);
    expect(survivors[0]._id.toString()).toBe(responses.find((r) => r.status === 201)!.body.data.interview.id);
    expect(await interviewCreditService.getBalance(userId)).toBe(0);
    const consumed = await consumeEntries(userId);
    expect(consumed).toHaveLength(1);
    expect(consumed[0].interviewId!.toString()).toBe(survivors[0]._id.toString());
  });

  it('[TC-QSET-032] sequential starts from the same set create independent interviews and debit one credit each (ledger sums match the balance)', async () => {
    const { token, userId, set } = await individualWithSet(2, 'start-twice');
    const first = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 2 });
    const second = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString(), totalQuestions: 2 });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.data.interview.id).not.toBe(second.body.data.interview.id);
    expect(await interviewCreditService.getBalance(userId)).toBe(0);
    const ledger = await InterviewCreditLedger.find({ userId: new Types.ObjectId(userId) }).lean();
    expect(ledger.reduce((sum, e) => sum + e.amount, 0)).toBe(0);
    expect((await consumeEntries(userId)).map((e) => e.interviewId!.toString()).sort()).toEqual([first.body.data.interview.id, second.body.data.interview.id].sort());
  });
});
