/**
 * QA Phase 2, group D — personal (individual-user) manual question sets: /api/v1/question-sets/*.
 *
 * Proves CRUD with persisted state, the shared question normalization contract, validation, pagination and ordering,
 * per-user isolation (including org-scoped sets of the same user, which must never appear on the personal surface),
 * and duplicate/concurrent writes. Request budget: under the 100-request global limiter (not disabled).
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import QuestionSet from '../../../src/models/QuestionSet.model';
import { MAX_UPLOADED_QUESTIONS } from '../../../src/constants/interview';
import { sampleQuestions, seedQuestionSet } from './fixtures';

const BASE = '/api/v1/question-sets';
const errorFields = (body: { errors?: Array<{ field: string }> }) => (body.errors ?? []).map((e) => e.field);

describe('Personal question sets — create and read', () => {
  it('[TC-QSET-001] an individual user creates a set: 201 with the full detail, persisted as a PERSONAL set owned by the caller', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-owner' });
    const res = await api()
      .post(BASE)
      .set(authHeader(token))
      .send({ name: '  Frontend basics  ', description: '  Warm-up set ', questions: sampleQuestions });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      name: 'Frontend basics',
      description: 'Warm-up set',
      source: 'manual',
      totalQuestions: 3,
      questionsWithAnswers: 2,
      questionsWithoutAnswers: 1,
      questions: [
        { questionText: sampleQuestions[0].questionText, referenceAnswer: sampleQuestions[0].referenceAnswer },
        { questionText: sampleQuestions[1].questionText, referenceAnswer: sampleQuestions[1].referenceAnswer },
        { questionText: sampleQuestions[2].questionText },
      ],
    });
    expect(Types.ObjectId.isValid(res.body.data.id)).toBe(true);

    const stored = await QuestionSet.findById(res.body.data.id).lean();
    expect(stored).not.toBeNull();
    expect(stored!.userId.toString()).toBe(user._id.toString());
    expect(stored!.organizationId).toBeUndefined();
    expect(stored!.name).toBe('Frontend basics');
    expect(stored!.questions.map((q) => q.questionText)).toEqual(sampleQuestions.map((q) => q.questionText));
    expect(stored!.questions[2].referenceAnswer).toBeUndefined();
  });

  it('[TC-QSET-002] create applies the shared normalization: whitespace collapsed, punctuation-only entries dropped, case-insensitive duplicates merged (a later answer fills an earlier blank one), blank answers dropped', async () => {
    const { token } = await createUserWithToken({ label: 'qset-norm' });
    const res = await api()
      .post(BASE)
      .set(authHeader(token))
      .send({
        name: 'Normalization',
        questions: [
          { questionText: '  What   is\n a   promise? ' },
          { questionText: '---' },
          { questionText: 'WHAT IS A PROMISE?', referenceAnswer: '  An eventual value.  ' },
          { questionText: 'Explain hoisting.', referenceAnswer: '   ' },
          { questionText: 'क्लोजर क्या है?' },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.data.questions).toEqual([
      { questionText: 'What is a promise?', referenceAnswer: 'An eventual value.' },
      { questionText: 'Explain hoisting.' },
      { questionText: 'क्लोजर क्या है?' },
    ]);
    expect(res.body.data).toMatchObject({ totalQuestions: 3, questionsWithAnswers: 1, questionsWithoutAnswers: 2 });
    const stored = await QuestionSet.findById(res.body.data.id).lean();
    expect(stored!.questions).toHaveLength(3);
  });

  it('[TC-QSET-003] GET by id returns the full set including reference answers to its owner', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-get' });
    const set = await seedQuestionSet(user._id, { name: 'Readable set' });
    const res = await api().get(`${BASE}/${set._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: set._id.toString(), name: 'Readable set', totalQuestions: 3, questionsWithAnswers: 2 });
    expect(res.body.data.questions[0].referenceAnswer).toBe(sampleQuestions[0].referenceAnswer);
  });

  it('[TC-QSET-004] GET by id: malformed id is 400 (field id), unknown id is 404', async () => {
    const { token } = await createUserWithToken({ label: 'qset-404' });
    const bad = await api().get(`${BASE}/not-an-id`).set(authHeader(token));
    expect(bad.status).toBe(400);
    expect(errorFields(bad.body)).toEqual(['id']);
    const missing = await api().get(`${BASE}/${new Types.ObjectId()}`).set(authHeader(token));
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe('Question set not found');
  });
});

describe('Personal question sets — validation (nothing is persisted on a rejected write)', () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['missing name', { questions: sampleQuestions }, 'name'],
    ['name over 100 characters', { name: 'n'.repeat(101), questions: sampleQuestions }, 'name'],
    ['whitespace-only name', { name: '   ', questions: sampleQuestions }, 'name'],
    ['description over 500 characters', { name: 'ok', description: 'd'.repeat(501), questions: sampleQuestions }, 'description'],
    ['questions missing', { name: 'ok' }, 'questions'],
    ['questions empty', { name: 'ok', questions: [] }, 'questions'],
    ['questions not an array', { name: 'ok', questions: 'What is a closure?' }, 'questions'],
    ['question without questionText', { name: 'ok', questions: [{ referenceAnswer: 'x' }] }, 'questions[0].questionText'],
    ['questionText is an operator object', { name: 'ok', questions: [{ questionText: { $gt: '' } }] }, 'questions[0].questionText'],
    ['referenceAnswer is a number', { name: 'ok', questions: [{ questionText: 'Why?', referenceAnswer: 42 }] }, 'questions[0].referenceAnswer'],
  ];

  it.each(cases)('[TC-QSET-005] rejects %s with 400 naming the field', async (_label, payload, field) => {
    const { user, token } = await createUserWithToken({ label: 'qset-val' });
    const res = await api().post(BASE).set(authHeader(token)).send(payload);
    expect(res.status).toBe(400);
    expect(errorFields(res.body)).toContain(field);
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-QSET-006] more than the 200-question cap is 400; exactly 200 is accepted', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-cap' });
    const make = (n: number) => Array.from({ length: n }, (_, i) => ({ questionText: `Question number ${i + 1}?` }));
    const over = await api().post(BASE).set(authHeader(token)).send({ name: 'Too many', questions: make(MAX_UPLOADED_QUESTIONS + 1) });
    expect(over.status).toBe(400);
    expect(errorFields(over.body)).toContain('questions');
    const atCap = await api().post(BASE).set(authHeader(token)).send({ name: 'At cap', questions: make(MAX_UPLOADED_QUESTIONS) });
    expect(atCap.status).toBe(201);
    expect(atCap.body.data.totalQuestions).toBe(MAX_UPLOADED_QUESTIONS);
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(1);
  });

  it('[TC-QSET-007] a set whose every entry normalizes away (punctuation only) is 400 "No valid questions found" and not saved', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-empty' });
    const res = await api().post(BASE).set(authHeader(token)).send({ name: 'Nothing', questions: [{ questionText: '...' }, { questionText: '— ? —' }] });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('No valid questions found');
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-QSET-008] formula and script strings are stored and returned verbatim as inert text (never evaluated or altered)', async () => {
    const { token } = await createUserWithToken({ label: 'qset-inject' });
    const texts = ['=HYPERLINK("http://evil.example","click")?', '+SUM(1,2) why?', '<script>alert(1)</script> what?', "'; DROP TABLE users; -- why?"];
    const res = await api()
      .post(BASE)
      .set(authHeader(token))
      .send({ name: '<img src=x onerror=alert(1)>', questions: texts.map((questionText) => ({ questionText })) });
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe('<img src=x onerror=alert(1)>');
    expect(res.body.data.questions.map((q: { questionText: string }) => q.questionText)).toEqual(texts);
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });
});

describe('Personal question sets — list, pagination and ordering', () => {
  it('[TC-QSET-009] lists only the caller\'s sets, most recently updated first, as summaries without question bodies, with correct totals per page', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-list' });
    const other = await createUserWithToken({ label: 'qset-list-other' });
    for (let i = 1; i <= 5; i++) {
      const s = await seedQuestionSet(user._id, { name: `Set ${i}` });
      await QuestionSet.updateOne({ _id: s._id }, { $set: { updatedAt: new Date(Date.UTC(2026, 0, i)) } }, { timestamps: false });
    }
    await seedQuestionSet(other.user._id, { name: 'Not mine' });

    const page1 = await api().get(`${BASE}?page=1&limit=2`).set(authHeader(token));
    expect(page1.status).toBe(200);
    expect(page1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
    expect(page1.body.data.questionSets.map((s: { name: string }) => s.name)).toEqual(['Set 5', 'Set 4']);
    expect(page1.body.data.questionSets[0]).toMatchObject({ source: 'manual', totalQuestions: 3, questionsWithAnswers: 2 });
    expect(page1.body.data.questionSets[0].questions).toBeUndefined();

    const page3 = await api().get(`${BASE}?page=3&limit=2`).set(authHeader(token));
    expect(page3.body.data.questionSets.map((s: { name: string }) => s.name)).toEqual(['Set 1']);
    const beyond = await api().get(`${BASE}?page=9&limit=2`).set(authHeader(token));
    expect(beyond.status).toBe(200);
    expect(beyond.body.data.questionSets).toEqual([]);
    expect(beyond.body.data.pagination.total).toBe(5);

    const defaults = await api().get(BASE).set(authHeader(token));
    expect(defaults.body.data.pagination).toEqual({ page: 1, limit: 20, total: 5, pages: 1 });
    expect(JSON.stringify(defaults.body)).not.toContain('Not mine');
  });

  it.each([
    ['page=0', 'page'],
    ['page=abc', 'page'],
    ['limit=0', 'limit'],
    ['limit=101', 'limit'],
  ])('[TC-QSET-010] list rejects %s with 400', async (query, field) => {
    const { token } = await createUserWithToken({ label: 'qset-listval' });
    const res = await api().get(`${BASE}?${query}`).set(authHeader(token));
    expect(res.status).toBe(400);
    expect(errorFields(res.body)).toEqual([field]);
  });

  it('[TC-QSET-011] an empty account lists nothing (200, total 0, pages 0)', async () => {
    const { token } = await createUserWithToken({ label: 'qset-none' });
    const res = await api().get(BASE).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ questionSets: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
  });
});

describe('Personal question sets — update and delete', () => {
  it('[TC-QSET-012] a name-only update keeps the questions; a questions update replaces the whole list (no merge)', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-upd' });
    const set = await seedQuestionSet(user._id, { name: 'Before' });

    const rename = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: ' After ' });
    expect(rename.status).toBe(200);
    expect(rename.body.data).toMatchObject({ name: 'After', totalQuestions: 3 });

    const replace = await api()
      .put(`${BASE}/${set._id}`)
      .set(authHeader(token))
      .send({ questions: [{ questionText: 'Only question now?', referenceAnswer: 'Yes' }] });
    expect(replace.status).toBe(200);
    expect(replace.body.data.questions).toEqual([{ questionText: 'Only question now?', referenceAnswer: 'Yes' }]);

    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('After');
    expect(stored!.questions).toEqual([{ questionText: 'Only question now?', referenceAnswer: 'Yes' }]);
    expect(stored!.updatedAt.getTime()).toBeGreaterThan(set.updatedAt.getTime() - 1);
  });

  it('[TC-QSET-013] an empty description clears it; invalid update payloads are 400 and leave the set unchanged', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-upd-val' });
    const set = await QuestionSet.create({ userId: user._id, name: 'Keep', description: 'Has text', questions: sampleQuestions, source: 'manual' });

    const cleared = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ description: '' });
    expect(cleared.status).toBe(200);
    expect((await QuestionSet.findById(set._id).lean())!.description).toBeUndefined();

    const emptyQuestions = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: [] });
    expect(emptyQuestions.status).toBe(400);
    const longName = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'x'.repeat(101) });
    expect(longName.status).toBe(400);
    const allPunctuation = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: [{ questionText: '!!!' }] });
    expect(allPunctuation.status).toBe(400);

    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('Keep');
    expect(stored!.questions).toHaveLength(3);
  });

  it('[TC-QSET-014] delete removes the set: 200, then GET/PUT/DELETE are 404 and the document is gone', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-del' });
    const set = await seedQuestionSet(user._id);
    const del = await api().delete(`${BASE}/${set._id}`).set(authHeader(token));
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ success: true, message: 'Question set deleted successfully' });
    expect(await QuestionSet.findById(set._id)).toBeNull();
    expect((await api().get(`${BASE}/${set._id}`).set(authHeader(token))).status).toBe(404);
    expect((await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'Ghost' })).status).toBe(404);
    expect((await api().delete(`${BASE}/${set._id}`).set(authHeader(token))).status).toBe(404);
  });
});

describe('Personal question sets — isolation and authentication', () => {
  it('[TC-QSET-015] another user cannot read, update or delete a set by id (404, indistinguishable from missing) and the set is unchanged', async () => {
    const a = await createUserWithToken({ label: 'qset-iso-a' });
    const b = await createUserWithToken({ label: 'qset-iso-b' });
    const set = await seedQuestionSet(a.user._id, { name: 'A only' });

    expect((await api().get(`${BASE}/${set._id}`).set(authHeader(b.token))).status).toBe(404);
    expect((await api().put(`${BASE}/${set._id}`).set(authHeader(b.token)).send({ name: 'Hijacked', questions: [{ questionText: 'Mine now?' }] })).status).toBe(404);
    expect((await api().delete(`${BASE}/${set._id}`).set(authHeader(b.token))).status).toBe(404);

    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('A only');
    expect(stored!.questions).toHaveLength(3);
  });

  it('[TC-QSET-016] a super admin has no back door into a user\'s personal set through this surface (404)', async () => {
    const owner = await createUserWithToken({ label: 'qset-sa-owner' });
    const superAdmin = await createUserWithToken({ label: 'qset-sa', role: 'admin' });
    const set = await seedQuestionSet(owner.user._id);
    expect((await api().get(`${BASE}/${set._id}`).set(authHeader(superAdmin.token))).status).toBe(404);
    const list = await api().get(BASE).set(authHeader(superAdmin.token));
    expect(list.body.data.pagination.total).toBe(0);
  });

  it('[TC-QSET-017] organization-scoped sets created by the same user never appear on, and cannot be edited through, the personal surface', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-scope' });
    const orgSet = await seedQuestionSet(user._id, { organizationId: new Types.ObjectId(), name: 'Org scoped' });
    await seedQuestionSet(user._id, { name: 'Personal' });

    const list = await api().get(BASE).set(authHeader(token));
    expect(list.body.data.questionSets.map((s: { name: string }) => s.name)).toEqual(['Personal']);
    expect((await api().get(`${BASE}/${orgSet._id}`).set(authHeader(token))).status).toBe(404);
    expect((await api().put(`${BASE}/${orgSet._id}`).set(authHeader(token)).send({ name: 'Renamed' })).status).toBe(404);
    expect((await api().delete(`${BASE}/${orgSet._id}`).set(authHeader(token))).status).toBe(404);
    expect((await QuestionSet.findById(orgSet._id).lean())!.name).toBe('Org scoped');
  });

  it('[TC-QSET-018] every personal question-set route requires authentication (401)', async () => {
    const id = new Types.ObjectId().toString();
    const before = await QuestionSet.countDocuments({});
    const responses = await Promise.all([
      api().get(BASE),
      api().post(BASE).send({ name: 'x', questions: sampleQuestions }),
      api().get(`${BASE}/${id}`),
      api().put(`${BASE}/${id}`).send({ name: 'x' }),
      api().delete(`${BASE}/${id}`),
    ]);
    expect(responses.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    expect(await QuestionSet.countDocuments({})).toBe(before);
  });
});

describe('Personal question sets — duplicates and concurrency', () => {
  it('[TC-QSET-019] two identical creates in parallel produce two independent sets (names are not unique by design) with no partial writes', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-dup' });
    const payload = { name: 'Same name', questions: sampleQuestions };
    const [r1, r2] = await Promise.all([api().post(BASE).set(authHeader(token)).send(payload), api().post(BASE).set(authHeader(token)).send(payload)]);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(r1.body.data.id).not.toBe(r2.body.data.id);
    const stored = await QuestionSet.find({ userId: user._id }).lean();
    expect(stored).toHaveLength(2);
    expect(stored.every((s) => s.questions.length === 3)).toBe(true);
  });

  it('[TC-QSET-020] concurrent full replacements leave exactly one of the submitted question lists (never a blend)', async () => {
    const { user, token } = await createUserWithToken({ label: 'qset-race' });
    const set = await seedQuestionSet(user._id);
    const listA = [{ questionText: 'Alpha one?' }, { questionText: 'Alpha two?' }];
    const listB = [{ questionText: 'Beta one?' }];
    const [ra, rb] = await Promise.all([
      api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: listA }),
      api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: listB }),
    ]);
    // The losing request's status is covered by the defect regression TC-QSET-048 (QA-BL-087); here only the data
    // invariant is pinned: the stored list is exactly the list of a request that reported success, never a blend.
    const stored = (await QuestionSet.findById(set._id).lean())!.questions.map((q) => ({ questionText: q.questionText }));
    const succeeded = [ra, rb].filter((r) => r.status === 200).map((r) => JSON.stringify(r.body.data.questions));
    expect(succeeded.length).toBeGreaterThanOrEqual(1);
    expect(succeeded).toContain(JSON.stringify(stored));
    expect([JSON.stringify(listA), JSON.stringify(listB)]).toContain(JSON.stringify(stored));
  });
});
