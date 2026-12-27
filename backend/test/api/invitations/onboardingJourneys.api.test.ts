/**
 * Invitation onboarding journeys end to end (QA Phase 1B).
 *
 * Phase 1A made accepting an invitation require a verified email (QA-BL-042). These journeys prove every kind of
 * invitee can still get in — new users through activation (the emailed token proves the address), existing verified
 * users directly, existing unverified users after verifying — and that no path dead-ends. Every token is taken from
 * the captured email, exactly as the invitee would receive it; the API never returns one.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createUser, createUserWithToken, createOrganization, tokenFor, authHeader, testEmail } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { OrganizationType } from '../../../src/constants/organization';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import { User } from '../../../src/models/user.model';
import { OrganizationMemberStatus } from '../../../src/constants/organizationMember';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const NEW_PASSWORD = 'Qa-Onboard-Passw0rd-7';

async function inviteVia(path: string, email: string, type = OrganizationType.COMPANY, body: Record<string, unknown> = {}) {
  const { organization, owner } = await createOrganization({ type });
  const res = await api().post(`/api/v1/organizations/${organization._id}/${path}`).set(authHeader(await tokenFor(owner))).send({ email, ...body });
  expect(res.status).toBe(201);
  expect(JSON.stringify(res.body)).not.toMatch(/"token"/);
  return { organization, token: extractLinkToken(mail.latestTo(email), 'accept-invite') };
}

const activeMembership = (organizationId: unknown, email: string) =>
  User.findOne({ email }).then((u) => OrganizationMember.findOne({ organizationId: organizationId as Types.ObjectId, userId: u!._id, status: OrganizationMemberStatus.ACTIVE }));

describe('Invitation onboarding journeys', () => {
  it.each([
    ['TC-ONB-001', 'member', 'invitations', OrganizationType.COMPANY, { role: 'member' }],
    ['TC-ONB-002', 'trainer', 'trainers/invite', OrganizationType.INSTITUTE, {}],
    ['TC-ONB-003', 'recruiter', 'recruiters/invite', OrganizationType.COMPANY, {}],
  ])('[%s] a NEW person invited as %s activates from the emailed link, is verified by it, and is a working member', async (_id, role, path, type, body) => {
    const email = testEmail(`onb-new-${role}`);
    const { organization, token } = await inviteVia(path as string, email, type as OrganizationType, body as Record<string, unknown>);

    const preview = await api().get(`/api/v1/organization-invitations/${token}`);
    expect(preview.status).toBe(200);
    const activated = await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: NEW_PASSWORD });
    expect(activated.status).toBe(200);
    expect(activated.body.data.user.isVerified).toBe(true); // possession of the emailed token proves the address
    expect((await activeMembership(organization._id, email))?.role).toBe(role);

    const me = await api().get('/api/v1/auth/me').set(authHeader(activated.body.data.token));
    expect(me.status).toBe(200);
    expect((await api().post('/api/v1/auth/login').send({ email, password: NEW_PASSWORD })).status).toBe(200);
    // Verified, so verified-only areas (e.g. the candidate portal) are open, not dead-ended.
    expect((await api().get('/api/v1/candidate-portal/dashboard').set(authHeader(activated.body.data.token))).status).toBe(200);
  });

  it('[TC-ONB-004] an EXISTING verified user accepts directly while signed in', async () => {
    const existing = await createUserWithToken({ label: 'onb-verified' });
    const { organization, token } = await inviteVia('invitations', existing.user.email, OrganizationType.COMPANY, { role: 'member' });
    const res = await api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(existing.token));
    expect(res.status).toBe(200);
    expect(await activeMembership(organization._id, existing.user.email)).not.toBeNull();
  });

  it('[TC-ONB-005] an EXISTING unverified user is asked to verify, can always get a fresh verification email, verifies by link, then accepts (no deadlock)', async () => {
    const existing = await createUserWithToken({ label: 'onb-unverified', isVerified: false });
    const { organization, token } = await inviteVia('invitations', existing.user.email, OrganizationType.COMPANY, { role: 'member' });

    const refused = await api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(existing.token));
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('EMAIL_NOT_VERIFIED');

    const resend = await api().post('/api/v1/auth/resend-verification').set(authHeader(existing.token));
    expect(resend.status).toBe(200);
    const link = extractLinkToken(mail.latestTo(existing.user.email), 'verify-email');
    expect((await api().get(`/api/v1/auth/verify-email/${link}`)).status).toBe(200);

    const accepted = await api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(existing.token));
    expect(accepted.status).toBe(200);
    expect(await activeMembership(organization._id, existing.user.email)).not.toBeNull();
  });

  it('[TC-ONB-006] a new invitee who sets a password through "forgot password" instead of the invitation link is not stuck: the emailed link verifies the address, then accept', async () => {
    const email = testEmail('onb-forgot');
    const { organization, token } = await inviteVia('invitations', email, OrganizationType.COMPANY, { role: 'member' });

    await api().post('/api/v1/auth/forgot-password').send({ email });
    const reset = extractLinkToken(mail.latestTo(email), 'reset-password');
    expect((await api().put(`/api/v1/auth/reset-password/${reset}`).send({ password: NEW_PASSWORD })).status).toBe(200);
    const login = await api().post('/api/v1/auth/login').send({ email, password: NEW_PASSWORD });
    expect(login.status).toBe(200);
    const session = login.body.data.token;

    // The invitation link's activate path is closed now (the account has a password); accept needs verification.
    expect((await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: 'Qa-Other-Passw0rd-8' })).status).toBe(400);
    const accept = () => api().post(`/api/v1/organization-invitations/${token}/accept`).set(authHeader(session));
    // QA-5B (QA-BL-351, approved): this was the account's FIRST activation, completed with a link emailed to its
    // current address, which proves ownership of the address — so it is verified and the invitation is accepted at
    // once (previously the first accept was refused 403 EMAIL_NOT_VERIFIED and a separate verification was needed).
    expect((await api().get('/api/v1/auth/me').set(authHeader(session))).body.data.isVerified).toBe(true);
    expect((await accept()).status).toBe(200);
    expect(await activeMembership(organization._id, email)).not.toBeNull();
  });

  it('[TC-ONB-007] a person invited by two organizations before activating: activating one invitation verifies them, and the other can then be accepted', async () => {
    const email = testEmail('onb-two-orgs');
    const a = await inviteVia('invitations', email, OrganizationType.COMPANY, { role: 'member' });
    const b = await inviteVia('invitations', email, OrganizationType.COMPANY, { role: 'admin' });

    const activated = await api().post(`/api/v1/organization-invitations/${b.token}/activate`).send({ password: NEW_PASSWORD });
    expect(activated.status).toBe(200);
    const accepted = await api().post(`/api/v1/organization-invitations/${a.token}/accept`).set(authHeader(activated.body.data.token));
    expect(accepted.status).toBe(200);
    expect((await activeMembership(a.organization._id, email))?.role).toBe('member');
    expect((await activeMembership(b.organization._id, email))?.role).toBe('admin');
  });

  it('[TC-ONB-008] S1 stays closed during onboarding: an account awaiting activation cannot sign in or reach candidate data, and activation never re-verifies an existing account', async () => {
    const email = testEmail('onb-s1');
    await inviteVia('invitations', email, OrganizationType.COMPANY, { role: 'member' });
    const pending = await User.findOne({ email });
    expect(pending!.isVerified).toBe(false);
    expect(pending!.pendingPasswordActivation).toBe(true);
    // Nobody knows the random password set at invite time.
    expect((await api().post('/api/v1/auth/login').send({ email, password: NEW_PASSWORD })).status).toBe(401);

    const existingUnverified = await createUser({ label: 'onb-s1-existing', isVerified: false });
    const { token } = await inviteVia('invitations', existingUnverified.email, OrganizationType.COMPANY, { role: 'member' });
    expect((await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: NEW_PASSWORD })).status).toBe(400);
    expect((await User.findById(existingUnverified._id))!.isVerified).toBe(false);
  });
});
