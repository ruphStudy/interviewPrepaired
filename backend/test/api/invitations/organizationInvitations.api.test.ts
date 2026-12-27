/**
 * Organization invitations over real HTTP (QA Phase 1): token validity, expiry,
 * replay, revocation, email binding and role limits. The raw token is taken
 * from the captured invitation email, exactly as the invitee would get it.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUser, createUserWithToken, createOrganization, tokenFor, authHeader, testEmail } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { env, getProductionConfigProblems } from '../../../src/config/environment';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import Organization from '../../../src/models/Organization.model';
import { User } from '../../../src/models/user.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationMemberStatus } from '../../../src/constants/organizationMember';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

/** Owner of a fresh company invites `email` as `role`; returns the raw token from the email. */
async function invite(email: string, role = 'member') {
  const { organization, owner } = await createOrganization();
  const ownerToken = await tokenFor(owner);
  const res = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(ownerToken)).send({ email, role });
  expect(res.status).toBe(201);
  const token = extractLinkToken(mail.latestTo(email), 'accept-invite');
  return { organization, owner, ownerToken, token, invitationId: res.body.data.invitation.id ?? res.body.data.invitation._id };
}

const preview = (token: string) => api().get(`/api/v1/organization-invitations/${token}`);
const accept = (token: string, bearer: string) => api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(bearer));

describe('Organization invitations', () => {
  it('[TC-INV-001] a valid invitation can be previewed publicly without exposing the token or other members', async () => {
    const invitee = testEmail('inv-preview');
    const { token } = await invite(invitee);
    const res = await preview(token);
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(token);
    expect(text).not.toContain('tokenHash');
  });

  it('[TC-INV-002] the invited user (same email) accepts once and becomes an active member with the invited role', async () => {
    const user = await createUserWithToken({ label: 'inv-accept' });
    const { organization, token } = await invite(user.user.email, 'recruiter');
    const res = await accept(token, user.token);
    expect(res.status).toBe(200);
    const member = await OrganizationMember.findOne({ organizationId: organization._id, userId: user.user._id });
    expect(member).toMatchObject({ role: 'recruiter', status: 'active' });
  });

  it('[TC-INV-003] replaying an accepted invitation is refused with 409 and creates nothing new', async () => {
    const user = await createUserWithToken({ label: 'inv-replay' });
    const { organization, token } = await invite(user.user.email);
    expect((await accept(token, user.token)).status).toBe(200);
    const replay = await accept(token, user.token);
    expect(replay.status).toBe(409);
    expect(replay.body.message).toBe('Invitation has already been accepted');
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, userId: user.user._id })).toBe(1);
    expect((await preview(token)).status).toBe(409);
  });

  it('[TC-INV-004] a signed-in user with a different email cannot accept someone else\'s invitation', async () => {
    const intended = testEmail('inv-intended');
    const { organization, token } = await invite(intended);
    const other = await createUserWithToken({ label: 'inv-other' });
    const res = await accept(token, other.token);
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('This invitation was sent to a different email address');
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, userId: other.user._id })).toBe(0);
  });

  it('[TC-INV-005] an expired invitation answers 410 for preview, accept and activate', async () => {
    const user = await createUserWithToken({ label: 'inv-expired' });
    const { token, organization } = await invite(user.user.email);
    await OrganizationInvitation.updateMany({ organizationId: organization._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await preview(token)).status).toBe(410);
    expect((await accept(token, user.token)).status).toBe(410);
    expect((await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-New-Passw0rd-2' })).status).toBe(410);
  });

  it('[TC-INV-006] a revoked invitation cannot be accepted', async () => {
    const user = await createUserWithToken({ label: 'inv-revoked' });
    const { organization, ownerToken, token } = await invite(user.user.email);
    const inv = await OrganizationInvitation.findOne({ organizationId: organization._id });
    expect((await api().delete(`/api/v1/organizations/${organization._id}/invitations/${inv!._id}`).set(authHeader(ownerToken))).status).toBe(200);
    const res = await accept(token, user.token);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Invitation has been revoked');
  });

  it('[TC-INV-007] re-sending an invitation rotates the token: the old link stops working', async () => {
    const email = testEmail('inv-rotate');
    const { organization, ownerToken, token: first } = await invite(email);
    const again = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(ownerToken)).send({ email, role: 'member' });
    expect(again.status).toBe(201);
    const second = extractLinkToken(mail.latestTo(email), 'accept-invite');
    expect(second).not.toBe(first);
    expect((await preview(first)).status).toBe(404);
    expect((await preview(second)).status).toBe(200);
  });

  it('[TC-INV-008] malformed tokens are rejected with 400 and unknown well-formed tokens with 404', async () => {
    const user = await createUserWithToken({ label: 'inv-bad' });
    for (const bad of ['short', 'zz'.repeat(32), `${'a'.repeat(64)}'$ne`]) {
      expect((await preview(encodeURIComponent(bad))).status).toBe(400);
    }
    expect((await preview('ab'.repeat(32))).status).toBe(404);
    expect((await accept('ab'.repeat(32), user.token)).status).toBe(404);
    expect((await accept('ab'.repeat(32), '')).status).toBe(401);
  });

  it('[TC-INV-009] nobody can be invited as owner, and a member cannot invite anyone', async () => {
    const { organization, ownerToken } = await invite(testEmail('inv-seed'));
    const asOwner = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(ownerToken)).send({ email: testEmail('wannabe-owner'), role: 'owner' });
    expect(asOwner.status).toBe(400);

    const member = await createUserWithToken({ label: 'inv-member' });
    await OrganizationMember.create({ organizationId: organization._id, userId: member.user._id, role: OrganizationMemberRole.MEMBER, status: OrganizationMemberStatus.ACTIVE });
    const byMember = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(member.token)).send({ email: testEmail('x'), role: 'admin' });
    expect(byMember.status).toBe(403);
  });

  it('[TC-INV-010] in production mode the raw invitation token is never returned by the API (email only)', async () => {
    const { organization, owner } = await createOrganization();
    const ownerToken = await tokenFor(owner);
    const original = env.nodeEnv;
    (env as { nodeEnv: string }).nodeEnv = 'production';
    try {
      const res = await api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(ownerToken)).send({ email: testEmail('prod-inv'), role: 'member' });
      expect(res.status).toBe(201);
      expect(res.body.data.token).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toMatch(/"token"/);
    } finally {
      (env as { nodeEnv: string }).nodeEnv = original;
    }
  });

  it('[TC-INV-011] activate never overwrites the password of an account that already has one', async () => {
    const existing = await createUser({ label: 'inv-has-password' });
    const { token } = await invite(existing.email);
    const res = await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-Takeover-Passw0rd-9' });
    expect(res.status).toBe(400);
    const login = await api().post('/api/v1/auth/login').send({ email: existing.email, password: 'Qa-Takeover-Passw0rd-9' });
    expect(login.status).toBe(401);
  });

  it('[TC-INV-012] a new invitee activates with the emailed token, gets a working session, and the token cannot be reused', async () => {
    const email = testEmail('inv-new');
    const { token, organization } = await invite(email, 'recruiter');
    expect((await User.findOne({ email }))!.pendingPasswordActivation).toBe(true);

    const res = await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-Activated-Passw0rd-3' });
    expect(res.status).toBe(200);
    const me = await api().get('/api/v1/auth/me').set(authHeader(res.body.data.token));
    expect(me.status).toBe(200);
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, role: OrganizationMemberRole.RECRUITER })).toBe(1);

    const replay = await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-Second-Passw0rd-4' });
    expect(replay.status).toBe(409);
  });

  it('[TC-INV-013] an invitation to a suspended organization cannot be accepted', async () => {
    const user = await createUserWithToken({ label: 'inv-susp' });
    const { organization, token } = await invite(user.user.email);
    await Organization.updateOne({ _id: organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
    const res = await accept(token, user.token);
    expect(res.status).toBe(409);
  });

  /** Runs `fn` with the token-exposure settings overridden, always restoring them. */
  async function withExposure<T>(settings: { flag: boolean; nodeEnv: string; frontendUrl: string }, fn: () => Promise<T>): Promise<T> {
    const e = env as { devExposeInvitationTokens: boolean; nodeEnv: string; frontendUrl: string };
    const saved = { flag: e.devExposeInvitationTokens, nodeEnv: e.nodeEnv, frontendUrl: e.frontendUrl };
    e.devExposeInvitationTokens = settings.flag;
    e.nodeEnv = settings.nodeEnv;
    e.frontendUrl = settings.frontendUrl;
    try {
      return await fn();
    } finally {
      e.devExposeInvitationTokens = saved.flag;
      e.nodeEnv = saved.nodeEnv;
      e.frontendUrl = saved.frontendUrl;
    }
  }

  it('[TC-INV-014] by default (no opt-in) the token is never returned — not in test, development, staging or any non-production mode (QA-BL-042)', async () => {
    const { organization, owner } = await createOrganization();
    const ownerToken = await tokenFor(owner);
    for (const nodeEnv of ['test', 'development', 'staging', '']) {
      const email = testEmail(`no-optin-${nodeEnv || 'unset'}`);
      const res = await withExposure({ flag: false, nodeEnv, frontendUrl: 'http://localhost:3000' }, () =>
        api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(ownerToken)).send({ email, role: 'member' })
      );
      expect(res.status).toBe(201);
      expect(JSON.stringify(res.body)).not.toMatch(/"token"/);
      expect(extractLinkToken(mail.latestTo(email), 'accept-invite')).toMatch(/^[a-f0-9]{32,}$/); // the invitee still gets it by email
    }
  });

  it('[TC-INV-015] the local-development opt-in returns the token only with the flag, a development/test NODE_ENV and a loopback FRONTEND_URL together', async () => {
    const { organization, owner } = await createOrganization();
    const ownerToken = await tokenFor(owner);
    const cases: Array<[string, { flag: boolean; nodeEnv: string; frontendUrl: string }, boolean]> = [
      ['opt-in, development, localhost', { flag: true, nodeEnv: 'development', frontendUrl: 'http://localhost:3000' }, true],
      ['opt-in, test, 127.0.0.1', { flag: true, nodeEnv: 'test', frontendUrl: 'http://127.0.0.1:5173' }, true],
      ['opt-in, staging', { flag: true, nodeEnv: 'staging', frontendUrl: 'http://localhost:3000' }, false],
      ['opt-in, production', { flag: true, nodeEnv: 'production', frontendUrl: 'http://localhost:3000' }, false],
      ['opt-in, shared host', { flag: true, nodeEnv: 'development', frontendUrl: 'https://staging.example.com' }, false],
      ['opt-in, look-alike host', { flag: true, nodeEnv: 'development', frontendUrl: 'http://localhost.example.com' }, false],
      ['opt-in, unparsable url', { flag: true, nodeEnv: 'development', frontendUrl: 'not a url' }, false],
    ];
    for (const [label, settings, exposed] of cases) {
      const email = testEmail('optin');
      const res = await withExposure(settings, () =>
        api().post(`/api/v1/organizations/${organization._id}/invitations`).set(authHeader(ownerToken)).send({ email, role: 'member' })
      );
      expect({ label, status: res.status }).toEqual({ label, status: 201 });
      if (exposed) {
        expect({ label, token: res.body.data.token }).toEqual({ label, token: extractLinkToken(mail.latestTo(email), 'accept-invite') });
      } else {
        expect({ label, token: res.body.data.token }).toEqual({ label, token: undefined });
      }
    }
  });

  it('[TC-INV-016] production refuses to start with DEV_EXPOSE_INVITATION_TOKENS=true', () => {
    const base = { nodeEnv: 'production', jwtSecret: 'x'.repeat(48), storageProvider: 's3', emailDevMode: false, corsOrigin: 'https://app.example.com' };
    expect(getProductionConfigProblems(base)).toEqual([]);
    expect(getProductionConfigProblems({ ...base, devExposeInvitationTokens: true }).join(' ')).toMatch(/DEV_EXPOSE_INVITATION_TOKENS/);
  });

  it('[TC-INV-017] accepting requires a verified email: an unverified matching account is refused (403 EMAIL_NOT_VERIFIED) and can accept once it verifies', async () => {
    const email = testEmail('inv-unverified');
    const invitee = await createUserWithToken({ label: 'unused', email, isVerified: false });
    const { organization, token } = await invite(email);

    const refused = await accept(token, invitee.token);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, userId: invitee.user._id })).toBe(0);
    expect((await OrganizationInvitation.findOne({ email }))!.status).toBe('pending');

    await api().post('/api/v1/auth/resend-verification').set(authHeader(invitee.token));
    const code = /\b(\d{6})\b/.exec(mail.latestTo(email).text)![1];
    expect((await api().post('/api/v1/auth/verify-email-code').set(authHeader(invitee.token)).send({ code })).status).toBe(200);

    const ok = await accept(token, invitee.token);
    expect(ok.status).toBe(200);
    expect(await OrganizationMember.countDocuments({ organizationId: organization._id, userId: invitee.user._id, status: OrganizationMemberStatus.ACTIVE })).toBe(1);
  });
});
