/**
 * QA Phase 2D — QA-BL-087 follow-up: optimistic concurrency for question-set edits (modules M03 personal question sets,
 * M06 organization question sets).
 *
 * Contract: GET (detail and list) and PUT responses expose `version`; a PUT may send the `version` it last read in the
 * JSON body. A matching version is applied atomically and increments the version; a stale version is a 409
 * QUESTION_SET_VERSION_CONFLICT that changes nothing; no version keeps the Phase 2C last-write-wins behaviour; a version
 * that is not a non-negative integer is a 400. Real Express app + per-file in-memory MongoDB; no AI involved.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import QuestionSet from '../../../src/models/QuestionSet.model';
import { OrganizationType } from '../../../src/constants/organization';
import { orgWithStaff, seedQuestionSet } from './fixtures';
import { raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';

const BASE = '/api/v1/question-sets';

afterEach(() => restoreRaceBarriers());

const ALPHA = [{ questionText: 'Alpha question one?' }, { questionText: 'Alpha question two?', referenceAnswer: 'Alpha answer.' }];
const BETA = [{ questionText: 'Beta question one?' }, { questionText: 'Beta question two?' }, { questionText: 'Beta question three?' }];
const texts = (qs: Array<{ questionText: string }>) => qs.map((q) => q.questionText);
const updatesOf = (setId: unknown) => (filter: Record<string, unknown>) => sameId(filter._id, setId);

describe('QA-BL-087 follow-up: personal question sets (/question-sets)', () => {
  it('[TC-QSET-P2D-001] GET detail and list expose the current version; a PUT with the matching version succeeds and increments it', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-qset-match' });
    const set = await seedQuestionSet(user._id);
    const detail = await api().get(`${BASE}/${set._id}`).set(authHeader(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.version).toBe(0);
    const list = await api().get(BASE).set(authHeader(token));
    expect(list.body.data.questionSets[0]).toMatchObject({ id: String(set._id), version: 0 });

    const res = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'Renamed v0', questions: ALPHA, version: 0 });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'Renamed v0', version: 1 });
    expect(texts(res.body.data.questions)).toEqual(texts(ALPHA));
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.__v).toBe(1);
    expect(stored!.name).toBe('Renamed v0');

    // The returned version is the next token: a follow-up edit with it succeeds again.
    const next = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'Renamed v1', version: 1 });
    expect(next.status).toBe(200);
    expect(next.body.data.version).toBe(2);
  });

  it('[TC-QSET-P2D-002] a PUT with a stale version is a 409 QUESTION_SET_VERSION_CONFLICT carrying the current version, and nothing changes', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-qset-stale' });
    const set = await seedQuestionSet(user._id, { name: 'Before' });
    expect((await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'First edit', version: 0 })).status).toBe(200);
    const before = await QuestionSet.findById(set._id).lean();

    const stale = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'Stale edit', questions: BETA, version: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('QUESTION_SET_VERSION_CONFLICT');
    expect(stale.body.errors).toEqual({ currentVersion: 1, expectedVersion: 0 });
    const after = await QuestionSet.findById(set._id).lean();
    expect(after!.name).toBe('First edit');
    expect(after!.__v).toBe(1);
    expect(texts(after!.questions)).toEqual(texts(before!.questions));
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  it('[TC-QSET-P2D-003] a PUT without a version keeps the backward-compatible last-write-wins behaviour (applied, version incremented)', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-qset-noversion' });
    const set = await seedQuestionSet(user._id);
    await QuestionSet.updateOne({ _id: set._id }, { $set: { __v: 7 } });
    const res = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: BETA });
    expect(res.status).toBe(200);
    expect(res.body.data.version).toBe(8);
    expect(texts((await QuestionSet.findById(set._id).lean())!.questions)).toEqual(texts(BETA));
  });

  it.each([
    ['a negative integer', -1],
    ['a fraction', 1.5],
    ['a numeric string', '1'],
    ['null', null],
    ['an object', { $gt: 0 }],
  ])('[TC-QSET-P2D-004] a version that is %s is rejected with 400 naming the field, and nothing changes', async (_label, version) => {
    const { user, token } = await createUserWithToken({ label: 'p2d-qset-badversion' });
    const set = await seedQuestionSet(user._id, { name: 'Untouched' });
    const res = await api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ name: 'Changed', version });
    expect(res.status).toBe(400);
    expect(res.body.errors.map((e: { field: string }) => e.field)).toContain('version');
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('Untouched');
    expect(stored!.__v).toBe(0);
  });

  it('[TC-QSET-P2D-005] two concurrent PUTs with the same expected version: exactly one 200 and one 409; the stored set is the winner\'s complete payload', async () => {
    const { user, token } = await createUserWithToken({ label: 'p2d-qset-race' });
    const set = await seedQuestionSet(user._id);
    // Both updates reach the conditional write before either is applied.
    raceBarrier({ model: 'QuestionSet', op: 'findOneAndUpdate', where: updatesOf(set._id) });
    const responses = await Promise.all([
      api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: ALPHA, version: 0 }),
      api().put(`${BASE}/${set._id}`).set(authHeader(token)).send({ questions: BETA, version: 0 }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = responses.find((r) => r.status === 200)!;
    const loser = responses.find((r) => r.status === 409)!;
    expect(loser.body.code).toBe('QUESTION_SET_VERSION_CONFLICT');
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.__v).toBe(1);
    expect(texts(stored!.questions)).toEqual(texts(winner.body.data.questions));
  });

  it('[TC-QSET-P2D-006] another user\'s set with a matching version is still 404 (scope is checked before the version), and is unchanged', async () => {
    const { user: owner } = await createUserWithToken({ label: 'p2d-qset-owner' });
    const { token: otherToken } = await createUserWithToken({ label: 'p2d-qset-intruder' });
    const set = await seedQuestionSet(owner._id, { name: 'Owner only' });
    const res = await api().put(`${BASE}/${set._id}`).set(authHeader(otherToken)).send({ name: 'Hijack', version: 0 });
    expect(res.status).toBe(404);
    expect(res.body.code).toBeUndefined();
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('Owner only');
    expect(stored!.__v).toBe(0);
  });
});

describe('QA-BL-087 follow-up: organization question sets (/organizations/:id/question-sets)', () => {
  it('[TC-QSET-P2D-007] the organization GET exposes the version; a matching-version PUT succeeds and increments it, a stale one is 409 and changes nothing', async () => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id, name: 'Org set' });
    const url = `/api/v1/organizations/${org.orgId}/question-sets/${set._id}`;
    const detail = await api().get(url).set(authHeader(org.admin.token));
    expect(detail.status).toBe(200);
    expect(detail.body.data.questionSet.version).toBe(0);
    const list = await api().get(`/api/v1/organizations/${org.orgId}/question-sets`).set(authHeader(org.admin.token));
    expect(list.body.data.questionSets[0]).toMatchObject({ id: String(set._id), version: 0 });

    const ok = await api().put(url).set(authHeader(org.owner.token)).send({ name: 'Org set v1', version: 0 });
    expect(ok.status).toBe(200);
    expect(ok.body.data.questionSet).toMatchObject({ name: 'Org set v1', version: 1 });

    const stale = await api().put(url).set(authHeader(org.admin.token)).send({ name: 'Admin stale edit', questions: BETA, version: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('QUESTION_SET_VERSION_CONFLICT');
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.name).toBe('Org set v1');
    expect(stored!.__v).toBe(1);
  });

  it('[TC-QSET-P2D-008] the organization PUT validates the version in the service (400) and still accepts an edit without one', async () => {
    const org = await orgWithStaff(OrganizationType.COMPANY);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id, name: 'Company set' });
    const url = `/api/v1/organizations/${org.orgId}/question-sets/${set._id}`;
    for (const version of [-3, '2', 0.5]) {
      const bad = await api().put(url).set(authHeader(org.owner.token)).send({ name: 'Bad', version });
      expect(bad.status).toBe(400);
    }
    expect((await QuestionSet.findById(set._id).lean())!.name).toBe('Company set');
    const plain = await api().put(url).set(authHeader(org.owner.token)).send({ questions: ALPHA });
    expect(plain.status).toBe(200);
    expect(plain.body.data.questionSet.version).toBe(1);
  });

  it('[TC-QSET-P2D-009] two concurrent organization PUTs (owner and admin) with the same expected version: one 200, one 409', async () => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id });
    const url = `/api/v1/organizations/${org.orgId}/question-sets/${set._id}`;
    raceBarrier({ model: 'QuestionSet', op: 'findOneAndUpdate', where: updatesOf(set._id) });
    const responses = await Promise.all([
      api().put(url).set(authHeader(org.owner.token)).send({ questions: ALPHA, version: 0 }),
      api().put(url).set(authHeader(org.admin.token)).send({ questions: BETA, version: 0 }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const stored = await QuestionSet.findById(set._id).lean();
    expect(stored!.__v).toBe(1);
    expect(texts(stored!.questions)).toEqual(texts(responses.find((r) => r.status === 200)!.body.data.questionSet.questions));
  });

  it('[TC-QSET-P2D-010] a set of another organization is 404 even with a matching version (tenant isolation before version check)', async () => {
    const a = await orgWithStaff(OrganizationType.INSTITUTE);
    const b = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(b.owner.user._id, { organizationId: b.organization._id, name: 'B only' });
    const res = await api().put(`/api/v1/organizations/${a.orgId}/question-sets/${set._id}`).set(authHeader(a.owner.token)).send({ name: 'Cross', version: 0 });
    expect(res.status).toBe(404);
    expect((await QuestionSet.findById(set._id).lean())!.name).toBe('B only');
  });
});
