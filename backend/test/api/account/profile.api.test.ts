/**
 * Profile and user records over HTTP (QA Phase 2, group B, module M01 — profile/user parts only).
 *
 * Login, registration, passwords, sessions and the basic own-record/enumeration rules are covered in
 * test/api/auth/*; this file adds the functional profile behaviour: persisted updates, validation, mass-assignment,
 * the admin user list and user administration, and the personal statistics endpoint.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { User } from '../../../src/models/user.model';
import { Interview } from '../../../src/models/interview.model';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const SECRET_FIELDS = ['password', 'emailVerificationTokenHash', 'emailVerificationCodeHash', 'resetPasswordToken', 'failedLoginAttempts', 'loginLockedUntil', 'tokensInvalidBefore'];

async function addInterview(userId: Types.ObjectId, fields: Record<string, unknown>) {
  await Interview.collection.insertOne({
    userId,
    difficulty: 'intermediate',
    experienceYears: 2,
    totalQuestions: 1,
    currentQuestionNumber: 1,
    questions: [],
    updatedAt: new Date(),
    ...fields,
  });
}

describe('Own profile (/auth/me, /auth/profile)', () => {
  it('[TC-PROF-001] GET /auth/me returns the caller\'s profile with defaults and no security fields', async () => {
    const { user, token } = await createUserWithToken({ label: 'me', name: 'QA Me' });
    const res = await api().get('/api/v1/auth/me').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'QA Me', email: user.email, role: 'user', isVerified: true, isActive: true, preferences: { theme: 'auto', notifications: true } });
    for (const f of SECRET_FIELDS) expect(res.body.data).not.toHaveProperty(f);
    expect((await api().get('/api/v1/auth/me')).status).toBe(401);
  });

  it('[TC-PROF-002] PUT /auth/profile persists name, avatar and preferences and /auth/me reads them back', async () => {
    const { user, token } = await createUserWithToken({ label: 'edit' });
    const update = { name: 'QA Renamed', avatar: 'https://cdn.qa.example.com/a.png', preferences: { defaultInterviewType: 'system-design', defaultDifficulty: 'advanced', notifications: false, theme: 'dark' } };
    const res = await api().put('/api/v1/auth/profile').set(authHeader(token)).send(update);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject(update);
    for (const f of SECRET_FIELDS) expect(res.body.data).not.toHaveProperty(f);
    expect(await User.findById(user._id).lean()).toMatchObject(update);
    expect((await api().get('/api/v1/auth/me').set(authHeader(token))).body.data).toMatchObject(update);
    expect(mail.messages).toHaveLength(0); // no email change, no verification mail
  });

  it('[TC-PROF-003] invalid profile values are 400 (never 500) and leave the stored profile unchanged', async () => {
    const { user, token } = await createUserWithToken({ label: 'invalid', name: 'QA Original' });
    const bad: Array<Record<string, unknown>> = [
      { name: '' },
      { name: 'x'.repeat(51) },
      { preferences: { theme: 'neon' } },
      { preferences: { defaultDifficulty: 'impossible' } },
      { preferences: { defaultInterviewType: 'astrology' } },
      { email: 'not-an-email' },
    ];
    for (const body of bad) {
      const res = await api().put('/api/v1/auth/profile').set(authHeader(token)).send(body);
      expect(res.status).toBe(400);
    }
    const stored = await User.findById(user._id).lean();
    expect(stored).toMatchObject({ name: 'QA Original', email: user.email, isVerified: true, preferences: { theme: 'auto' } });
  });

  it('[TC-PROF-004] protected account fields cannot be set through the profile (no mass assignment)', async () => {
    const { user, token } = await createUserWithToken({ label: 'mass' });
    const res = await api().put('/api/v1/auth/profile').set(authHeader(token)).send({
      name: 'QA Mass',
      isVerified: false,
      isDeleted: true,
      isActive: false,
      role: 'admin',
      stats: { totalInterviews: 999, averageScore: 100 },
      createdAt: '2000-01-01T00:00:00.000Z',
    });
    expect(res.status).toBe(200);
    const stored = await User.findById(user._id).lean();
    expect(stored).toMatchObject({ name: 'QA Mass', isVerified: true, isDeleted: false, isActive: true, role: 'user' });
    expect(stored!.stats?.totalInterviews ?? 0).toBe(0);
    expect(new Date(stored!.createdAt).getFullYear()).toBeGreaterThan(2000);
  });
});

describe('User records (/users)', () => {
  it('[TC-PROF-005] a user updates and reads back their own record through /users/:id; name/preferences persist, privileges do not', async () => {
    const { user, token } = await createUserWithToken({ label: 'self-put' });
    const res = await api().put(`/api/v1/users/${user._id}`).set(authHeader(token)).send({ name: 'QA Self Put', preferences: { theme: 'light' }, role: 'admin', isActive: false });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'QA Self Put', preferences: { theme: 'light' }, role: 'user', isActive: true });
    expect(res.body.data).not.toHaveProperty('password');
    expect(await User.findById(user._id).lean()).toMatchObject({ name: 'QA Self Put', role: 'user', isActive: true });
    const readBack = await api().get(`/api/v1/users/${user._id}`).set(authHeader(token));
    expect(readBack.status).toBe(200);
    expect(readBack.body.data).toMatchObject({ _id: user._id.toString(), name: 'QA Self Put', preferences: { theme: 'light' } });
    expect(readBack.body.data).not.toHaveProperty('password');
  });

  it('[TC-PROF-006] a super admin can rename, promote and deactivate another user; deactivation cuts the user\'s session; bad values are 400', async () => {
    const admin = await createUserWithToken({ label: 'admin', role: 'admin' });
    const target = await createUserWithToken({ label: 'managed' });
    const res = await api().put(`/api/v1/users/${target.user._id}`).set(authHeader(admin.token)).send({ name: 'QA Managed', role: 'admin' });
    expect(res.status).toBe(200);
    expect(await User.findById(target.user._id).lean()).toMatchObject({ name: 'QA Managed', role: 'admin', isActive: true });

    const off = await api().put(`/api/v1/users/${target.user._id}`).set(authHeader(admin.token)).send({ isActive: false, role: 'user' });
    expect(off.status).toBe(200);
    expect(await User.findById(target.user._id).lean()).toMatchObject({ isActive: false, role: 'user' });
    expect((await api().get('/api/v1/auth/me').set(authHeader(target.token))).status).toBe(401);

    expect((await api().put(`/api/v1/users/${target.user._id}`).set(authHeader(admin.token)).send({ role: 'superuser' })).status).toBe(400);
    expect((await api().put(`/api/v1/users/${new Types.ObjectId()}`).set(authHeader(admin.token)).send({ name: 'x' })).status).toBe(404);
    expect(await User.findById(target.user._id).lean()).toMatchObject({ role: 'user' });
  });

  it('[TC-PROF-007] the admin user list paginates with correct totals and pages, never includes passwords, and is admin-only', async () => {
    const admin = await createUserWithToken({ label: 'lister', role: 'admin' });
    for (let i = 0; i < 4; i++) await createUser({ label: 'listed' });
    const total = await User.countDocuments();

    const p1 = await api().get('/api/v1/users?page=1&limit=2').set(authHeader(admin.token));
    expect(p1.status).toBe(200);
    expect(p1.body.data).toHaveLength(2);
    expect(p1.body.metadata.pagination).toEqual({ page: 1, limit: 2, total, pages: Math.ceil(total / 2) });
    const ids = new Set<string>();
    for (let page = 1; page <= Math.ceil(total / 2); page++) {
      const res = await api().get(`/api/v1/users?page=${page}&limit=2`).set(authHeader(admin.token));
      for (const u of res.body.data) {
        ids.add(u._id);
        for (const f of SECRET_FIELDS) expect(u).not.toHaveProperty(f);
      }
    }
    expect(ids.size).toBe(total);
    const beyond = await api().get(`/api/v1/users?page=${total + 1}&limit=2`).set(authHeader(admin.token));
    expect(beyond.body.data).toEqual([]);
    expect((await api().get('/api/v1/users').set(authHeader(admin.token))).body.metadata.pagination).toMatchObject({ page: 1, limit: 10 });

    const member = await createUserWithToken({ label: 'not-admin' });
    expect((await api().get('/api/v1/users').set(authHeader(member.token))).status).toBe(403);
    expect((await api().get('/api/v1/users')).status).toBe(401);
  });
});

describe('Personal statistics (/users/stats)', () => {
  it('[TC-PROF-008] stats count only the caller\'s interviews, compute the average of evaluated ones and break down by topic and difficulty', async () => {
    const { user, token } = await createUserWithToken({ label: 'stats' });
    const other = await createUser({ label: 'stats-other' });
    const day = (d: number) => new Date(Date.UTC(2026, 0, d));
    await addInterview(user._id, { topic: 'React', difficulty: 'beginner', status: 'completed', createdAt: day(1), finalReport: { overallScore: 70 } });
    await addInterview(user._id, { topic: 'React', difficulty: 'advanced', status: 'evaluated', createdAt: day(2), finalReport: { overallScore: 81.255 } });
    await addInterview(user._id, { topic: 'Node', difficulty: 'advanced', status: 'in-progress', createdAt: day(3) });
    for (let d = 4; d <= 7; d++) await addInterview(user._id, { topic: 'SQL', difficulty: 'expert', status: 'created', createdAt: day(d) });
    await addInterview(other._id, { topic: 'Foreign', difficulty: 'beginner', status: 'completed', createdAt: day(9), finalReport: { overallScore: 10 } });

    const res = await api().get('/api/v1/users/stats').set(authHeader(token));
    expect(res.status).toBe(200);
    const s = res.body.data;
    expect(s).toMatchObject({
      totalInterviews: 7,
      completedInterviews: 2,
      evaluatedInterviews: 2,
      averageScore: 75.63,
      typeBreakdown: { React: 2, Node: 1, SQL: 4 },
      difficultyBreakdown: { beginner: 1, advanced: 2, expert: 4 },
    });
    expect(s.typeBreakdown).not.toHaveProperty('Foreign');
    expect(s.recentInterviews).toHaveLength(5);
    expect(s.recentInterviews.map((i: { createdAt: string }) => new Date(i.createdAt).getUTCDate())).toEqual([7, 6, 5, 4, 3]);

    const stored = await User.findById(user._id).lean();
    expect(stored!.stats).toMatchObject({ totalInterviews: 7, completedInterviews: 2, averageScore: 75.63 });
  });

  it('[TC-PROF-009] a user with no interviews gets zeroed stats and a null last-interview date', async () => {
    const { token } = await createUserWithToken({ label: 'stats-empty' });
    const res = await api().get('/api/v1/users/stats').set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      totalInterviews: 0,
      completedInterviews: 0,
      evaluatedInterviews: 0,
      averageScore: 0,
      lastInterviewDate: null,
      typeBreakdown: {},
      difficultyBreakdown: {},
      recentInterviews: [],
    });
    expect((await api().get('/api/v1/users/stats')).status).toBe(401);
  });
});
