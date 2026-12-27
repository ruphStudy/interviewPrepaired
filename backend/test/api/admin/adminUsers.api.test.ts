/**
 * QA Phase 2, group A: Super Admin user management over real HTTP.
 * GET/PUT/DELETE /api/v1/admin/users[/:id] — listing, search, filters, pagination, profile and role changes,
 * activation, and the privacy-safe deletion lifecycle. Every mutation is checked in the database afterwards.
 */
import { api } from '../helpers/app';
import { createUser, createUserWithToken, authHeader, testEmail, TEST_PASSWORD } from '../helpers/factories';
import { User } from '../../../src/models/user.model';
import { AuthSession } from '../../../src/models/AuthSession.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { ADMIN_BASE, createSuperAdmin, seedInterview, oid } from './fixtures';

const USERS = `${ADMIN_BASE}/users`;

interface ListedUser {
  _id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
  [key: string]: unknown;
}

describe('Super Admin user list, search, filters and pagination', () => {
  it('[TC-ADM-USR-001] the list returns every account newest first with total and page metadata, never a password', async () => {
    const { token } = await createSuperAdmin();
    await createUser({ label: 'list-a' });
    await createUser({ label: 'list-b' });
    const res = await api().get(USERS).set(authHeader(token));
    expect(res.status).toBe(200);
    const total = await User.countDocuments();
    expect(res.body.data.pagination).toEqual({ page: 1, limit: 10, total, pages: Math.ceil(total / 10) });
    const users: ListedUser[] = res.body.data.users;
    expect(users).toHaveLength(Math.min(total, 10));
    const created = users.map((u) => new Date(u.createdAt).getTime());
    expect([...created].sort((a, b) => b - a)).toEqual(created);
    for (const u of users) {
      expect(u).not.toHaveProperty('password');
      expect(u).not.toHaveProperty('resetPasswordToken');
      expect(u).not.toHaveProperty('emailVerificationTokenHash');
      expect(u).not.toHaveProperty('emailVerificationCodeHash');
      expect(u).not.toHaveProperty('tokensInvalidBefore');
    }
  });

  it('[TC-ADM-USR-002] page and limit slice the list without overlap, and a page past the end is empty with the same total', async () => {
    const { token } = await createSuperAdmin();
    for (let i = 0; i < 5; i++) await createUser({ label: `page-${i}` });
    // Distinct creation times for every account, so page boundaries are deterministic.
    const everyone = await User.find().select('_id');
    for (const [i, u] of everyone.entries()) {
      await User.collection.updateOne({ _id: u._id }, { $set: { createdAt: new Date(Date.now() - (i + 1) * 60_000) } });
    }
    const total = await User.countDocuments();
    const p1 = await api().get(`${USERS}?page=1&limit=2`).set(authHeader(token));
    const p2 = await api().get(`${USERS}?page=2&limit=2`).set(authHeader(token));
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1.body.data.users).toHaveLength(2);
    expect(p2.body.data.users).toHaveLength(2);
    const ids1 = p1.body.data.users.map((u: ListedUser) => u._id);
    const ids2 = p2.body.data.users.map((u: ListedUser) => u._id);
    expect(ids1.filter((id: string) => ids2.includes(id))).toEqual([]);
    expect(p2.body.data.pagination).toEqual({ page: 2, limit: 2, total, pages: Math.ceil(total / 2) });

    const beyond = await api().get(`${USERS}?page=50&limit=100`).set(authHeader(token));
    expect(beyond.status).toBe(200);
    expect(beyond.body.data.users).toEqual([]);
    expect(beyond.body.data.pagination.total).toBe(total);
  });

  it('[TC-ADM-USR-003] search matches name or email case-insensitively, and the role filter returns only that role', async () => {
    const { token } = await createSuperAdmin();
    const marked = await createUser({ label: 'zebracorn', name: 'Unique Zebracorn Person' });
    await createUser({ label: 'ordinary' });
    const otherAdmin = await createUser({ label: 'second-admin', role: 'admin' });

    const byName = await api().get(`${USERS}?search=ZEBRACORN`).set(authHeader(token));
    expect(byName.status).toBe(200);
    expect(byName.body.data.users.map((u: ListedUser) => u._id)).toEqual([marked._id.toString()]);
    expect(byName.body.data.pagination.total).toBe(1);

    const byEmail = await api().get(`${USERS}?search=${encodeURIComponent(marked.email.split('@')[0])}`).set(authHeader(token));
    expect(byEmail.body.data.users.map((u: ListedUser) => u.email)).toEqual([marked.email]);

    const admins = await api().get(`${USERS}?role=admin&limit=100`).set(authHeader(token));
    expect(admins.status).toBe(200);
    expect(admins.body.data.users.every((u: ListedUser) => u.role === 'admin')).toBe(true);
    expect(admins.body.data.users.map((u: ListedUser) => u._id)).toContain(otherAdmin._id.toString());
    expect(admins.body.data.pagination.total).toBe(await User.countDocuments({ role: 'admin' }));

    const none = await api().get(`${USERS}?search=no-such-person-anywhere`).set(authHeader(token));
    expect(none.body.data).toEqual({ users: [], pagination: { page: 1, limit: 10, total: 0, pages: 0 } });
  });

  it.each([
    ['page=0', 'Page must be a positive integer'],
    ['limit=0', 'Limit must be between 1 and 100'],
    ['limit=101', 'Limit must be between 1 and 100'],
    ['role=owner', 'Invalid role'],
  ])('[TC-ADM-USR-004] invalid list query %s is rejected with 400', async (query, message) => {
    const { token } = await createSuperAdmin();
    const res = await api().get(`${USERS}?${query}`).set(authHeader(token));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
  });
});

describe('Super Admin user detail', () => {
  it('[TC-ADM-USR-005] the detail returns the profile and interview statistics computed from the user\'s own interviews', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'detail' });
    const other = await createUser({ label: 'detail-other' });
    await seedInterview(subject, { status: 'completed', averageOverallScore: 6 });
    await seedInterview(subject, { status: 'evaluated', averageOverallScore: 8 });
    await seedInterview(subject, { status: 'in-progress' });
    await seedInterview(other, { status: 'completed', averageOverallScore: 2 });

    const res = await api().get(`${USERS}/${subject._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(subject.email);
    expect(res.body.data.user).not.toHaveProperty('password');
    expect(res.body.data.interviewStats).toMatchObject({ total: 3, completed: 1, evaluated: 1, averageScore: 7 });
  });

  it('[TC-ADM-USR-006] a user without interviews gets zeroed statistics; unknown id is 404 and a malformed id is 400', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'no-interviews' });
    const res = await api().get(`${USERS}/${subject._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.interviewStats).toEqual({ total: 0, completed: 0, evaluated: 0, averageScore: 0 });

    expect((await api().get(`${USERS}/${oid()}`).set(authHeader(token))).status).toBe(404);
    const bad = await api().get(`${USERS}/not-an-id`).set(authHeader(token));
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('Invalid user ID');
  });
});

describe('Super Admin profile, role and activation changes', () => {
  it('[TC-ADM-USR-007] name and email updates persist (email normalised to lower case) and other fields are left untouched', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'edit' });
    const newEmail = testEmail('edited').toUpperCase();
    const res = await api().put(`${USERS}/${subject._id}`).set(authHeader(token)).send({ name: 'Edited Name', email: newEmail });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'Edited Name', email: newEmail.toLowerCase(), role: 'user', isActive: true });
    expect(res.body.data).not.toHaveProperty('password');

    const stored = await User.findById(subject._id);
    // QA-5C (QA-BL-371, approved): a real email change resets verification until the new address is proven.
    expect(stored).toMatchObject({ name: 'Edited Name', email: newEmail.toLowerCase(), role: 'user', isActive: true, isVerified: false });

    const partial = await api().put(`${USERS}/${subject._id}`).set(authHeader(token)).send({ isActive: true });
    expect(partial.status).toBe(200);
    expect(await User.findById(subject._id)).toMatchObject({ name: 'Edited Name', email: newEmail.toLowerCase() });
  });

  it('[TC-ADM-USR-008] deactivating a user locks out their existing session immediately; reactivating does not restore it (QA-BL-300)', async () => {
    const { token } = await createSuperAdmin();
    const { user, token: userToken } = await createUserWithToken({ label: 'deactivate' });
    expect((await api().get('/api/v1/auth/me').set(authHeader(userToken))).status).toBe(200);

    const off = await api().put(`${USERS}/${user._id}`).set(authHeader(token)).send({ isActive: false });
    expect(off.status).toBe(200);
    expect(off.body.data.isActive).toBe(false);
    expect((await User.findById(user._id))!.isActive).toBe(false);

    const blocked = await api().get('/api/v1/auth/me').set(authHeader(userToken));
    expect(blocked.status).toBe(401);
    expect(blocked.body.code).toBe('ACCOUNT_INACTIVE');

    const on = await api().put(`${USERS}/${user._id}`).set(authHeader(token)).send({ isActive: true });
    expect(on.status).toBe(200);
    // QA-5B (QA-BL-300, approved): deactivation revoked the session, so reactivation does not bring it back; the
    // user signs in again.
    const stale = await api().get('/api/v1/auth/me').set(authHeader(userToken));
    expect(stale.status).toBe(401);
    expect(stale.body.code).toBe('AUTH_SESSION_REVOKED');
    expect((await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD })).status).toBe(200);
  });

  it('[TC-ADM-USR-009] promoting a user to admin grants admin routes at once, and demoting removes them at once', async () => {
    const { token } = await createSuperAdmin();
    const { user, token: userToken } = await createUserWithToken({ label: 'promote' });
    expect((await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(userToken))).status).toBe(403);

    expect((await api().put(`${USERS}/${user._id}`).set(authHeader(token)).send({ role: 'admin' })).status).toBe(200);
    expect((await User.findById(user._id))!.role).toBe('admin');
    expect((await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(userToken))).status).toBe(200);

    expect((await api().put(`${USERS}/${user._id}`).set(authHeader(token)).send({ role: 'user' })).status).toBe(200);
    expect((await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(userToken))).status).toBe(403);
  });

  it('[TC-ADM-USR-010] changing an email to one another account already uses is a 409 and changes nothing', async () => {
    const { token } = await createSuperAdmin();
    const a = await createUser({ label: 'dup-a' });
    const b = await createUser({ label: 'dup-b' });
    const res = await api().put(`${USERS}/${b._id}`).set(authHeader(token)).send({ email: a.email });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DUPLICATE_RECORD');
    expect(JSON.stringify(res.body)).not.toContain(a.email);
    expect((await User.findById(b._id))!.email).toBe(b.email);
  });

  it.each([
    [{ name: '' }, 'Name cannot be empty'],
    [{ email: 'not-an-email' }, 'Invalid email'],
    [{ role: 'owner' }, 'Invalid role'],
    [{ isActive: 'sometimes' }, 'isActive must be a boolean'],
  ])('[TC-ADM-USR-011] invalid update %j is rejected with 400 and nothing is written', async (body, message) => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'bad-edit' });
    const res = await api().put(`${USERS}/${subject._id}`).set(authHeader(token)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await User.findById(subject._id)).toMatchObject({ name: subject.name, email: subject.email, role: 'user', isActive: true });
  });

  it('[TC-ADM-USR-012] updating an unknown user is a 404 and a malformed id is a 400', async () => {
    const { token } = await createSuperAdmin();
    expect((await api().put(`${USERS}/${oid()}`).set(authHeader(token)).send({ name: 'Ghost' })).status).toBe(404);
    expect((await api().put(`${USERS}/123`).set(authHeader(token)).send({ name: 'Ghost' })).status).toBe(400);
  });

  it('[TC-ADM-USR-013] one Super Admin can deactivate another Super Admin, who then loses admin access', async () => {
    const { token } = await createSuperAdmin('admin-one');
    const { user: second, token: secondToken } = await createSuperAdmin('admin-two');
    const res = await api().put(`${USERS}/${second._id}`).set(authHeader(token)).send({ isActive: false });
    expect(res.status).toBe(200);
    expect((await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(secondToken))).status).toBe(401);
  });
});

describe('Super Admin account deletion (privacy lifecycle)', () => {
  it('[TC-ADM-USR-014] deleting a user revokes sessions, anonymises the row in place, audits the admin as actor and queues cleanup once', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const { user: subject, token: subjectToken } = await createUserWithToken({ label: 'delete-me' });
    const originalEmail = subject.email;
    await seedInterview(subject);

    const res = await api().delete(`${USERS}/${subject._id}`).set(authHeader(token));
    expect(res.status).toBe(202);
    expect(res.body.success).toBe(true);

    const stored = await User.findById(subject._id);
    expect(stored).not.toBeNull();
    expect(stored).toMatchObject({ isDeleted: true, isActive: false, name: 'Deleted User', email: `deleted.${subject._id}@deleted.invalid` });
    expect(await User.countDocuments({ email: originalEmail })).toBe(0);

    const sessions = await AuthSession.find({ userId: subject._id });
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.every((s) => s.status === 'revoked' && Boolean(s.revokedAt))).toBe(true);
    const stale = await api().get('/api/v1/auth/me').set(authHeader(subjectToken));
    expect(stale.status).toBe(401);
    expect(stale.body.code).toBe('AUTH_SESSION_REVOKED');

    const audits = await PrivacyActionAudit.find({ subjectUserId: subject._id });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'deletion_requested', status: 'processing' });
    expect(audits[0].actorUserId!.toString()).toBe(admin._id.toString());

    const jobs = await OperationalJob.find({ jobType: OperationalJobType.ACCOUNT_DELETION });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: 'pending', idempotencyKey: `account-deletion:${subject._id}` });
    // QA-BL-370 (QA-5C): the job payload now carries source 'admin' so the job re-checks sole ownership.
    expect(jobs[0].payload).toEqual({ userId: subject._id.toString(), originalEmail, source: 'admin' });

    // Repeating the request is accepted but neither re-audits nor re-queues.
    expect((await api().delete(`${USERS}/${subject._id}`).set(authHeader(token))).status).toBe(202);
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: subject._id })).toBe(1);
    expect(await OperationalJob.countDocuments({ jobType: OperationalJobType.ACCOUNT_DELETION })).toBe(1);
  });

  it('[TC-ADM-USR-015] a Super Admin cannot delete their own account from user management', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const res = await api().delete(`${USERS}/${admin._id}`).set(authHeader(token));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/cannot delete their own account/);
    expect(await User.findById(admin._id)).toMatchObject({ isDeleted: false, isActive: true, email: admin.email });
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: admin._id })).toBe(0);
  });

  it('[TC-ADM-USR-016] deleting an unknown user is a 404 and a malformed id is a 400, with no audit or job written', async () => {
    const { token } = await createSuperAdmin();
    const [audits, jobs] = [await PrivacyActionAudit.countDocuments(), await OperationalJob.countDocuments()];
    expect((await api().delete(`${USERS}/${oid()}`).set(authHeader(token))).status).toBe(404);
    expect((await api().delete(`${USERS}/nope`).set(authHeader(token))).status).toBe(400);
    expect(await PrivacyActionAudit.countDocuments()).toBe(audits);
    expect(await OperationalJob.countDocuments()).toBe(jobs);
  });

  it('[TC-ADM-USR-017] a deleted account is listed only under its anonymised identity; searching the old email finds nothing', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'forget-me' });
    expect((await api().delete(`${USERS}/${subject._id}`).set(authHeader(token))).status).toBe(202);
    const byOld = await api().get(`${USERS}?search=${encodeURIComponent(subject.email)}`).set(authHeader(token));
    expect(byOld.body.data.pagination.total).toBe(0);
    const byNew = await api().get(`${USERS}?search=${encodeURIComponent(`deleted.${subject._id}`)}`).set(authHeader(token));
    expect(byNew.body.data.users.map((u: ListedUser) => u.email)).toEqual([`deleted.${subject._id}@deleted.invalid`]);
  });

  it('[TC-ADM-USR-018] a deleted account cannot sign in again with its old password', async () => {
    const { token } = await createSuperAdmin();
    const subject = await createUser({ label: 'no-return' });
    expect((await api().delete(`${USERS}/${subject._id}`).set(authHeader(token))).status).toBe(202);
    const login = await api().post('/api/v1/auth/login').send({ email: subject.email, password: 'Qa-Test-Passw0rd-1' });
    expect(login.status).toBe(401);
  });
});
