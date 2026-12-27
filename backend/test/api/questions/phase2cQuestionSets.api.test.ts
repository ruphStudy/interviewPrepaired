/**
 * QA Phase 2C, workstream B — regression tests for the question-set, question-file import and uploaded-start fixes
 * (modules M03 personal question sets, M06 organization question sets, M02 uploaded interview start).
 *
 * Covers QA-BL-087 (atomic concurrent updates), QA-BL-108 (question / reference-answer length bounds), QA-BL-063
 * ("use all questions"), QA-BL-107 (uploaded start without topic), QA-BL-075 (small PDFs) and QA-BL-088 (corrupted
 * documents). Real Express app + per-file in-memory MongoDB; uploaded mode makes no AI call.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import QuestionSet from '../../../src/models/QuestionSet.model';
import Interview from '../../../src/models/interview.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { OrganizationType } from '../../../src/constants/organization';
import {
  MAX_QUESTION_SET_QUESTION_TEXT_LENGTH,
  MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH,
} from '../../../src/constants/interview';
import { docxWithParagraphs, orgWithStaff, pdfWithText, sampleQuestions, seedQuestionSet, setCreditBalance } from './fixtures';
import { raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';

const BASE = '/api/v1/question-sets';
const START = '/api/v1/interview/start';
const PARSE = '/api/v1/interview/parse-question-file';

afterEach(() => restoreRaceBarriers());

const ALPHA = [{ questionText: 'Alpha question one?' }, { questionText: 'Alpha question two?', referenceAnswer: 'Alpha answer.' }];
const BETA = [{ questionText: 'Beta question one?' }, { questionText: 'Beta question two?' }, { questionText: 'Beta question three?' }];
const texts = (qs: Array<{ questionText: string }>) => qs.map((q) => q.questionText);
/** The update filter targets the set by id (the personal filter also carries userId, the org filter organizationId). */
const updatesOf = (setId: unknown) => (filter: Record<string, unknown>) => sameId(filter._id, setId);

describe('QA-BL-087 concurrent question-set updates', () => {
  it('[TC-QSET-070] two concurrent personal PUTs both succeed atomically: the stored set is exactly one complete payload (never blended) and both writes were applied', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-qset-race' });
    const set = await seedQuestionSet(user._id);
    // Both updates must reach the write before either is applied.
    raceBarrier({ model: 'QuestionSet', op: 'findOneAndUpdate', where: updatesOf(set._id) });
    const [a, b] = await Promise.all([
      api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: ALPHA }),
      api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: BETA }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(texts(a.body.data.questions)).toEqual(texts(ALPHA));
    expect(texts(b.body.data.questions)).toEqual(texts(BETA));
    const stored = await QuestionSet.findById(set._id).lean();
    expect([texts(ALPHA), texts(BETA)]).toContainEqual(texts(stored!.questions));
    expect(stored!.__v).toBe((set.__v ?? 0) + 2);
  });

  it('[TC-QSET-071] two concurrent organization PUTs (owner and admin) both succeed atomically with one complete payload stored', async () => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id });
    const url = `/api/v1/organizations/${org.orgId}/question-sets/${set._id}`;
    raceBarrier({ model: 'QuestionSet', op: 'findOneAndUpdate', where: updatesOf(set._id) });
    const responses = await Promise.all([
      api().put(url).set(authHeader(org.owner.token)).send({ questions: ALPHA }),
      api().put(url).set(authHeader(org.admin.token)).send({ questions: BETA }),
    ]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const stored = await QuestionSet.findById(set._id).lean();
    expect([texts(ALPHA), texts(BETA)]).toContainEqual(texts(stored!.questions));
    expect(stored!.organizationId!.toString()).toBe(org.orgId);
  });

  it('[TC-QSET-072] a name-only update keeps the questions, and an empty description removes it (atomic update semantics unchanged)', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-qset-partial' });
    const created = await api().post(BASE).set(authHeader(token)).send({ name: 'Original', description: 'Keep me', questions: sampleQuestions });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const renamed = await api().put(`${BASE}/${id}`).set(authHeader(token)).send({ name: '  Renamed  ' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data).toMatchObject({ name: 'Renamed', description: 'Keep me', totalQuestions: 3 });
    const cleared = await api().put(`${BASE}/${id}`).set(authHeader(token)).send({ description: '   ' });
    expect(cleared.status).toBe(200);
    const stored = await QuestionSet.findById(id).lean();
    expect(stored!.description).toBeUndefined();
    expect(stored!.name).toBe('Renamed');
    expect(texts(stored!.questions)).toEqual(texts(sampleQuestions));
    expect(stored!.userId.toString()).toBe(user._id.toString());
  });

  it("[TC-QSET-073] another user's PUT (personal) and another organization's PUT (org) are 404 and change nothing", async () => {
    const { user } = await createUserWithToken({ label: 'p2c-qset-victim' });
    const { token: attacker } = await createUserWithToken({ label: 'p2c-qset-attacker' });
    const personal = await seedQuestionSet(user._id);
    expect((await api().put(`${BASE}/${personal._id}`).set(authHeader(attacker)).send({ name: 'Hijacked', questions: ALPHA })).status).toBe(404);
    expect((await QuestionSet.findById(personal._id).lean())!.name).toBe('QA seeded set');

    const orgA = await orgWithStaff(OrganizationType.INSTITUTE);
    const orgB = await orgWithStaff(OrganizationType.INSTITUTE);
    const orgSet = await seedQuestionSet(orgA.owner.user._id, { organizationId: orgA.organization._id });
    const res = await api()
      .put(`/api/v1/organizations/${orgB.orgId}/question-sets/${orgSet._id}`)
      .set(authHeader(orgB.owner.token))
      .send({ questions: ALPHA });
    expect(res.status).toBe(404);
    expect(texts((await QuestionSet.findById(orgSet._id).lean())!.questions)).toEqual(texts(sampleQuestions));
  });
});

describe('QA-BL-108 question-set length bounds', () => {
  const atLimit = `${'q'.repeat(MAX_QUESTION_SET_QUESTION_TEXT_LENGTH - 1)}?`;
  const overLimit = `${'q'.repeat(MAX_QUESTION_SET_QUESTION_TEXT_LENGTH)}?`;

  it('[TC-QSET-074] personal sets accept a question of exactly 1000 characters and a 5000-character reference answer, and reject 1001 / 5001 with 400', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-qset-len' });
    const ok = await api()
      .post(BASE)
      .set(authHeader(token))
      .send({ name: 'Bounds', questions: [{ questionText: atLimit, referenceAnswer: 'a'.repeat(MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH) }] });
    expect(ok.status).toBe(201);
    const longQuestion = await api().post(BASE).set(authHeader(token)).send({ name: 'Too long Q', questions: [{ questionText: overLimit }] });
    expect(longQuestion.status).toBe(400);
    const longAnswer = await api()
      .post(BASE)
      .set(authHeader(token))
      .send({ name: 'Too long A', questions: [{ questionText: 'Valid question?', referenceAnswer: 'a'.repeat(MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH + 1) }] });
    expect(longAnswer.status).toBe(400);
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-QSET-075] organization sets enforce the same bounds (service level): a 1001-character question is rejected with 400 and not stored', async () => {
    const org = await orgWithStaff(OrganizationType.COMPANY);
    const res = await api()
      .post(`/api/v1/organizations/${org.orgId}/question-sets`)
      .set(authHeader(org.owner.token))
      .send({ name: 'Org too long', questions: [{ questionText: overLimit }] });
    expect(res.status).toBe(400);
    expect(await QuestionSet.countDocuments({ organizationId: org.organization._id })).toBe(0);
  });

  it('[TC-QSET-076] an update containing an over-long question is rejected with 400 and leaves the stored set unchanged', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-qset-len-upd' });
    const set = await seedQuestionSet(user._id);
    const res = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: [{ questionText: overLimit }] });
    expect(res.status).toBe(400);
    expect(texts((await QuestionSet.findById(set._id).lean())!.questions)).toEqual(texts(sampleQuestions));
  });
});

describe('QA-BL-063 / QA-BL-107 uploaded interview start', () => {
  it('[TC-QSET-077] an uploaded start without topic, difficulty or experience uses the web-client defaults (201) and debits exactly one credit', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-upl-defaults' });
    await setCreditBalance(user._id.toString(), 2);
    const res = await api().post(START).set(authHeader(token)).send({ interviewMode: 'uploaded', questions: sampleQuestions });
    expect(res.status).toBe(201);
    expect(res.body.data.interview.totalQuestions).toBe(3);
    const stored = await Interview.findById(res.body.data.interview.id).lean();
    expect(stored).toMatchObject({ topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0, interviewMode: 'uploaded' });
    expect(await interviewCreditService.getBalance(user._id.toString())).toBe(1);
  });

  it('[TC-QSET-078] an explicit totalQuestions is still honoured in uploaded mode, and a count above the available questions is 400 with no credit debited', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-upl-count' });
    await setCreditBalance(user._id.toString(), 2);
    const body = { interviewMode: 'uploaded', topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0, questions: sampleQuestions };
    const two = await api().post(START).set(authHeader(token)).send({ ...body, totalQuestions: 2 });
    expect(two.status).toBe(201);
    expect(two.body.data.interview.totalQuestions).toBe(2);
    const tooMany = await api().post(START).set(authHeader(token)).send({ ...body, totalQuestions: 4 });
    expect(tooMany.status).toBe(400);
    expect(await interviewCreditService.getBalance(user._id.toString())).toBe(1);
    expect(await Interview.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-QSET-079] a saved set with short questions (e.g. "Why Go?") can be started with all of its questions', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2c-upl-short' });
    const questions = [{ questionText: 'Why Go?' }, { questionText: 'What is CAP?' }, { questionText: 'Why JWT?' }];
    const set = await seedQuestionSet(user._id, { questions });
    await setCreditBalance(user._id.toString(), 1);
    const res = await api().post(START).set(authHeader(token)).send({ interviewMode: 'uploaded', questionSetId: set._id.toString() });
    expect(res.status).toBe(201);
    const stored = await Interview.findById(res.body.data.interview.id).lean();
    expect(stored!.questions.map((q) => q.questionText)).toEqual(texts(questions));
  });
});

describe('QA-BL-075 / QA-BL-088 question-file parsing', () => {
  it('[TC-QIMP-030] a valid DOCX and a valid small PDF still parse (200) through the guarded parser', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-parse-ok' });
    const docx = await docxWithParagraphs(['Q: What is a deadlock?', 'Answer: Two tasks wait on each other.']);
    const docxRes = await api().post(PARSE).set(authHeader(token)).attach('file', docx, 'bank.docx');
    expect(docxRes.status).toBe(200);
    expect(docxRes.body.data.questions[0]).toMatchObject({ questionText: 'What is a deadlock?', referenceAnswer: 'Two tasks wait on each other.' });
    // Allocate a few small Buffers first so the PDF lands at a non-zero offset of the shared pool.
    Buffer.from('pool-pressure-1');
    Buffer.from('pool-pressure-22');
    const pdf = pdfWithText(['Q: What is a mutex?', 'Answer: A mutual exclusion lock.'], 0);
    expect(pdf.length).toBeLessThan(4096);
    const pdfRes = await api().post(PARSE).set(authHeader(token)).attach('file', pdf, 'small.pdf');
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.body.data.questions[0].questionText).toBe('What is a mutex?');
  });

  it('[TC-QIMP-031] a truncated PDF and a zip that is not a Word document are rejected with 400 and a user-facing message (no parser internals)', async () => {
    const { token } = await createUserWithToken({ label: 'p2c-parse-bad' });
    const pdf = pdfWithText(['Q: What is a mutex?'], 0);
    const truncated = pdf.subarray(0, Math.floor(pdf.length / 3));
    const pdfRes = await api().post(PARSE).set(authHeader(token)).attach('file', Buffer.from(truncated), 'cut.pdf');
    expect(pdfRes.status).toBe(400);
    expect(pdfRes.body.message).toMatch(/could not read this PDF file/i);

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const JSZip = require('jszip');
    const zip = new JSZip();
    zip.file('readme.txt', 'not a word document');
    const notDocx: Buffer = await zip.generateAsync({ type: 'nodebuffer' });
    const docxRes = await api().post(PARSE).set(authHeader(token)).attach('file', notDocx, 'fake.docx');
    expect(docxRes.status).toBe(400);
    expect(docxRes.body.message).toMatch(/could not read this DOCX file/i);
    expect(docxRes.body.message).not.toMatch(/central directory|word\/document\.xml|jszip/i);
  });
});
