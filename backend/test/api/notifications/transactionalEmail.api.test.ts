/**
 * QA Phase 2, group E — transactional email across the platform.
 *
 * Senders (src/emails/templates + the services that call
 * TransactionalEmailService.sendTransactionalEmail):
 *   EMAIL_VERIFICATION      EmailVerificationService      POST /auth/register, /auth/resend-verification
 *   PASSWORD_RESET          auth.controller forgotPassword POST /auth/forgot-password
 *   ORGANIZATION_INVITATION OrganizationInvitationService POST /organizations/:id/invitations (and Super Admin owner invites)
 *   ACCOUNT_SETUP           AccountActivationService      POST /organizations/:id/students (new student account)
 *   EMPLOYER_INTERVIEW_INVITATION EmployerInterviewInvitationService (candidate assessments; group G)
 *
 * Delivery is captured (captureEmails), never sent. Provider failures are
 * simulated on the dev-console provider (the provider boundary) only.
 * For every flow this file checks: the recipient, subject and link; that the
 * raw token reaches only the intended recipient and is never persisted in the
 * EmailDelivery record; that a provider failure never breaks the business
 * operation and leaves a retryable delivery record; and that the retry worker
 * recovers it with a working link.
 */
import { api } from '../helpers/app';
import { createUserWithToken, testEmail, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { orgWithStaff, orgUrl, as } from '../organizations/fixtures';
import { DevConsoleEmailProvider } from '../../../src/emails/DevConsoleEmailProvider';
import * as emails from '../../../src/emails';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import { User } from '../../../src/models/user.model';
import { emailRetryService } from '../../../src/services/EmailRetryService';
import { env } from '../../../src/config/environment';
import { EmailSuppressionReason } from '../../../src/constants/email';
import { OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { EmailTemplateCode } from '../../../src/constants/email';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
});

const frontend = env.frontendUrl.replace(/\/$/, '');
const providerThrowsOnce = () => jest.spyOn(DevConsoleEmailProvider.prototype, 'sendEmail').mockRejectedValueOnce(new Error('QA simulated provider outage'));
const deliveryWithContent = (filter: object) => EmailDelivery.findOne(filter).select('+pendingContent');

/** Makes queued deliveries due now and runs the background retry worker once. */
async function runRetryWorker() {
  await EmailDelivery.updateMany({ status: 'queued' }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
  await emailRetryService.runOnce();
}

async function invite(email: string, role = 'member', name?: string) {
  const org = await orgWithStaff({ name });
  const res = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email, role });
  expect(res.status).toBe(201);
  return { org, invitationId: res.body.data.invitation.id as string };
}

describe('Organization invitation email', () => {
  it('[TC-MAIL-001] goes only to the invitee, names the organization and role, carries a working accept link, and is recorded as sent without the raw token', async () => {
    const email = testEmail('invitee');
    const { org, invitationId } = await invite(email, 'recruiter', 'Bright Hiring Co');
    expect(mail.messages).toHaveLength(1);
    const message = mail.latestTo(email);
    expect(message.subject).toBe("You're invited to join Bright Hiring Co on EnterSkill");
    expect(message.text).toContain('as Recruiter');
    const token = extractLinkToken(message, 'accept-invite');
    expect(message.text).toContain(`${frontend}/accept-invite/${token}`);
    expect(message.html).toContain(`${frontend}/accept-invite/${token}`);
    expect(mail.to(org.owner.email)).toHaveLength(0);
    expect((await api().get(`/api/v1/organization-invitations/${token}`)).status).toBe(200);

    const delivery = await deliveryWithContent({ relatedEntityId: invitationId });
    expect(delivery).toMatchObject({ templateCode: 'ORGANIZATION_INVITATION', status: 'sent', recipient: email, attemptCount: 1, relatedEntityType: 'OrganizationInvitation' });
    expect(delivery!.sentAt).toBeInstanceOf(Date);
    expect(delivery!.pendingContent).toBeUndefined();
    expect(JSON.stringify(delivery!.toObject())).not.toContain(token);
  });

  it('[TC-MAIL-002] the organization name is HTML-escaped in the visible invitation text and kept literal in the plain-text subject', async () => {
    const email = testEmail('xss-invitee');
    await invite(email, 'member', 'Evil <img src=x onerror=alert(1)> Co');
    const message = mail.latestTo(email);
    expect(message.html).toContain('<strong>Evil &lt;img src=x onerror=alert(1)&gt; Co</strong>');
    expect(message.subject).toBe("You're invited to join Evil <img src=x onerror=alert(1)> Co on EnterSkill");
    // The hidden preheader is NOT escaped: tracked as defect QA-BL-052 (phase2-E.defect.test.ts).
  });

  it('[TC-MAIL-003] a provider outage never blocks the invitation: 201, invitation persisted, delivery queued for retry with the failure recorded', async () => {
    const email = testEmail('outage-invitee');
    providerThrowsOnce();
    const { invitationId } = await invite(email);
    expect(mail.messages).toHaveLength(0);
    expect((await OrganizationInvitation.findById(invitationId).lean())!.status).toBe('pending');
    const delivery = await deliveryWithContent({ relatedEntityId: invitationId });
    expect(delivery).toMatchObject({ status: 'queued', attemptCount: 1, failureCode: 'PROVIDER_EXCEPTION' });
    expect(delivery!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    expect(delivery!.pendingContent?.html).toContain('/accept-invite/');
  });

  it('[TC-MAIL-004] the retry worker delivers the queued invitation later, clears the stored content, and the delivered link lets the invitee join', async () => {
    const { user, token: userToken } = await createUserWithToken({ label: 'late-invitee' });
    providerThrowsOnce();
    const { org, invitationId } = await invite(user.email, 'recruiter'); // QA-BL-014: a company holds recruiters, not trainers
    expect(mail.to(user.email)).toHaveLength(0);

    await runRetryWorker();
    const delivery = await deliveryWithContent({ relatedEntityId: invitationId });
    expect(delivery).toMatchObject({ status: 'sent', attemptCount: 2 });
    expect(delivery!.pendingContent).toBeUndefined();
    expect(mail.to(user.email)).toHaveLength(1);
    const token = extractLinkToken(mail.latestTo(user.email), 'accept-invite');
    const accepted = await as(userToken).post(`/api/v1/organization-invitations/${token}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.organization.id).toBe(org.organization._id.toString());

    // Running the worker again never re-sends a delivered email.
    await runRetryWorker();
    expect(mail.to(user.email)).toHaveLength(1);
  });

  it('[TC-MAIL-005] a permanent provider rejection marks the delivery failed (no retry, content cleared) while the invitation stays valid', async () => {
    const email = testEmail('rejected-invitee');
    jest.spyOn(DevConsoleEmailProvider.prototype, 'sendEmail').mockResolvedValueOnce({
      provider: 'dev-console',
      accepted: false,
      status: 'rejected',
      failureCode: 'invalid_recipient',
      failureMessage: 'Recipient rejected',
      transient: false,
    });
    const { invitationId } = await invite(email);
    const delivery = await deliveryWithContent({ relatedEntityId: invitationId });
    expect(delivery).toMatchObject({ status: 'failed', failureCode: 'invalid_recipient', attemptCount: 1 });
    expect(delivery!.failedAt).toBeInstanceOf(Date);
    expect(delivery!.nextAttemptAt).toBeUndefined();
    expect(delivery!.pendingContent).toBeUndefined();
    await runRetryWorker();
    expect(mail.to(email)).toHaveLength(0);
    expect((await OrganizationInvitation.findById(invitationId).lean())!.status).toBe('pending');
  });

  it('[TC-MAIL-006] a suppressed (bounced) address is never mailed; the delivery is recorded as suppressed and the invitation still exists', async () => {
    const email = testEmail('bounced-invitee');
    await EmailSuppression.create({ normalizedEmail: email, reason: EmailSuppressionReason.HARD_BOUNCE });
    const { invitationId } = await invite(email);
    expect(mail.messages).toHaveLength(0);
    const delivery = await deliveryWithContent({ relatedEntityId: invitationId });
    expect(delivery).toMatchObject({ status: 'suppressed', attemptCount: 0 });
    expect(delivery!.pendingContent).toBeUndefined();
    expect((await OrganizationInvitation.findById(invitationId).lean())!.status).toBe('pending');
  });

  it('[TC-MAIL-007] with no email provider configured the invitation still succeeds and the delivery is queued as EMAIL_PROVIDER_UNAVAILABLE', async () => {
    const email = testEmail('noprovider-invitee');
    jest.spyOn(emails, 'getEmailProvider').mockReturnValue(null);
    const { invitationId } = await invite(email);
    const delivery = await EmailDelivery.findOne({ relatedEntityId: invitationId }).lean();
    expect(delivery).toMatchObject({ status: 'queued', failureCode: 'EMAIL_PROVIDER_UNAVAILABLE', attemptCount: 1 });
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-MAIL-008] re-sending an invitation produces a new delivery record and a new link each time; only the latest link works', async () => {
    const email = testEmail('resend-invitee');
    const { org, invitationId } = await invite(email);
    const again = await as(org.ownerToken).post(orgUrl(org.organization, '/invitations'), { email, role: 'member' });
    expect(again.status).toBe(201);
    const deliveries = await EmailDelivery.find({ relatedEntityId: invitationId }).lean();
    expect(deliveries).toHaveLength(2);
    expect(new Set(deliveries.map((d) => d.idempotencyKey)).size).toBe(2);
    const [firstToken, secondToken] = mail.to(email).map((m) => extractLinkToken(m, 'accept-invite'));
    expect(firstToken).not.toBe(secondToken);
    expect((await api().get(`/api/v1/organization-invitations/${firstToken}`)).status).toBe(404);
    expect((await api().get(`/api/v1/organization-invitations/${secondToken}`)).status).toBe(200);
  });
});

describe('Account emails', () => {
  it('[TC-MAIL-009] registration sends one verification email to the new address with a link and code, recorded as EMAIL_VERIFICATION; the link is not persisted', async () => {
    const email = testEmail('registrant');
    const res = await api().post('/api/v1/auth/register').send({ name: 'QA Registrant', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(res.status).toBe(201);
    const message = mail.latestTo(email);
    expect(mail.messages).toHaveLength(1);
    const linkToken = extractLinkToken(message, 'verify-email');
    expect(message.text).toContain(`${frontend}/verify-email/${linkToken}`);
    const user = await User.findOne({ email }).lean();
    const delivery = await deliveryWithContent({ templateCode: 'EMAIL_VERIFICATION', relatedEntityId: user!._id.toString() });
    expect(delivery).toMatchObject({ status: 'sent', recipient: email });
    expect(JSON.stringify(delivery!.toObject())).not.toContain(linkToken);
  });

  it('[TC-MAIL-010] registration still succeeds when the provider is down; the verification email is queued and later delivered with a working link', async () => {
    const email = testEmail('registrant-outage');
    providerThrowsOnce();
    const res = await api().post('/api/v1/auth/register').send({ name: 'QA Outage', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(res.status).toBe(201);
    const user = await User.findOne({ email }).lean();
    expect(user!.isVerified).toBe(false);
    expect(await EmailDelivery.findOne({ templateCode: EmailTemplateCode.EMAIL_VERIFICATION, relatedEntityId: user!._id.toString() }).lean()).toMatchObject({ status: 'queued', failureCode: 'PROVIDER_EXCEPTION' });

    await runRetryWorker();
    const linkToken = extractLinkToken(mail.latestTo(email), 'verify-email');
    const verified = await api().get(`/api/v1/auth/verify-email/${linkToken}`);
    expect(verified.status).toBe(200);
    expect((await User.findById(user!._id).lean())!.isVerified).toBe(true);
  });

  it('[TC-MAIL-011] forgot-password answers the same generic 200 when the provider is down, records a queued PASSWORD_RESET delivery, and the retried email resets the password', async () => {
    const { user } = await createUserWithToken({ label: 'forgetful' });
    providerThrowsOnce();
    const res = await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    expect(res.status).toBe(200);
    expect(await EmailDelivery.findOne({ templateCode: EmailTemplateCode.PASSWORD_RESET, relatedEntityId: user._id.toString() }).lean()).toMatchObject({ status: 'queued', failureCode: 'PROVIDER_EXCEPTION' });

    await runRetryWorker();
    const message = mail.latestTo(user.email);
    const resetToken = extractLinkToken(message, 'reset-password');
    expect(message.text).toContain(`${frontend}/reset-password/${resetToken}`);
    const reset = await api().put(`/api/v1/auth/reset-password/${resetToken}`).send({ password: 'Qa-New-Passw0rd-2', confirmPassword: 'Qa-New-Passw0rd-2' });
    expect(reset.status).toBe(200);
    const login = await api().post('/api/v1/auth/login').send({ email: user.email, password: 'Qa-New-Passw0rd-2' });
    expect(login.status).toBe(200);
    const delivery = await EmailDelivery.findOne({ templateCode: EmailTemplateCode.PASSWORD_RESET, relatedEntityId: user._id.toString() }).lean();
    expect(delivery!.status).toBe('sent');
    expect(JSON.stringify(delivery)).not.toContain(resetToken);
  });

  it('[TC-MAIL-012] adding an institute student with a new email sends ACCOUNT_SETUP to that student only, with a working set-password link', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE, name: 'Setup Institute' });
    const admin = await inst.staff(OrganizationMemberRole.ADMIN);
    const email = testEmail('new-student');
    const res = await as(admin.token).post(orgUrl(inst.organization, '/students'), { firstName: 'Nova', lastName: 'Student', email });
    expect(res.status).toBe(201);
    expect(res.body.data.accountLinkStatus).toBe('linked_new_user');
    expect(mail.messages.map((m) => m.to)).toEqual([email]);
    const message = mail.latestTo(email);
    expect(message.subject).toBe('Set up your EnterSkill account');
    expect(message.text).toContain('Setup Institute');
    const setupToken = extractLinkToken(message, 'reset-password');
    const account = await User.findOne({ email }).lean();
    const delivery = await EmailDelivery.findOne({ templateCode: EmailTemplateCode.ACCOUNT_SETUP, relatedEntityId: account!._id.toString() }).lean();
    expect(delivery).toMatchObject({ status: 'sent', recipient: email });
    expect(JSON.stringify(delivery)).not.toContain(setupToken);

    const setPassword = await api().put(`/api/v1/auth/reset-password/${setupToken}`).send({ password: 'Qa-Student-Passw0rd-3', confirmPassword: 'Qa-Student-Passw0rd-3' });
    expect(setPassword.status).toBe(200);
    expect((await api().post('/api/v1/auth/login').send({ email, password: 'Qa-Student-Passw0rd-3' })).status).toBe(200);
  });

  it('[TC-MAIL-013] a provider outage while adding a student keeps the student and the account link; the setup email is queued for retry', async () => {
    const inst = await orgWithStaff({ type: OrganizationType.INSTITUTE });
    const email = testEmail('student-outage');
    providerThrowsOnce();
    const res = await as(inst.ownerToken).post(orgUrl(inst.organization, '/students'), { firstName: 'Quill', email });
    expect(res.status).toBe(201);
    expect(res.body.data.accountLinkStatus).toBe('linked_new_user');
    const account = await User.findOne({ email }).lean();
    expect(await InstituteStudent.countDocuments({ organizationId: inst.organization._id, userId: account!._id })).toBe(1);
    expect(await EmailDelivery.findOne({ templateCode: EmailTemplateCode.ACCOUNT_SETUP, relatedEntityId: account!._id.toString() }).lean()).toMatchObject({ status: 'queued', failureCode: 'PROVIDER_EXCEPTION' });
    await runRetryWorker();
    expect(mail.to(email)).toHaveLength(1);
  });
});
