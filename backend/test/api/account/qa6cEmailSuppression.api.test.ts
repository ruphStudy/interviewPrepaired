/**
 * QA-6C — QA-BL-431 (approved policy): a deletion-related email suppression is lifted only after FRESH account
 * verification — a live, owner-activated account for the address whose email was verified after the suppression was
 * created. Before that only the verification email itself is sent (it is the means of verifying). Bounce/complaint
 * (provider-level) suppressions and non-essential templates are never lifted. No unsubscribe/marketing preference
 * mechanism exists in the codebase today, so none is affected.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, testEmail, tokenFor, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink, extractCode, extractLinkToken } from '../helpers/emailSink';
import { createInstituteWorld, InstituteWorld, as } from '../institute/fixtures';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { OrganizationType } from '../../../src/constants/organization';
import { User } from '../../../src/models/user.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { EmailSuppressionReason, EmailTemplateCode } from '../../../src/constants/email';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { transactionalEmailService } from '../../../src/services/TransactionalEmailService';
import { emailWebhookService } from '../../../src/services/EmailWebhookService';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const registerBody = (email: string) => ({ name: 'QA Six C', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });

async function registerAndDelete(email: string): Promise<void> {
  const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
  expect(reg.status).toBe(201);
  const del = await api().post('/api/v1/privacy/delete-account').set(authHeader(reg.body.data.token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD });
  expect(del.status).toBe(202);
  await operationalJobService.runOnce();
}

const sendTo = (to: string, templateCode: EmailTemplateCode) =>
  transactionalEmailService.sendTransactionalEmail({
    to,
    templateCode,
    subject: 'QA 6C suppression',
    html: '<p>s</p>',
    text: 's',
    idempotencyKey: `qa-6c-supp-${new Types.ObjectId()}`,
  });

const ESSENTIAL_NON_VERIFICATION = [EmailTemplateCode.PASSWORD_RESET, EmailTemplateCode.ACCOUNT_SETUP];
const SERVICE_TEMPLATES = [EmailTemplateCode.ORGANIZATION_INVITATION, EmailTemplateCode.EMPLOYER_INTERVIEW_INVITATION, EmailTemplateCode.STUDENT_LINK_INVITATION];

describe('QA-BL-431 (QA-6C approved policy) — deletion suppression is lifted only after fresh verification', () => {
  it('[TC-QA6C-POL-007] QA-BL-431: a re-registered, not yet verified account gets only the verification email; after it verifies, essential account mail is delivered; service mail stays suppressed', async () => {
    const email = testEmail('q6c-fresh');
    await registerAndDelete(email);
    mail.clear();
    const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(reg.status).toBe(201);
    expect(mail.to(email)).toHaveLength(1); // the verification email is the one permitted message
    const code = extractCode(mail.latestTo(email));
    mail.clear();

    expect((await sendTo(email, EmailTemplateCode.EMAIL_VERIFICATION)).status).toBe('sent');
    for (const t of ESSENTIAL_NON_VERIFICATION) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);
    expect((await api().post('/api/v1/auth/forgot-password').send({ email })).status).toBe(200);
    expect(mail.to(email)).toHaveLength(1); // only the explicit verification send above

    expect((await api().post('/api/v1/auth/verify-email-code').set(authHeader(reg.body.data.token)).send({ code })).status).toBe(200);
    mail.clear();
    for (const t of [EmailTemplateCode.EMAIL_VERIFICATION, ...ESSENTIAL_NON_VERIFICATION]) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'sent']);
    for (const t of SERVICE_TEMPLATES) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);
    expect(mail.to(email)).toHaveLength(3);
  });

  it('[TC-QA6C-POL-008] QA-BL-431: a verification older than the deletion suppression is not fresh — essential mail other than verification stays suppressed', async () => {
    const email = testEmail('q6c-stale');
    await registerAndDelete(email);
    const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(reg.status).toBe(201);
    const suppression = (await EmailSuppression.findOne({ normalizedEmail: email }).lean())!;
    expect(suppression.source).toBe('account_deletion');
    await User.updateOne({ email }, { $set: { isVerified: true, emailVerifiedAt: new Date(new Date(suppression.createdAt).getTime() - 60_000) } });
    mail.clear();
    for (const t of ESSENTIAL_NON_VERIFICATION) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);
    expect((await sendTo(email, EmailTemplateCode.EMAIL_VERIFICATION)).status).toBe('sent');

    // A verified flag without a timestamp is not fresh verification either.
    await User.updateOne({ email }, { $set: { isVerified: true }, $unset: { emailVerifiedAt: 1 } });
    expect((await sendTo(email, EmailTemplateCode.PASSWORD_RESET)).status).toBe('suppressed');
  });

  it('[TC-QA6C-POL-009] QA-BL-431: provider-level bounce/complaint suppressions are never lifted, even for a freshly verified account', async () => {
    for (const reason of [EmailSuppressionReason.HARD_BOUNCE, EmailSuppressionReason.COMPLAINT]) {
      const email = testEmail(`q6c-${reason}`);
      await registerAndDelete(email);
      const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
      const code = extractCode(mail.latestTo(email));
      expect((await api().post('/api/v1/auth/verify-email-code').set(authHeader(reg.body.data.token)).send({ code })).status).toBe(200);
      await (emailWebhookService as any).suppress(email, reason, 'resend');
      expect(await EmailSuppression.findOne({ normalizedEmail: email }).lean()).toMatchObject({ reason });
      mail.clear();
      for (const t of Object.values(EmailTemplateCode)) expect([reason, t, (await sendTo(email, t)).status]).toEqual([reason, t, 'suppressed']);
      expect(mail.to(email)).toHaveLength(0);
    }
  });
});

/**
 * QA-6C2 — QA-BL-440 / QA-BL-431 (approved policy): a reused address carrying a deletion suppression still receives the
 * ESSENTIAL account-activation mail — EMAIL_VERIFICATION to any live account, and for an organization-provisioned
 * account awaiting activation its set-up link (ACCOUNT_SETUP, PASSWORD_RESET, ORGANIZATION_INVITATION). The suppression
 * itself is lifted only after fresh verification (completing the set-up link verifies the address). Bounce/complaint
 * suppressions still block every one of these.
 */
describe('QA-BL-440 (QA-6C2 approved policy) — essential activation mail for organization-provisioned accounts at a reused address', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  const ACTIVATION_TEMPLATES = [EmailTemplateCode.ACCOUNT_SETUP, EmailTemplateCode.PASSWORD_RESET, EmailTemplateCode.ORGANIZATION_INVITATION, EmailTemplateCode.EMAIL_VERIFICATION];
  const SERVICE_ONLY = [EmailTemplateCode.EMPLOYER_INTERVIEW_INVITATION, EmailTemplateCode.STUDENT_LINK_INVITATION];

  it('[TC-QA6C2-POL-001] QA-BL-440: an institute provisioning a student at a deleted address delivers ACCOUNT_SETUP; completing it verifies the address and only then lifts the suppression; service mail stays suppressed', async () => {
    const email = testEmail('q6c2-student');
    await registerAndDelete(email);
    mail.clear();

    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Returning', email })).status).toBe(201);
    const account = (await User.findOne({ email }).lean())!;
    expect(account.pendingPasswordActivation).toBe(true);
    expect(mail.to(email)).toHaveLength(1);
    expect(await EmailDelivery.findOne({ templateCode: EmailTemplateCode.ACCOUNT_SETUP, relatedEntityId: account._id.toString() }).lean()).toMatchObject({ status: 'sent' });

    // Before activation: verification mail is delivered; service mail is not.
    expect((await sendTo(email, EmailTemplateCode.EMAIL_VERIFICATION)).status).toBe('sent');
    for (const t of SERVICE_ONLY) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);
    expect((await EmailSuppression.findOne({ normalizedEmail: email }).lean())!.source).toBe('account_deletion');

    const setupToken = extractLinkToken(mail.to(email)[0], 'reset-password');
    const done = await api().put(`/api/v1/auth/reset-password/${setupToken}`).send({ password: TEST_PASSWORD });
    expect(done.status).toBe(200);
    const activated = (await User.findOne({ email }).lean())!;
    expect(activated).toMatchObject({ pendingPasswordActivation: false, isVerified: true });

    // Freshly verified, owner-activated: the suppression is lifted for essential mail; service mail stays suppressed.
    mail.clear();
    for (const t of [EmailTemplateCode.PASSWORD_RESET, EmailTemplateCode.ACCOUNT_SETUP, EmailTemplateCode.EMAIL_VERIFICATION]) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'sent']);
    for (const t of [EmailTemplateCode.ORGANIZATION_INVITATION, ...SERVICE_ONLY]) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);
    expect(mail.to(email)).toHaveLength(3);
  });

  it('[TC-QA6C2-POL-002] QA-BL-440: a password reset requested for the never-activated provisioned account is delivered (it is the set-up link) and activates and verifies the account', async () => {
    const email = testEmail('q6c2-reset');
    await registerAndDelete(email);
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Returning', email })).status).toBe(201);
    mail.clear();

    expect((await api().post('/api/v1/auth/forgot-password').send({ email })).status).toBe(200);
    expect(mail.to(email)).toHaveLength(1);
    expect(await EmailDelivery.findOne({ recipient: email, templateCode: EmailTemplateCode.PASSWORD_RESET }).lean()).toMatchObject({ status: 'sent' });
    const token = extractLinkToken(mail.latestTo(email), 'reset-password');
    expect((await api().put(`/api/v1/auth/reset-password/${token}`).send({ password: TEST_PASSWORD })).status).toBe(200);
    expect(await User.findOne({ email }).lean()).toMatchObject({ pendingPasswordActivation: false, isVerified: true });
  });

  it('[TC-QA6C2-POL-003] QA-BL-440: a trainer invitation to a deleted address is delivered as the activation link of the provisioned account; an invitation to an existing, self-registered account at a reused address stays suppressed', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ownerToken = await tokenFor(owner);
    const email = testEmail('q6c2-trainer');
    await registerAndDelete(email);
    mail.clear();

    const invited = await api().post(`/api/v1/organizations/${organization._id}/trainers/invite`).set(authHeader(ownerToken)).send({ email, name: 'Returning Trainer' });
    expect(invited.status).toBe(201);
    expect(mail.to(email)).toHaveLength(1);
    const token = extractLinkToken(mail.latestTo(email), 'accept-invite');
    const activated = await api().post(`/api/v1/organization-invitations/${token}/activate`).send({ password: TEST_PASSWORD });
    expect(activated.status).toBe(200);
    expect(await User.findOne({ email }).lean()).toMatchObject({ pendingPasswordActivation: false, isVerified: true });

    // A self-registered (not organization-provisioned) holder of a reused address: the invitation is service mail.
    const other = testEmail('q6c2-selfreg');
    await registerAndDelete(other);
    expect((await api().post('/api/v1/auth/register').send(registerBody(other))).status).toBe(201);
    mail.clear();
    const invitedOther = await api().post(`/api/v1/organizations/${organization._id}/trainers/invite`).set(authHeader(ownerToken)).send({ email: other });
    expect(invitedOther.status).toBe(201);
    expect(mail.to(other)).toHaveLength(0);
    expect(await EmailDelivery.findOne({ recipient: other, templateCode: EmailTemplateCode.ORGANIZATION_INVITATION }).lean()).toMatchObject({ status: 'suppressed' });
  });

  it('[TC-QA6C2-POL-004] QA-BL-440: bounce and complaint suppressions still block every activation template for a provisioned account', async () => {
    for (const reason of [EmailSuppressionReason.HARD_BOUNCE, EmailSuppressionReason.COMPLAINT]) {
      // Provider-level suppression recorded after the deletion suppression (upgrades it) and on a never-deleted address.
      const deleted = testEmail(`q6c2-del-${reason}`);
      await registerAndDelete(deleted);
      await (emailWebhookService as any).suppress(deleted, reason, 'resend');
      const fresh = testEmail(`q6c2-new-${reason}`);
      await (emailWebhookService as any).suppress(fresh, reason, 'resend');
      for (const email of [deleted, fresh]) {
        mail.clear();
        const since = new Date();
        expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Bounced', email })).status).toBe(201);
        expect((await User.findOne({ email }).lean())!.pendingPasswordActivation).toBe(true);
        expect((await api().post('/api/v1/auth/forgot-password').send({ email })).status).toBe(200);
        for (const t of ACTIVATION_TEMPLATES) expect([reason, t, (await sendTo(email, t)).status]).toEqual([reason, t, 'suppressed']);
        expect(mail.to(email)).toHaveLength(0);
        expect(await EmailDelivery.countDocuments({ recipient: email, createdAt: { $gte: since }, status: { $ne: 'suppressed' } })).toBe(0);
      }
    }
  });

  it('[TC-QA6C2-POL-005] QA-BL-440: without a live account (or for a non-provisioned, unverified one) the set-up templates stay suppressed; the verification email needs a live account', async () => {
    const email = testEmail('q6c2-noaccount');
    await registerAndDelete(email);
    mail.clear();
    for (const t of ACTIVATION_TEMPLATES) expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);

    expect((await api().post('/api/v1/auth/register').send(registerBody(email))).status).toBe(201);
    mail.clear();
    for (const t of [EmailTemplateCode.ACCOUNT_SETUP, EmailTemplateCode.PASSWORD_RESET, EmailTemplateCode.ORGANIZATION_INVITATION]) {
      expect([t, (await sendTo(email, t)).status]).toEqual([t, 'suppressed']);
    }
    expect(mail.to(email)).toHaveLength(0);
  });
});
