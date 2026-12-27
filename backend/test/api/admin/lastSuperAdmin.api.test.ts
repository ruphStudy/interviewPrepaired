/**
 * QA Phase 2B — QA-BL-055 (P1): the platform can never be left without an
 * active Super Admin (User.role 'admin', active, not deleted) through
 * self-demotion, deactivation, deletion or concurrent administrator
 * operations, on any of the routes that can remove admin access.
 *
 * Concurrency cases use deterministic race barriers on the write that follows
 * the "is another admin left?" check; with the fix the second operation is
 * serialized behind the first and the barrier simply times out.
 */
import { api } from '../helpers/app';
import { authHeader, createUserWithToken, TEST_PASSWORD } from '../helpers/factories';
import { User } from '../../../src/models/user.model';
import { ADMIN_BASE, createSuperAdmin } from './fixtures';
import { raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';
import { Types } from 'mongoose';

const activeAdmins = (): Promise<number> => User.countDocuments({ role: 'admin', isActive: true, isDeleted: { $ne: true } });

/** Leaves exactly the given admins active: every other admin in this file's database is demoted. */
const onlyAdmins = async (...ids: unknown[]): Promise<void> => {
  await User.updateMany({ role: 'admin', _id: { $nin: ids as Types.ObjectId[] } }, { $set: { role: 'user' } });
};

afterEach(() => {
  restoreRaceBarriers();
});

describe('QA-BL-055 — last active Super Admin protection', () => {
  it('[TC-ADM-SA-001] the sole Super Admin cannot demote or deactivate themselves on the admin route or the users route', async () => {
    const { user: admin, token } = await createSuperAdmin('sole-a');
    await onlyAdmins(admin._id);

    for (const body of [{ role: 'user' }, { isActive: false }, { role: 'user', isActive: false }]) {
      // eslint-disable-next-line no-await-in-loop
      const viaAdmin = await api().put(`${ADMIN_BASE}/users/${admin._id}`).set(authHeader(token)).send(body);
      expect(viaAdmin.status).toBe(400);
      // eslint-disable-next-line no-await-in-loop
      const viaUsers = await api().put(`/api/v1/users/${admin._id}`).set(authHeader(token)).send(body);
      expect(viaUsers.status).toBe(400);
    }
    expect(await User.findById(admin._id).lean()).toMatchObject({ role: 'admin', isActive: true });
    expect(await activeAdmins()).toBe(1);
    // The sole admin still has working access afterwards.
    await api().get(`${ADMIN_BASE}/users`).set(authHeader(token)).expect(200);
  });

  it('[TC-ADM-SA-002] the sole Super Admin cannot delete their own account through self-service privacy deletion', async () => {
    const { user: admin, token } = await createSuperAdmin('sole-b');
    await onlyAdmins(admin._id);

    const res = await api().post('/api/v1/privacy/delete-account').set(authHeader(token)).send({ currentPassword: TEST_PASSWORD, confirmation: 'DELETE' });

    expect(res.status).toBe(400);
    expect(await User.findById(admin._id).lean()).toMatchObject({ role: 'admin', isActive: true, isDeleted: false });
  });

  it('[TC-ADM-SA-003] with another active Super Admin present, demotion, deactivation and deletion are still allowed (no over-blocking)', async () => {
    const { user: a, token: aToken } = await createSuperAdmin('pair-a');
    const { user: b } = await createSuperAdmin('pair-b');
    const { user: c } = await createSuperAdmin('pair-c');
    await onlyAdmins(a._id, b._id, c._id);

    await api().put(`${ADMIN_BASE}/users/${b._id}`).set(authHeader(aToken)).send({ role: 'user' }).expect(200);
    await api().put(`${ADMIN_BASE}/users/${c._id}`).set(authHeader(aToken)).send({ isActive: false }).expect(200);
    expect(await activeAdmins()).toBe(1);
    // Now a is the last one: removing a is refused, but re-promoting b and then deleting b works.
    await api().put(`${ADMIN_BASE}/users/${a._id}`).set(authHeader(aToken)).send({ role: 'user' }).expect(400);
    await api().put(`${ADMIN_BASE}/users/${b._id}`).set(authHeader(aToken)).send({ role: 'admin' }).expect(200);
    await api().delete(`${ADMIN_BASE}/users/${b._id}`).set(authHeader(aToken)).expect(202);
    expect(await activeAdmins()).toBe(1);
    // Ordinary users are unaffected by the guard.
    const { user: plain } = await createUserWithToken({ label: 'plain' });
    await api().put(`${ADMIN_BASE}/users/${plain._id}`).set(authHeader(aToken)).send({ isActive: false }).expect(200);
  });

  it('[TC-ADM-SA-004] two Super Admins demoting each other at the same moment leave exactly one active Super Admin', async () => {
    const { user: a, token: aToken } = await createSuperAdmin('race-a');
    const { user: b, token: bToken } = await createSuperAdmin('race-b');
    await onlyAdmins(a._id, b._id);
    raceBarrier({ model: 'User', op: 'findOneAndUpdate', where: (f) => sameId(f._id, a._id) || sameId(f._id, b._id) });

    const results = await Promise.all([
      api().put(`${ADMIN_BASE}/users/${b._id}`).set(authHeader(aToken)).send({ role: 'user' }),
      api().put(`${ADMIN_BASE}/users/${a._id}`).set(authHeader(bToken)).send({ role: 'user' }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await activeAdmins()).toBe(1);
  });

  it('[TC-ADM-SA-005] two Super Admins deleting each other at the same moment leave exactly one active Super Admin', async () => {
    const { user: a, token: aToken } = await createSuperAdmin('del-a');
    const { user: b, token: bToken } = await createSuperAdmin('del-b');
    await onlyAdmins(a._id, b._id);
    raceBarrier({ model: 'User', op: 'save', isNew: false, where: (d) => sameId(d._id, a._id) || sameId(d._id, b._id) });

    const results = await Promise.all([
      api().delete(`${ADMIN_BASE}/users/${b._id}`).set(authHeader(aToken)),
      api().delete(`${ADMIN_BASE}/users/${a._id}`).set(authHeader(bToken)),
    ]);

    // The second deletion is refused because it would remove the last admin; a refused
    // request by an already-deleted actor is equally acceptable (401), never a success.
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(202);
    expect([400, 401]).toContain(statuses[1]);
    expect(await activeAdmins()).toBe(1);
  });

  it('[TC-ADM-SA-006] a concurrent mix of demotion, deactivation and self-deletion across three admins never ends with zero admins', async () => {
    const { user: a, token: aToken } = await createSuperAdmin('mix-a');
    const { user: b, token: bToken } = await createSuperAdmin('mix-b');
    const { user: c, token: cToken } = await createSuperAdmin('mix-c');
    await onlyAdmins(a._id, b._id, c._id);

    const results = await Promise.all([
      api().put(`${ADMIN_BASE}/users/${b._id}`).set(authHeader(aToken)).send({ role: 'user' }),
      api().put(`/api/v1/users/${c._id}`).set(authHeader(bToken)).send({ isActive: false }),
      api().post('/api/v1/privacy/delete-account').set(authHeader(cToken)).send({ currentPassword: TEST_PASSWORD, confirmation: 'DELETE' }),
      api().put(`${ADMIN_BASE}/users/${a._id}`).set(authHeader(cToken)).send({ isActive: false }),
    ]);

    expect(results.every((r) => r.status < 500)).toBe(true);
    expect(await activeAdmins()).toBeGreaterThanOrEqual(1);
  });
});
