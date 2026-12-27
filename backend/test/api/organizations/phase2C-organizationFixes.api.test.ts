/**
 * QA Phase 2C (workstream D) — regression tests for the organization-route fixes:
 * QA-BL-091 (PUT /:id settings merge), QA-BL-092 (one pending invitation per email, database-enforced),
 * QA-BL-109 (billing email), QA-BL-082 (collaboration inbox paging), QA-BL-015 (writes behind view
 * permissions respect suspension), QA-BL-064 (knowledge-document upload rejections are 400).
 * The linked defect tests live in test/defects/phase2-E/F/H.defect.test.ts.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUser, testEmail, tokenFor } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { as, orgUrl, orgWithStaff } from './fixtures';
import OrganizationInvitation, { PENDING_INVITATION_UNIQUE_INDEX } from '../../../src/models/OrganizationInvitation.model';
import { OrganizationBillingProfile } from '../../../src/models/OrganizationBillingProfile.model';
import OrganizationKnowledgeDocument from '../../../src/models/OrganizationKnowledgeDocument.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { migrateOrganizationInvitationPendingUniqueIndex } from '../../../src/migrations/organizationInvitationPendingUniqueIndex';
import { raceBarrier, restoreRaceBarriers, sameId } from '../../defects/helpers/raceBarrier';
import { OrganizationInvitationStatus } from '../../../src/constants/organizationInvitation';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  restoreRaceBarriers();
  jest.restoreAllMocks();
});

const pendingCount = (organizationId: unknown, email: string) =>
  OrganizationInvitation.countDocuments({ organizationId: organizationId as Types.ObjectId, email, status: OrganizationInvitationStatus.PENDING });

describe('QA-BL-091: PUT /organizations/:id merges settings', () => {
  it('[TC-ORG-P2CD-001] an empty settings object keeps every saved setting; a timezone change keeps the others; unknown keys are ignored', async () => {
    const org = await orgWithStaff();
    const settingsUrl = orgUrl(org.organization, '/settings');
    await as(org.ownerToken).put(settingsUrl, { timezone: 'Asia/Tokyo', locale: 'fr-FR', timeFormat: '24h' }).expect(200);

    await as(org.ownerToken).put(orgUrl(org.organization), { settings: {} }).expect(200);
    expect((await as(org.ownerToken).get(settingsUrl)).body.data.settings).toMatchObject({ timezone: 'Asia/Tokyo', locale: 'fr-FR', timeFormat: '24h' });

    await as(org.ownerToken).put(orgUrl(org.organization), { name: 'Renamed org', settings: { timezone: 'Europe/Paris', locale: 'de-DE' } }).expect(200);
    const after = (await as(org.ownerToken).get(settingsUrl)).body.data.settings;
    // Only timezone is accepted through PUT /:id; locale still comes only from PUT /:id/settings.
    expect(after).toMatchObject({ timezone: 'Europe/Paris', locale: 'fr-FR', timeFormat: '24h' });
  });

  it('[TC-ORG-P2CD-002] a member without organization:update still cannot change settings through PUT /:id (403) and nothing changes', async () => {
    const org = await orgWithStaff();
    const trainer = await org.staff(OrganizationMemberRole.TRAINER);
    const res = await as(trainer.token).put(orgUrl(org.organization), { settings: { timezone: 'Europe/London' } });
    expect(res.status).toBe(403);
    expect((await as(org.ownerToken).get(orgUrl(org.organization, '/settings'))).body.data.settings.timezone).not.toBe('Europe/London');
  });
});

describe('QA-BL-092: at most one pending invitation per organization and email', () => {
  it('[TC-ORG-P2CD-003] the database enforces it: a partial unique index on {organizationId, email} for pending invitations exists', async () => {
    const indexes = await OrganizationInvitation.collection.indexes();
    const index = indexes.find((i) => i.name === PENDING_INVITATION_UNIQUE_INDEX);
    expect(index).toMatchObject({ unique: true, key: { organizationId: 1, email: 1 }, partialFilterExpression: { status: 'pending' } });
    // A direct second insert (bypassing the service) is refused by MongoDB itself.
    const { organization, owner } = await createOrganization();
    const base = { organizationId: organization._id, email: testEmail('idx'), role: OrganizationMemberRole.MEMBER, status: OrganizationInvitationStatus.PENDING, invitedByUserId: owner._id, expiresAt: new Date(Date.now() + 86400000) };
    await OrganizationInvitation.create({ ...base, tokenHash: `h-${new Types.ObjectId()}` });
    await expect(OrganizationInvitation.create({ ...base, tokenHash: `h-${new Types.ObjectId()}` })).rejects.toMatchObject({ code: 11000 });
  });

  it('[TC-ORG-P2CD-004] five simultaneous invitations: every request succeeds (201, never 500), one pending row, and only the last emailed link is live', async () => {
    const org = await orgWithStaff();
    const person = await createUser({ label: 'p2c-double' });
    raceBarrier({ model: 'OrganizationInvitation', op: 'save', isNew: true, where: (d) => sameId(d.get('organizationId'), org.organization._id) && d.get('email') === person.email });
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email: person.email, role: 'member' })));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await pendingCount(org.organization._id, person.email)).toBe(1);

    const tokens = mail.to(person.email).map((m) => extractLinkToken(m, 'accept-invite'));
    expect(tokens.length).toBeGreaterThanOrEqual(1);
    const live = await Promise.all(tokens.map(async (t) => (await api().get(`/api/v1/organization-invitations/${t}`)).status));
    expect(live.filter((s) => s === 200)).toHaveLength(1);
  });

  it('[TC-ORG-P2CD-005] a revoked invitation does not block a new one, and the new pending row coexists with the revoked history', async () => {
    const org = await orgWithStaff();
    const email = testEmail('p2c-revoke');
    const first = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email, role: 'member' });
    expect(first.status).toBe(201);
    const invitationId = first.body.data.invitation.id;
    expect((await as(org.ownerToken).delete(orgUrl(org.organization, `/invitations/${invitationId}`))).status).toBe(200);
    const second = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email, role: 'admin' });
    expect(second.status).toBe(201);
    expect(second.body.data.invitation.id).not.toBe(invitationId);
    expect(await pendingCount(org.organization._id, email)).toBe(1);
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id, email })).toBe(2);
  });

  it('[TC-ORG-P2CD-006] if the pending row keeps changing under the request, the answer is a clean, retryable 409 INVITATION_CONFLICT (never 500) and no row is written', async () => {
    const org = await orgWithStaff();
    const email = testEmail('p2c-conflict');
    const duplicate = Object.assign(new Error('E11000 duplicate key error'), { code: 11000, keyPattern: { organizationId: 1, email: 1 } });
    const create = jest.spyOn(OrganizationInvitation, 'create').mockRejectedValue(duplicate as never);
    const res = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email, role: 'member' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVITATION_CONFLICT');
    expect(create).toHaveBeenCalledTimes(3);
    expect(await OrganizationInvitation.countDocuments({ organizationId: org.organization._id, email })).toBe(0);
  });

  it('[TC-ORG-P2CD-007] the same email can have one pending invitation in each of two organizations', async () => {
    const a = await orgWithStaff();
    const b = await orgWithStaff();
    const email = testEmail('p2c-two-orgs');
    await as(a.ownerToken).post(orgUrl(a.organization, '/invitations'), { email, role: 'member' }).expect(201);
    await as(b.ownerToken).post(orgUrl(b.organization, '/invitations'), { email, role: 'member' }).expect(201);
    expect(await OrganizationInvitation.countDocuments({ email, status: OrganizationInvitationStatus.PENDING })).toBe(2);
  });
});

describe('QA-BL-109: billing profile email', () => {
  it('[TC-ORG-P2CD-008] a valid billing email is stored (normalized whitespace); "" and null still clear it; over-long or malformed values are 400', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const url = orgUrl(inst.organization, '/billing/profile');
    const ok = await as(inst.ownerToken).patch(url, { billingEmail: '  accounts@qa.example.com ' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.billingEmail).toBe('accounts@qa.example.com');

    expect((await as(inst.ownerToken).patch(url, { billingEmail: 'still not an email' })).status).toBe(400);
    expect((await as(inst.ownerToken).patch(url, { billingEmail: `${'a'.repeat(250)}@qa.example.com` })).status).toBe(400);
    expect((await OrganizationBillingProfile.findOne({ organizationId: inst.organization._id }).lean())!.billingEmail).toBe('accounts@qa.example.com');

    expect((await as(inst.ownerToken).patch(url, { billingEmail: '' })).status).toBe(200);
    expect((await as(inst.ownerToken).patch(url, { billingEmail: null })).status).toBe(200);
  });
});

describe('QA-BL-082: collaboration inbox paging', () => {
  it('[TC-ORG-P2CD-009] page 0, limit 0 and limit 101 are 400 on both inboxes; page 1-n with limit 1-100 are accepted', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    for (const path of ['notifications', 'mentions']) {
      const url = `/api/v1/organizations/${organization._id}/collaboration/${path}`;
      for (const query of [{ page: 0 }, { limit: 0 }, { limit: 101 }, { page: 'abc' }]) {
        const res = await api().get(url).set(authHeader(token)).query(query);
        expect(res.status).toBe(400);
      }
      const ok = await api().get(url).set(authHeader(token)).query({ page: 3, limit: 100 });
      expect(ok.status).toBe(200);
      expect(ok.body.data.pagination).toMatchObject({ page: 3, limit: 100 });
    }
  });
});

describe('QA-BL-015: writes behind a view permission respect a suspended or archived organization', () => {
  it('[TC-ORG-P2CD-010] marking notifications read is 409 on a suspended or archived organization; reading the inbox stays open', async () => {
    for (const status of [OrganizationStatus.SUSPENDED, OrganizationStatus.ARCHIVED]) {
      const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY, status });
      const token = await tokenFor(owner);
      const base = `/api/v1/organizations/${organization._id}/collaboration/notifications`;
      expect((await api().get(base).set(authHeader(token))).status).toBe(200);
      const one = await api().patch(`${base}/${new Types.ObjectId()}/read`).set(authHeader(token));
      expect(one.status).toBe(409);
      const all = await api().post(`${base}/read-all`).set(authHeader(token));
      expect(all.status).toBe(409);
      expect(all.body.message).toBe(status === OrganizationStatus.SUSPENDED ? 'Organization is suspended' : 'Organization is archived');
    }
  });

  it('[TC-ORG-P2CD-011] on an active organization every member, including the plain member role, can still mark their notifications read', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const memberUser = await createUser({ label: 'p2c-member' });
    await addMember(organization, memberUser, OrganizationMemberRole.MEMBER);
    for (const user of [owner, memberUser]) {
      const res = await api().post(`/api/v1/organizations/${organization._id}/collaboration/notifications/read-all`).set(authHeader(await tokenFor(user)));
      expect(res.status).toBe(200);
    }
  });

  it('[TC-ORG-P2CD-012] the knowledge-analytics build needs interviews:manage: refused on a suspended organization (409) and for the member role (403)', async () => {
    const suspended = await createOrganization({ type: OrganizationType.COMPANY, status: OrganizationStatus.SUSPENDED });
    const build = (orgId: unknown) => `/api/v1/organizations/${orgId}/interviews/${new Types.ObjectId()}/knowledge-analytics/build`;
    const blocked = await api().post(build(suspended.organization._id)).set(authHeader(await tokenFor(suspended.owner)));
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toBe('Organization is suspended');

    const active = await createOrganization({ type: OrganizationType.COMPANY });
    const memberUser = await createUser({ label: 'p2c-kb-member' });
    await addMember(active.organization, memberUser, OrganizationMemberRole.MEMBER);
    expect((await api().post(build(active.organization._id)).set(authHeader(await tokenFor(memberUser)))).status).toBe(403);
    // A recruiter (analytics:view + interviews:manage) still passes the guard; the random interview id is then not found.
    const recruiter = await createUser({ label: 'p2c-kb-recruiter' });
    await addMember(active.organization, recruiter, OrganizationMemberRole.RECRUITER);
    const res = await api().post(build(active.organization._id)).set(authHeader(await tokenFor(recruiter)));
    expect([403, 409]).not.toContain(res.status);
    expect(res.status).toBeLessThan(500);
  });
});

describe('QA-BL-064: knowledge-document upload rejections', () => {
  it('[TC-ORG-P2CD-013] unsupported types are 400 UNSUPPORTED_FILE_TYPE with the allowed list, store nothing, and a valid .txt upload still succeeds', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(owner);
    const kb = await api().post(`/api/v1/organizations/${organization._id}/knowledge-bases`).set(authHeader(token)).send({ name: 'P2C KB' }).expect(201);
    const upload = `/api/v1/organizations/${organization._id}/knowledge-bases/${kb.body.data.id}/documents/upload`;

    for (const [filename, contentType] of [['tool.exe', 'application/octet-stream'], ['data.json', 'application/json'], ['page.pdf', 'text/html']]) {
      const res = await api().post(upload).set(authHeader(token)).attach('file', Buffer.from('content'), { filename, contentType });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('UNSUPPORTED_FILE_TYPE');
      expect(res.body.message).toMatch(/^Unsupported file type\. Supported types: /);
    }
    expect(await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kb.body.data.id })).toBe(0);

    const ok = await api().post(upload).set(authHeader(token)).attach('file', Buffer.from('Plain knowledge text.'), { filename: 'notes.txt', contentType: 'text/plain' });
    expect(ok.status).toBe(201);
    expect(await OrganizationKnowledgeDocument.countDocuments({ knowledgeBaseId: kb.body.data.id })).toBe(1);
  });
});

describe('QA-BL-092 migration: organizationInvitationPendingUniqueIndex (in-memory database only)', () => {
  it('[TC-ORG-P2CD-014] dry run reports duplicates without changing anything; apply aborts without --revoke-duplicates; with it, keeps the newest pending row, revokes the rest, builds the index; re-run is a no-op', async () => {
    const collection = OrganizationInvitation.collection;
    await collection.dropIndex(PENDING_INVITATION_UNIQUE_INDEX);
    try {
      const { organization, owner } = await createOrganization();
      const email = testEmail('p2c-mig');
      const row = (n: number) => ({
        organizationId: organization._id, email, role: 'member', status: 'pending', invitedByUserId: owner._id,
        tokenHash: `mig-${n}-${new Types.ObjectId()}`, expiresAt: new Date(Date.now() + 86400000),
        createdAt: new Date(Date.now() - (10 - n) * 1000), updatedAt: new Date(Date.now() - (10 - n) * 1000),
      });
      const inserted = await collection.insertMany([row(1), row(2), row(3)]);
      const newestId = inserted.insertedIds[2];

      const dry = await migrateOrganizationInvitationPendingUniqueIndex();
      expect(dry).toMatchObject({ apply: false, indexPresent: false, duplicateGroups: 1, duplicateRows: 2 });
      expect(await pendingCount(organization._id, email)).toBe(3);

      const refused = await migrateOrganizationInvitationPendingUniqueIndex({ apply: true });
      expect(refused.actions[0]).toMatch(/^abort:/);
      expect(await pendingCount(organization._id, email)).toBe(3);
      expect((await collection.indexes()).some((i) => i.name === PENDING_INVITATION_UNIQUE_INDEX)).toBe(false);

      const applied = await migrateOrganizationInvitationPendingUniqueIndex({ apply: true, revokeDuplicates: true });
      expect(applied.actions).toEqual(['revoke 2 older duplicate pending invitation(s)', `create ${PENDING_INVITATION_UNIQUE_INDEX}`]);
      const pending = await OrganizationInvitation.find({ organizationId: organization._id, email, status: OrganizationInvitationStatus.PENDING }).lean();
      expect(pending.map((p) => p._id.toString())).toEqual([newestId.toString()]);
      expect(await OrganizationInvitation.countDocuments({ organizationId: organization._id, email, status: OrganizationInvitationStatus.REVOKED, revokedAt: { $exists: true } })).toBe(2);

      const again = await migrateOrganizationInvitationPendingUniqueIndex({ apply: true, revokeDuplicates: true });
      expect(again).toMatchObject({ indexPresent: true, duplicateGroups: 0, actions: ['nothing to do'] });
    } finally {
      // Leave the collection exactly as the model declares it for any later test in this file.
      if (!(await collection.indexes()).some((i) => i.name === PENDING_INVITATION_UNIQUE_INDEX)) await OrganizationInvitation.syncIndexes();
    }
  });
});
