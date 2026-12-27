/**
 * QA-6B — QA-BL-046/047 durable candidate identity linking (docs/design/candidate-identity-linking.md section 13.1),
 * tests required by section 13.4.
 *
 *  - Token claim: POST /candidate-portal/links/claim { token } by a signed-in, active, verified account whose email
 *    equals the invitation's invitedEmail, on a valid, unexpired, unrevoked token. Atomic first claim wins; every
 *    refusal is one generic 409 CANDIDATE_LINK_REFUSED that reveals nothing about another account.
 *  - Portal rule: (a) records linked to the user; (b) unlinked records whose email equals the verified email AND whose
 *    first invitation is at or after the user's emailVerifiedAt. Records linked to someone else never appear.
 *  - Unlink in the same write on candidate anonymization, account deletion (self and admin) and an employer email edit,
 *    one AuthSecurityEvent per link and unlink.
 *
 * Invitation chains are real model rows (test/api/intelligence/fixtures.ts) with a known raw token.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUser, createUserWithToken, testEmail, tokenFor, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, extractCode, EmailSink } from '../helpers/emailSink';
import { createHiringInterview } from '../intelligence/fixtures';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import { AuthSecurityEvent } from '../../../src/models/AuthSecurityEvent.model';
import { User } from '../../../src/models/user.model';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import { candidateIdentityLinkService, CANDIDATE_LINK_REFUSED_MESSAGE } from '../../../src/services/CandidateIdentityLinkService';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const HOUR = 60 * 60 * 1000;
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const claim = (token: string, body: Record<string, unknown>) => api().post('/api/v1/candidate-portal/links/claim').set(authHeader(token)).send(body);
const dashboard = (token: string) => api().get('/api/v1/candidate-portal/dashboard').set(authHeader(token));
const orgNames = (res: { body: { data: { dashboards: Array<{ organization: { name: string } }> } } }) =>
  res.body.data.dashboards.map((d) => d.organization.name).sort();
const linkOf = async (candidateId: string) => EmployerCandidate.findById(candidateId).select('linkedUserId linkedAt linkMethod').lean();
const events = (userId: unknown, eventType: 'candidate_record_linked' | 'candidate_record_unlinked') =>
  AuthSecurityEvent.find({ userId: userId as Types.ObjectId, eventType }).lean();

interface Claimable {
  organizationId: string;
  orgName: string;
  ownerToken: string;
  candidateId: string;
  invitationId: string;
  token: string;
}

/** A real invitation chain for `email` with a known raw token. */
async function claimable(
  email: string,
  opts: { orgName?: string; sentAt?: Date; expiresAt?: Date; status?: EmployerInterviewInvitationStatus } = {}
): Promise<Claimable> {
  const orgName = opts.orgName ?? `QA Link Employer ${new Types.ObjectId().toString().slice(-6)}`;
  const { organization, owner, ownerMember } = await createOrganization({ name: orgName });
  const fx = await createHiringInterview(organization, ownerMember, { jobTitle: `${orgName} Role` });
  const token = crypto.randomBytes(32).toString('base64url');
  await EmployerCandidate.updateOne({ _id: fx.candidateId }, { $set: { email } });
  await EmployerInterviewInvitation.updateOne(
    { _id: fx.invitationId },
    {
      $set: {
        tokenHash: sha256(token),
        invitedEmail: email,
        sentAt: opts.sentAt ?? new Date(),
        expiresAt: opts.expiresAt ?? new Date(Date.now() + 7 * 24 * HOUR),
        status: opts.status ?? EmployerInterviewInvitationStatus.ACTIVE,
      },
    }
  );
  return { organizationId: organization._id.toString(), orgName, ownerToken: await tokenFor(owner), candidateId: fx.candidateId, invitationId: fx.invitationId, token };
}

/** A verified account whose email was verified at `verifiedAt`. */
async function verifiedUser(label: string, verifiedAt: Date, email = testEmail(label)) {
  const u = await createUserWithToken({ label, email });
  await User.updateOne({ _id: u.user._id }, { $set: { emailVerifiedAt: verifiedAt } });
  return u;
}

function expectGenericRefusal(res: { status: number; body: Record<string, unknown> }) {
  expect(res.status).toBe(409);
  expect(res.body.code).toBe('CANDIDATE_LINK_REFUSED');
  expect(res.body.message).toBe(CANDIDATE_LINK_REFUSED_MESSAGE);
}

describe('QA-BL-046/047 token claim', () => {
  it('[TC-QA6B-LNK-001] invite-then-register: the portal shows nothing until the signed-in, verified invitee claims the emailed token; the claim links the record once (linkMethod invitation_token) with one audit event, and repeats are idempotent', async () => {
    const email = testEmail('lnk001');
    const inv = await claimable(email, { sentAt: new Date(Date.now() - HOUR) });
    const user = await verifiedUser('lnk001', new Date(), email);

    const before = await dashboard(user.token);
    expect(before.status).toBe(200);
    expect(before.body.data.dashboards).toEqual([]);
    expect((await api().get(`/api/v1/candidate-portal/assessments/${inv.invitationId}`).set(authHeader(user.token))).status).toBe(404);

    const res = await claim(user.token, { token: inv.token });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ linked: true, alreadyLinked: false });
    const link = await linkOf(inv.candidateId);
    expect(String(link!.linkedUserId)).toBe(String(user.user._id));
    expect(link!.linkMethod).toBe('invitation_token');
    expect(link!.linkedAt).toBeInstanceOf(Date);

    const after = await dashboard(user.token);
    expect(orgNames(after)).toEqual([inv.orgName]);
    expect((await api().get(`/api/v1/candidate-portal/assessments/${inv.invitationId}`).set(authHeader(user.token))).status).toBe(200);

    const again = await claim(user.token, { token: inv.token });
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual({ linked: true, alreadyLinked: true });
    const linked = await events(user.user._id, 'candidate_record_linked');
    expect(linked).toHaveLength(1);
    expect(linked[0].metadata).toEqual({ candidateId: inv.candidateId, organizationId: inv.organizationId, method: 'invitation_token' });
    expect(JSON.stringify(res.body)).not.toMatch(/linkedUserId|tokenHash/);
  });

  it('[TC-QA6B-LNK-002] an account whose email differs from invitedEmail (a forwarded link) is refused generically and nothing is linked', async () => {
    const inv = await claimable(testEmail('lnk002-invitee'));
    const other = await verifiedUser('lnk002-other', new Date(Date.now() - HOUR));
    expectGenericRefusal(await claim(other.token, { token: inv.token }));
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
    expect(await events(other.user._id, 'candidate_record_linked')).toHaveLength(0);
  });

  it('[TC-QA6B-LNK-003] an unverified account is refused at the route (403 EMAIL_NOT_VERIFIED); inactive and deleted accounts are refused by the service; nothing is linked', async () => {
    const email = testEmail('lnk003');
    const inv = await claimable(email);
    const unverified = await createUserWithToken({ label: 'lnk003', email, isVerified: false });
    const res = await claim(unverified.token, { token: inv.token });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');

    await expect(candidateIdentityLinkService.claimByInvitationToken(unverified.user._id.toString(), inv.token)).rejects.toMatchObject({
      statusCode: 409,
      code: 'CANDIDATE_LINK_REFUSED',
    });
    await User.updateOne({ _id: unverified.user._id }, { $set: { isVerified: true, emailVerifiedAt: new Date(), isActive: false } });
    await expect(candidateIdentityLinkService.claimByInvitationToken(unverified.user._id.toString(), inv.token)).rejects.toMatchObject({ statusCode: 409 });
    await User.updateOne({ _id: unverified.user._id }, { $set: { isActive: true, isDeleted: true } });
    await expect(candidateIdentityLinkService.claimByInvitationToken(unverified.user._id.toString(), inv.token)).rejects.toMatchObject({ statusCode: 409 });
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
  });

  it('[TC-QA6B-LNK-004] expired (active or accepted past expiry), revoked, malformed and unknown tokens are all the same generic refusal', async () => {
    const cases: Array<[string, Parameters<typeof claimable>[1]]> = [
      ['expired-active', { expiresAt: new Date(Date.now() - 1000) }],
      ['expired-accepted', { expiresAt: new Date(Date.now() - 1000), status: EmployerInterviewInvitationStatus.ACCEPTED }],
      ['revoked', { status: EmployerInterviewInvitationStatus.REVOKED }],
    ];
    for (const [label, opts] of cases) {
      const email = testEmail(`lnk004-${label}`);
      // eslint-disable-next-line no-await-in-loop
      const inv = await claimable(email, opts);
      // eslint-disable-next-line no-await-in-loop
      const user = await verifiedUser(`lnk004-${label}`, new Date(Date.now() - 2 * HOUR), email);
      // eslint-disable-next-line no-await-in-loop
      expectGenericRefusal(await claim(user.token, { token: inv.token }));
      // eslint-disable-next-line no-await-in-loop
      expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
    }
    const user = await verifiedUser('lnk004-x', new Date());
    expectGenericRefusal(await claim(user.token, { token: 'short' }));
    expectGenericRefusal(await claim(user.token, { token: crypto.randomBytes(32).toString('base64url') }));
    expect((await claim(user.token, {})).status).toBe(400);
  });

  it('[TC-QA6B-LNK-005] a record already linked to another account is refused with the same generic answer, revealing nothing about that account, and the link is unchanged', async () => {
    const email = testEmail('lnk005');
    const inv = await claimable(email);
    const holder = await createUser({ label: 'lnk005-holder', name: 'QA Secret Holder' });
    await EmployerCandidate.updateOne({ _id: inv.candidateId }, { $set: { linkedUserId: holder._id, linkedAt: new Date(), linkMethod: 'backfill' } });

    const claimant = await verifiedUser('lnk005', new Date(Date.now() - HOUR), email);
    const res = await claim(claimant.token, { token: inv.token });
    expectGenericRefusal(res);
    expect(JSON.stringify(res.body)).not.toContain(String(holder._id));
    expect(JSON.stringify(res.body)).not.toContain('QA Secret Holder');
    expect(JSON.stringify(res.body)).not.toContain(holder.email);
    expect(String((await linkOf(inv.candidateId))!.linkedUserId)).toBe(String(holder._id));
    // Rule: a record linked to someone else is never shown, even though the email matches and it was sent after verification.
    expect((await dashboard(claimant.token)).body.data.dashboards).toEqual([]);
  });

  it('[TC-QA6B-LNK-006] concurrent claims: of two different accounts racing the atomic write exactly one wins; the same account claiming twice at once gets one link and one audit event', async () => {
    const email = testEmail('lnk006');
    const inv = await claimable(email);
    const a = await createUser({ label: 'lnk006-a' });
    const b = await createUser({ label: 'lnk006-b' });
    const outcomes = await Promise.all(
      [a, b].map((u) =>
        candidateIdentityLinkService.linkCandidate({
          candidateId: new Types.ObjectId(inv.candidateId),
          organizationId: new Types.ObjectId(inv.organizationId),
          userId: u._id as Types.ObjectId,
          method: 'invitation_token',
        })
      )
    );
    expect(outcomes.filter((o) => o === 'linked')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'refused')).toHaveLength(1);
    const winner = outcomes[0] === 'linked' ? a : b;
    expect(String((await linkOf(inv.candidateId))!.linkedUserId)).toBe(String(winner._id));

    const email2 = testEmail('lnk006-same');
    const inv2 = await claimable(email2);
    const same = await verifiedUser('lnk006-same', new Date(Date.now() - HOUR), email2);
    const results = await Promise.all([claim(same.token, { token: inv2.token }), claim(same.token, { token: inv2.token })]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.map((r) => r.body.data.alreadyLinked).sort()).toEqual([false, true]);
    expect(await events(same.user._id, 'candidate_record_linked')).toHaveLength(1);
  });

  it('[TC-QA6B-LNK-007] one person holds at most one record per organization (partial unique index): a second record in the same organization is refused generically', async () => {
    const email = testEmail('lnk007');
    const inv = await claimable(email);
    const user = await verifiedUser('lnk007', new Date(Date.now() - HOUR), email);
    // Another record in the same organization already linked to this user (e.g. under the user's previous address).
    const other = await EmployerCandidate.findById(inv.candidateId).lean();
    await EmployerCandidate.create({
      organizationId: other!.organizationId,
      firstName: 'Old',
      lastName: 'Address',
      email: testEmail('lnk007-old'),
      createdByMembershipId: other!.createdByMembershipId,
      linkedUserId: user.user._id,
      linkedAt: new Date(),
      linkMethod: 'invitation_token',
    });
    expectGenericRefusal(await claim(user.token, { token: inv.token }));
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
  });
});

describe('QA-BL-046/047 portal rule', () => {
  it('[TC-QA6B-LNK-010] recycled address: a new holder who verifies after the first invitation was sent sees none of the previous holder\'s records', async () => {
    const email = testEmail('lnk010');
    const inv = await claimable(email, { orgName: 'QA Previous Holder Employer', sentAt: new Date(Date.now() - 24 * HOUR) });
    const newHolder = await verifiedUser('lnk010', new Date(), email);
    const res = await dashboard(newHolder.token);
    expect(res.status).toBe(200);
    expect(res.body.data.dashboards).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain('QA Previous Holder Employer');
    expect((await api().get('/api/v1/candidate-portal/assessments').set(authHeader(newHolder.token))).body.data.assessments).toEqual([]);
    expect((await api().get(`/api/v1/candidate-portal/assessments/${inv.invitationId}`).set(authHeader(newHolder.token))).status).toBe(404);
  });

  it('[TC-QA6B-LNK-011] register-then-invite: a record whose first invitation follows the user\'s verification is visible without a claim', async () => {
    const email = testEmail('lnk011');
    const user = await verifiedUser('lnk011', new Date(Date.now() - HOUR), email);
    const inv = await claimable(email, { orgName: 'QA Later Employer' });
    expect(orgNames(await dashboard(user.token))).toEqual(['QA Later Employer']);
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
    // A record with no invitation counts from its own creation time.
    const { organization, ownerMember } = await createOrganization({ name: 'QA Record Only Employer' });
    await EmployerCandidate.create({ organizationId: organization._id, firstName: 'Q', lastName: 'C', email, createdByMembershipId: ownerMember._id });
    expect(orgNames(await dashboard(user.token))).toEqual(['QA Later Employer', 'QA Record Only Employer']);
  });

  it('[TC-QA6B-LNK-012] a linked user who changes their email keeps their linked records and loses the unlinked email matches of the old address', async () => {
    const email = testEmail('lnk012');
    const linkedInv = await claimable(email, { orgName: 'QA Linked Employer', sentAt: new Date(Date.now() - 2 * HOUR) });
    const user = await verifiedUser('lnk012', new Date(Date.now() - HOUR), email);
    expect((await claim(user.token, { token: linkedInv.token })).status).toBe(200);
    await claimable(email, { orgName: 'QA Unlinked Employer' });
    expect(orgNames(await dashboard(user.token))).toEqual(['QA Linked Employer', 'QA Unlinked Employer']);

    const newEmail = testEmail('lnk012-new');
    expect((await api().put('/api/v1/auth/profile').set(authHeader(user.token)).send({ email: newEmail })).status).toBe(200);
    const code = extractCode(mail.latestTo(newEmail));
    expect((await api().post('/api/v1/auth/verify-email-code').set(authHeader(user.token)).send({ code })).status).toBe(200);
    expect(orgNames(await dashboard(user.token))).toEqual(['QA Linked Employer']);
  });

  it('[TC-QA6B-LNK-013] another tenant\'s records and non-ACTIVE records never appear, linked or not', async () => {
    const email = testEmail('lnk013');
    const user = await verifiedUser('lnk013', new Date(Date.now() - HOUR), email);
    const mine = await claimable(email, { orgName: 'QA Mine Employer' });
    expect((await claim(user.token, { token: mine.token })).status).toBe(200);
    const inactive = await claimable(email, { orgName: 'QA Inactive Employer' });
    expect((await claim(user.token, { token: inactive.token })).status).toBe(200);
    await EmployerCandidate.updateOne({ _id: inactive.candidateId }, { $set: { status: EmployerCandidateStatus.INACTIVE } });
    await claimable(testEmail('lnk013-stranger'), { orgName: 'QA Stranger Employer' });

    const res = await dashboard(user.token);
    expect(orgNames(res)).toEqual(['QA Mine Employer']);
    expect(JSON.stringify(res.body)).not.toMatch(/QA Inactive Employer|QA Stranger Employer/);
    expect((await api().get(`/api/v1/candidate-portal/assessments/${inactive.invitationId}`).set(authHeader(user.token))).status).toBe(404);
  });
});

describe('QA-BL-046/047 unlink', () => {
  async function linked(label: string) {
    const email = testEmail(label);
    const inv = await claimable(email, { orgName: `QA ${label} Employer`, sentAt: new Date(Date.now() - 2 * HOUR) });
    const user = await verifiedUser(label, new Date(Date.now() - HOUR), email);
    expect((await claim(user.token, { token: inv.token })).status).toBe(200);
    expect((await dashboard(user.token)).body.data.dashboards).toHaveLength(1);
    return { inv, user };
  }

  it('[TC-QA6B-LNK-020] candidate anonymization removes the link in the same write, records one unlink event and the record leaves the portal', async () => {
    const { inv, user } = await linked('lnk020');
    const res = await api().delete(`/api/v1/organizations/${inv.organizationId}/candidates/${inv.candidateId}/privacy`).set(authHeader(inv.ownerToken));
    expect(res.status).toBe(200);
    const after = await EmployerCandidate.findById(inv.candidateId).lean();
    expect(after!.anonymizedAt).toBeInstanceOf(Date);
    expect(after!.linkedUserId).toBeUndefined();
    expect(after!.linkMethod).toBeUndefined();
    const unlinked = await events(user.user._id, 'candidate_record_unlinked');
    expect(unlinked).toHaveLength(1);
    expect(unlinked[0].metadata).toMatchObject({ candidateId: inv.candidateId, organizationId: inv.organizationId, reason: 'candidate_anonymized' });
    expect((await dashboard(user.token)).body.data.dashboards).toEqual([]);
    // An anonymized record can never be claimed again.
    await expect(
      candidateIdentityLinkService.linkCandidate({
        candidateId: new Types.ObjectId(inv.candidateId),
        organizationId: new Types.ObjectId(inv.organizationId),
        userId: user.user._id as Types.ObjectId,
        method: 'backfill',
      })
    ).resolves.toBe('refused');
  });

  it('[TC-QA6B-LNK-021] self-service account deletion removes every link the user holds, one unlink event per record', async () => {
    const { inv, user } = await linked('lnk021');
    const res = await api().post('/api/v1/privacy/delete-account').set(authHeader(user.token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD });
    expect(res.status).toBeLessThan(300);
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
    const unlinked = await events(user.user._id, 'candidate_record_unlinked');
    expect(unlinked).toHaveLength(1);
    expect(unlinked[0].metadata).toMatchObject({ candidateId: inv.candidateId, reason: 'account_deleted' });
  });

  it('[TC-QA6B-LNK-022] Super Admin account deletion removes the links too, recording the acting admin', async () => {
    const { inv, user } = await linked('lnk022');
    const admin = await createUserWithToken({ label: 'lnk022-admin', role: 'admin' });
    const res = await api().delete(`/api/v1/admin/users/${user.user._id}`).set(authHeader(admin.token));
    expect(res.status).toBeLessThan(300);
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
    const unlinked = await events(user.user._id, 'candidate_record_unlinked');
    expect(unlinked).toHaveLength(1);
    expect(unlinked[0].metadata).toMatchObject({ reason: 'account_deleted', actorUserId: String(admin.user._id) });
  });

  it('[TC-QA6B-LNK-023] an employer email edit removes the link in the same save; the old token can no longer claim the record; an unchanged email keeps it', async () => {
    const { inv, user } = await linked('lnk023');
    const base = `/api/v1/organizations/${inv.organizationId}/candidates/${inv.candidateId}`;
    expect((await api().put(base).set(authHeader(inv.ownerToken)).send({ firstName: 'Renamed' })).status).toBe(200);
    expect(String((await linkOf(inv.candidateId))!.linkedUserId)).toBe(String(user.user._id));

    const edit = await api().put(base).set(authHeader(inv.ownerToken)).send({ email: testEmail('lnk023-corrected') });
    expect(edit.status).toBe(200);
    expect(JSON.stringify(edit.body)).not.toContain('linkedUserId');
    expect((await linkOf(inv.candidateId))!.linkedUserId).toBeUndefined();
    const unlinked = await events(user.user._id, 'candidate_record_unlinked');
    expect(unlinked).toHaveLength(1);
    expect(unlinked[0].metadata).toMatchObject({ candidateId: inv.candidateId, reason: 'candidate_email_changed' });
    expect((await dashboard(user.token)).body.data.dashboards).toEqual([]);
    expectGenericRefusal(await claim(user.token, { token: inv.token }));
  });
});
