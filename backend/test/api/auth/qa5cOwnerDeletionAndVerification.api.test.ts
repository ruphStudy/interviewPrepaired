/**
 * QA-5C (workstream X1) over real HTTP:
 *  - QA-BL-370: Super Admin deletion (DELETE /admin/users/:id) of an organization's sole owner is refused with 409
 *    SOLE_OWNER_ORGANIZATIONS and the same errors.organizations list as the QA-BL-301 self-service rule; the deletion
 *    job of an admin deletion re-checks ownership too.
 *  - QA-BL-372: completing an organization invitation (activate) records emailVerifiedAt and one email_verified
 *    security event (metadata.method 'organization_invitation') — only when it actually verifies the account.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUser, createUserWithToken, testEmail, tokenFor } from '../helpers/factories';
import { captureEmails, EmailSink, extractLinkToken } from '../helpers/emailSink';
import { User } from '../../../src/models/user.model';
import Organization from '../../../src/models/Organization.model';
import { AuthSession } from '../../../src/models/AuthSession.model';
import { AuthSecurityEvent } from '../../../src/models/AuthSecurityEvent.model';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OperationalJobType } from '../../../src/constants/operationalJob';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

let superAdmin: { token: string; id: string };
beforeAll(async () => {
  const created = await createUserWithToken({ label: 'x1-super-admin', role: 'admin' });
  superAdmin = { token: created.token, id: created.user._id.toString() };
});

const adminDelete = (userId: unknown) => api().delete(`/api/v1/admin/users/${userId}`).set(authHeader(superAdmin.token));

describe('QA-BL-370: Super Admin deletion of a sole owner', () => {
  it('[TC-QA5C-DEL-001] deleting the sole owner of an active company is refused with 409 SOLE_OWNER_ORGANIZATIONS listing the organization; nothing changes', async () => {
    const { owner, organization } = await createOrganization({ name: 'Sole Admin Target Ltd' });
    const ownerToken = await tokenFor(owner);
    const res = await adminDelete(owner._id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SOLE_OWNER_ORGANIZATIONS');
    expect(res.body.message).toContain('Sole Admin Target Ltd');
    expect(res.body.message).toMatch(/transfer ownership/i);
    expect(res.body.errors.organizations).toEqual([
      { id: organization._id.toString(), name: 'Sole Admin Target Ltd', type: 'company', status: 'active' },
    ]);

    const stored = await User.findById(owner._id).select('+deletionClaimedAt').lean();
    expect(stored).toMatchObject({ isDeleted: false, isActive: true, email: owner.email });
    expect(stored!.deletionClaimedAt).toBeUndefined();
    expect(await PrivacyActionAudit.countDocuments({ subjectUserId: owner._id })).toBe(0);
    expect(await OperationalJob.countDocuments({ 'payload.userId': owner._id.toString() })).toBe(0);
    expect(await AuthSession.countDocuments({ userId: owner._id, status: 'active' })).toBe(1);
    expect((await api().get('/api/v1/auth/me').set(authHeader(ownerToken))).status).toBe(200);
  });

  it('[TC-QA5C-DEL-002] an institute and a suspended organization block too; an archived one does not; a non-owner admin member can be deleted', async () => {
    const owner = await createUser({ label: 'multi-owner' });
    await createOrganization({ owner, type: OrganizationType.INSTITUTE, name: 'Owned Institute' });
    await createOrganization({ owner, status: OrganizationStatus.SUSPENDED, name: 'Suspended Co' });
    await createOrganization({ owner, status: OrganizationStatus.ARCHIVED, name: 'Closed Co' });
    const res = await adminDelete(owner._id);
    expect(res.status).toBe(409);
    expect(res.body.errors.organizations.map((o: { name: string }) => o.name).sort()).toEqual(['Owned Institute', 'Suspended Co']);

    const { organization } = await createOrganization();
    const orgAdmin = await createUser({ label: 'org-admin-not-owner' });
    await addMember(organization, orgAdmin, OrganizationMemberRole.ADMIN);
    expect((await adminDelete(orgAdmin._id)).status).toBe(202);
  });

  it('[TC-QA5C-DEL-003] after the Super Admin transfers ownership the former owner can be deleted (job carries source admin and completes); concurrent admin deletes of a sole owner are all refused', async () => {
    const { owner, organization } = await createOrganization({ name: 'Transfer First Co' });
    const parallel = await Promise.all([adminDelete(owner._id), adminDelete(owner._id)]);
    expect(parallel.map((r) => r.status)).toEqual([409, 409]);

    const successorEmail = testEmail('x1-successor');
    await createUser({ label: 'x1-successor', email: successorEmail });
    const transfer = await api()
      .post(`/api/v1/admin/organizations/${organization._id}/change-owner`)
      .set(authHeader(superAdmin.token))
      .send({ email: successorEmail });
    expect(transfer.status).toBeLessThan(300);
    expect((await Organization.findById(organization._id).lean())!.ownerUserId.toString()).not.toBe(owner._id.toString());

    expect((await adminDelete(owner._id)).status).toBe(202);
    const job = await OperationalJob.findOne({ jobType: OperationalJobType.ACCOUNT_DELETION, 'payload.userId': owner._id.toString() }).lean();
    expect(job!.payload).toEqual({ userId: owner._id.toString(), originalEmail: owner.email, source: 'admin' });
    await operationalJobService.runOnce();
    expect((await OperationalJob.findById(job!._id).lean())!.status).toBe('completed');
  });

  it('[TC-QA5C-DEL-004] job-time re-check for an admin deletion: an organization handed to the account after the request dead-letters the job with SOLE_OWNER_ORGANIZATIONS and keeps the audit processing', async () => {
    const user = await createUser({ label: 'x1-late-owner' });
    expect((await adminDelete(user._id)).status).toBe(202);
    const { organization } = await createOrganization({ name: 'Late Admin Transfer Ltd' });
    await Organization.updateOne({ _id: organization._id }, { $set: { ownerUserId: user._id as Types.ObjectId } });
    await operationalJobService.runOnce();
    const job = await OperationalJob.findOne({ jobType: OperationalJobType.ACCOUNT_DELETION, 'payload.userId': user._id.toString() }).lean();
    expect(job).toMatchObject({ status: 'dead_letter', failureCode: 'SOLE_OWNER_ORGANIZATIONS' });
    expect(job!.failureMessage).toContain('Late Admin Transfer Ltd');
    expect(await PrivacyActionAudit.findOne({ subjectUserId: user._id, action: 'deletion_requested' }).lean()).toMatchObject({ status: 'processing' });
  });
});

describe('QA-BL-372: invitation activation verifies the email address', () => {
  async function inviteNewPerson(label: string) {
    const { organization, owner } = await createOrganization();
    const email = testEmail(label);
    const res = await api()
      .post(`/api/v1/organizations/${organization._id}/invitations`)
      .set(authHeader(await tokenFor(owner)))
      .send({ email, role: 'member' });
    expect(res.status).toBe(201);
    return { email, token: extractLinkToken(mail.latestTo(email), 'accept-invite') };
  }
  const activate = (token: string) => api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-Invite-Passw0rd-7' });

  it('[TC-QA5C-VER-001] activating a new invitee sets isVerified and emailVerifiedAt and records exactly one email_verified event (method organization_invitation)', async () => {
    const { email, token } = await inviteNewPerson('x1-verify');
    expect(await User.findOne({ email }).lean()).toMatchObject({ isVerified: false, pendingPasswordActivation: true });
    const startedAt = Date.now();
    const res = await activate(token);
    expect(res.status).toBe(200);
    const user = await User.findOne({ email }).lean();
    expect(user).toMatchObject({ isVerified: true, pendingPasswordActivation: false });
    expect(user!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(user!.emailVerifiedAt!.getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
    const events = await AuthSecurityEvent.find({ userId: user!._id, eventType: 'email_verified' }).lean();
    expect(events).toHaveLength(1);
    expect(events[0].metadata).toEqual({ method: 'organization_invitation' });
    expect(JSON.stringify(res.body)).not.toContain('emailVerificationTokenHash');
    expect((await activate(token)).status).toBe(409);
    expect(await AuthSecurityEvent.countDocuments({ userId: user!._id, eventType: 'email_verified' })).toBe(1);
  });

  it('[TC-QA5C-VER-002] an account already verified before activation keeps its original emailVerifiedAt and gets no new email_verified event', async () => {
    const { email, token } = await inviteNewPerson('x1-already');
    const originalVerifiedAt = new Date('2026-01-02T03:04:05.000Z');
    await User.updateOne({ email }, { $set: { isVerified: true, emailVerifiedAt: originalVerifiedAt } });
    expect((await activate(token)).status).toBe(200);
    const user = await User.findOne({ email }).lean();
    expect(user!.emailVerifiedAt!.toISOString()).toBe(originalVerifiedAt.toISOString());
    expect(await AuthSecurityEvent.countDocuments({ userId: user!._id, eventType: 'email_verified' })).toBe(0);
  });
});
