/**
 * Phase 2D — privacy state and deletion placeholders (module M05 privacy, M10 candidates, M01 auth).
 *
 *  - QA-BL-128: candidate anonymization is decided by explicit state (`anonymizedAt`), never by the email pattern
 *    alone; legacy rows are recognised only with full redaction evidence; the backfill migration is dry-run by default,
 *    idempotent and reports ambiguous rows instead of flagging them.
 *  - QA-BL-129: one shared deletion placeholder on the reserved `.invalid` TLD for users and candidates; both reserved
 *    domains can never be given to a live account or a real candidate.
 *  - QA-BL-058 (Phase 2D policy): a deletion suppression is lifted for a reused address ONLY for essential account email.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUser, testEmail, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink, extractCode } from '../helpers/emailSink';
import { companyWithStaff, as, createCandidateViaApi, CompanyContext } from '../employer/fixtures';
import { User } from '../../../src/models/user.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import {
  EmailSuppressionReason,
  EmailTemplateCode,
  EMAIL_TEMPLATE_CATEGORY,
  ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES,
  getEmailTemplateCategory,
} from '../../../src/constants/email';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { transactionalEmailService } from '../../../src/services/TransactionalEmailService';
import { emailWebhookService } from '../../../src/services/EmailWebhookService';
import { isAnonymizedCandidate, legacyAnonymizationEvidenceGaps } from '../../../src/services/CandidateAnonymizationService';
import { migrateCandidateAnonymizationState } from '../../../src/migrations/candidateAnonymizationStateBackfill';
import { deletionPlaceholderEmail } from '../../../src/utils/deletionPlaceholder';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

let ctx: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
});

const registerBody = (email: string) => ({ name: 'QA Phase2D', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });

async function registerAndDelete(email: string): Promise<string> {
  const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
  expect(reg.status).toBe(201);
  const del = await api().post('/api/v1/privacy/delete-account').set(authHeader(reg.body.data.token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD });
  expect(del.status).toBe(202);
  await operationalJobService.runOnce();
  return reg.body.data.user?.id ?? reg.body.data.user?._id;
}

/** QA-BL-431: completes the new account's email verification with the code from its latest verification email. */
async function verifyFromLatestEmail(email: string, token: string): Promise<void> {
  const code = extractCode(mail.latestTo(email));
  expect((await api().post('/api/v1/auth/verify-email-code').set(authHeader(token)).send({ code })).status).toBe(200);
}

const sendTo = (to: string, templateCode: EmailTemplateCode) =>
  transactionalEmailService.sendTransactionalEmail({
    to,
    templateCode,
    subject: 'QA P2D suppression',
    html: '<p>s</p>',
    text: 's',
    idempotencyKey: `qa-p2d-supp-${new Types.ObjectId()}`,
  });

/** Writes a candidate row directly (bypassing the API) in the shape a pre-Phase-2D anonymization left behind. */
async function insertLegacyCandidate(overrides: Record<string, unknown> = {}, domain = 'deleted.inv'): Promise<Types.ObjectId> {
  const _id = new Types.ObjectId();
  await EmployerCandidate.collection.insertOne({
    _id,
    organizationId: ctx.organization._id,
    firstName: 'Deleted',
    lastName: 'Candidate',
    email: `deleted.${_id}@${domain}`,
    headline: 'Kept by the legacy anonymization',
    source: 'manual',
    status: 'active',
    createdByMembershipId: ctx.staff.owner.member._id,
    createdAt: new Date('2025-01-01T00:00:00Z'),
    updatedAt: new Date('2025-02-01T00:00:00Z'),
    ...overrides,
  });
  return _id;
}

describe('QA-BL-128 — explicit candidate anonymization state', () => {
  it('[TC-CAND-P2D-001] creating a candidate with an address on a reserved placeholder domain (@deleted.invalid or @deleted.inv, any case) is refused with 400 and nothing is stored', async () => {
    for (const email of ['deleted.123@deleted.invalid', 'someone@deleted.inv', 'Real.Person@DELETED.INVALID']) {
      const res = await api().post(`${ctx.base}/candidates`).set(as(ctx.staff.owner)).send({ firstName: 'Real', lastName: 'Person', email });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/reserved/i);
      expect(await EmployerCandidate.countDocuments({ email: email.toLowerCase() })).toBe(0);
    }
    // A look-alike domain that is not reserved is an ordinary address.
    expect((await api().post(`${ctx.base}/candidates`).set(as(ctx.staff.owner)).send({ firstName: 'Real', lastName: 'Person', email: testEmail('p2d-not-deleted.invalid.example') })).status).toBe(201);
  });

  it('[TC-CAND-P2D-002] updating a real candidate to a placeholder-domain address is refused with 400 and the stored email is unchanged', async () => {
    const email = testEmail('p2d-upd');
    const id = await createCandidateViaApi(ctx, { email });
    const res = await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner)).send({ email: `deleted.${id}@deleted.invalid` });
    expect(res.status).toBe(400);
    expect((await EmployerCandidate.findById(id).lean())!.email).toBe(email);
    expect((await api().get(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner))).body.data.candidate).toMatchObject({ anonymized: false });
  });

  it('[TC-CAND-P2D-003] a legacy-shaped row with real personal data (own placeholder email but phone/notes/links present, or a real name) is NOT treated as anonymized', async () => {
    const withPhone = await insertLegacyCandidate({ phone: '+1 555 010 9999', notes: 'real note' });
    const withName = await insertLegacyCandidate({ firstName: 'Riya', lastName: 'Real' });
    for (const id of [withPhone, withName]) {
      const row = await EmployerCandidate.findById(id).lean();
      expect(isAnonymizedCandidate(row!)).toBe(false);
      const res = await api().get(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner));
      expect(res.status).toBe(200);
      expect(res.body.data.candidate).toMatchObject({ anonymized: false });
    }
    expect(legacyAnonymizationEvidenceGaps((await EmployerCandidate.findById(withPhone).lean())!)).toEqual(expect.arrayContaining(['phone_present', 'notes_present']));
    expect(legacyAnonymizationEvidenceGaps((await EmployerCandidate.findById(withName).lean())!)).toContain('name_not_placeholder');
    // Another row's placeholder is not this row's evidence.
    const foreign = await insertLegacyCandidate({ email: `deleted.${new Types.ObjectId()}@deleted.inv` });
    expect(isAnonymizedCandidate((await EmployerCandidate.findById(foreign).lean())!)).toBe(false);
  });

  it('[TC-CAND-P2D-004] compatibility: a fully redacted legacy row (no anonymizedAt) is treated as anonymized until the backfill runs', async () => {
    const id = await insertLegacyCandidate();
    const res = await api().get(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner));
    expect(res.body.data.candidate).toMatchObject({ anonymized: true });
    expect(res.body.data.candidate.anonymizedAt).toBeUndefined();
  });

  it('[TC-CAND-P2D-005] anonymization sets anonymizedAt in the same write as the placeholders; repeating it is idempotent (timestamp unchanged, still anonymized)', async () => {
    const id = await createCandidateViaApi(ctx, { email: testEmail('p2d-anon'), phone: '+1 555 010 1212' });
    const before = await api().get(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner));
    expect(before.body.data.candidate).toMatchObject({ anonymized: false });

    const first = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(first.status).toBe(200);
    expect(first.body.data.candidate).toMatchObject({ anonymized: true, email: deletionPlaceholderEmail(id) });
    const stored = await EmployerCandidate.findById(id).lean();
    expect(stored!.anonymizedAt).toBeInstanceOf(Date);
    expect(stored).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate', email: deletionPlaceholderEmail(id) });
    expect(stored!.phone).toBeUndefined();

    const second = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(second.status).toBe(200);
    const again = await EmployerCandidate.findById(id).lean();
    expect(again!.anonymizedAt!.getTime()).toBe(stored!.anonymizedAt!.getTime());
    expect(second.body.data.candidate).toMatchObject({ anonymized: true });
  });

  it('[TC-CAND-P2D-006] a full-form save that re-submits an anonymized candidate\'s own placeholder email is not rejected as a reserved address', async () => {
    const id = await createCandidateViaApi(ctx, { email: testEmail('p2d-resave') });
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner))).status).toBe(200);
    const res = await api().put(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.owner)).send({ email: deletionPlaceholderEmail(id), headline: 'x' });
    // Phase 2D / QA-BL-137: an anonymized candidate is no longer editable at all (409 CANDIDATE_ANONYMIZED). The point
    // of this case still holds: the placeholder email is not refused as a reserved address (that would be 400).
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CANDIDATE_ANONYMIZED');
    expect(res.body.message).not.toMatch(/reserved/i);
    expect((await EmployerCandidate.findById(id).lean())!.email).toBe(deletionPlaceholderEmail(id));
    expect((await EmployerCandidate.findById(id).lean())!.headline).toBeUndefined();
  });

  it('[TC-CAND-P2D-007] anonymizing a legacy-shaped but unredacted row redacts its real data and sets the explicit state', async () => {
    const id = await insertLegacyCandidate({ phone: '+1 555 010 7777', linkedinUrl: 'https://linkedin.com/in/qa-legacy' });
    const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(res.status).toBe(200);
    const stored = await EmployerCandidate.findById(id).lean();
    expect(stored!.anonymizedAt).toBeInstanceOf(Date);
    expect(stored!.phone).toBeUndefined();
    expect(stored!.linkedinUrl).toBeUndefined();
    expect(stored!.email).toBe(deletionPlaceholderEmail(id));
  });
});

describe('QA-BL-128 — candidateAnonymizationStateBackfill migration', () => {
  it('[TC-CAND-P2D-008] dry run reports backfill and ambiguous rows and changes nothing; --apply flags only evidenced rows (audit time preferred), reports ambiguous ones untouched, and a re-run is a no-op', async () => {
    await EmployerCandidate.deleteMany({ anonymizedAt: { $exists: false }, email: /@deleted\.inv(alid)?$/ });
    const legacyInv = await insertLegacyCandidate();
    const legacyInvalid = await insertLegacyCandidate({}, 'deleted.invalid');
    const audited = await insertLegacyCandidate();
    const auditCompletedAt = new Date('2025-03-03T03:03:03Z');
    await PrivacyActionAudit.create({
      action: 'candidate_anonymized',
      actorUserId: ctx.staff.owner.user._id,
      organizationId: ctx.organization._id,
      candidateId: audited,
      status: 'completed',
      requestedAt: new Date('2025-03-03T03:03:00Z'),
      completedAt: auditCompletedAt,
    });
    const ambiguousPhone = await insertLegacyCandidate({ phone: '+1 555 010 4444' });
    const ambiguousForeign = await insertLegacyCandidate({ email: `deleted.${new Types.ObjectId()}@deleted.invalid` });
    const alreadyFlagged = await insertLegacyCandidate({ anonymizedAt: new Date('2025-04-04T00:00:00Z') });
    const realCandidate = await createCandidateViaApi(ctx, { email: testEmail('p2d-mig-real') });

    const dry = await migrateCandidateAnonymizationState();
    expect(dry).toMatchObject({ apply: false, scanned: 5, backfillCandidates: 3, backfilled: 0, withPrivacyAudit: 1, ambiguous: 2 });
    expect(dry.backfillIds.sort()).toEqual([legacyInv, legacyInvalid, audited].map(String).sort());
    expect(dry.ambiguousRows.map((r) => r.id).sort()).toEqual([ambiguousPhone, ambiguousForeign].map(String).sort());
    expect(dry.ambiguousRows.find((r) => r.id === String(ambiguousPhone))!.reasons).toEqual(['phone_present']);
    expect(dry.ambiguousRows.find((r) => r.id === String(ambiguousForeign))!.reasons).toEqual(['email_not_own_placeholder']);
    expect(await EmployerCandidate.countDocuments({ _id: { $in: [legacyInv, legacyInvalid, audited] }, anonymizedAt: { $exists: true } })).toBe(0);

    const applied = await migrateCandidateAnonymizationState({ apply: true });
    expect(applied).toMatchObject({ apply: true, backfillCandidates: 3, backfilled: 3, ambiguous: 2 });
    expect((await EmployerCandidate.findById(audited).lean())!.anonymizedAt!.toISOString()).toBe(auditCompletedAt.toISOString());
    expect((await EmployerCandidate.findById(legacyInv).lean())!.anonymizedAt!.toISOString()).toBe('2025-02-01T00:00:00.000Z');
    for (const id of [ambiguousPhone, ambiguousForeign]) expect((await EmployerCandidate.findById(id).lean())!.anonymizedAt).toBeUndefined();
    expect((await EmployerCandidate.findById(alreadyFlagged).lean())!.anonymizedAt!.toISOString()).toBe('2025-04-04T00:00:00.000Z');
    expect((await EmployerCandidate.findById(realCandidate).lean())!.anonymizedAt).toBeUndefined();
    // Only anonymizedAt was written: the evidenced row's other fields are intact.
    expect(await EmployerCandidate.findById(legacyInv).lean()).toMatchObject({ firstName: 'Deleted', email: `deleted.${legacyInv}@deleted.inv`, headline: 'Kept by the legacy anonymization' });

    const rerun = await migrateCandidateAnonymizationState({ apply: true });
    expect(rerun).toMatchObject({ scanned: 2, backfillCandidates: 0, backfilled: 0, ambiguous: 2 });
  });

  it('[TC-CAND-P2D-009] on an empty collection the migration reports nothing to do', async () => {
    await EmployerCandidate.deleteMany({ anonymizedAt: { $exists: false }, email: /@deleted\.inv(alid)?$/ });
    const report = await migrateCandidateAnonymizationState({ apply: true });
    expect(report).toMatchObject({ scanned: 0, backfilled: 0, ambiguous: 0, actions: ['nothing to do'] });
  });
});

describe('QA-BL-129 — standardized deletion placeholders', () => {
  it('[TC-PRIV-P2D-001] account deletion writes the shared placeholder deleted.<userId>@deleted.invalid, which the user model accepts on a later validated save', async () => {
    const email = testEmail('p2d-user-del');
    await registerAndDelete(email);
    const stored = await User.findOne({ isDeleted: true, email: { $regex: /@deleted\.invalid$/ }, name: 'Deleted User' }).sort({ deletedAt: -1 });
    expect(stored).not.toBeNull();
    expect(stored!.email).toBe(deletionPlaceholderEmail(stored!._id));
    await expect(stored!.validate()).resolves.toBeUndefined();
    expect(await User.countDocuments({ email })).toBe(0);
  });

  it('[TC-PRIV-P2D-002] a legacy deleted user row (@deleted.inv) still validates and still counts as deleted', async () => {
    const user = await createUser({ label: 'p2d-legacy-user' });
    await User.collection.updateOne({ _id: user._id }, { $set: { isDeleted: true, isActive: false, name: 'Deleted User', email: `deleted.${user._id}@deleted.inv` } });
    const legacy = await User.findById(user._id);
    await expect(legacy!.validate()).resolves.toBeUndefined();
    const login = await api().post('/api/v1/auth/login').send({ email: `deleted.${user._id}@deleted.inv`, password: TEST_PASSWORD });
    expect(login.status).toBe(401);
  });

  it('[TC-ACC-P2D-001] registration with an address on a reserved placeholder domain is refused with 400 and creates no account', async () => {
    for (const email of [`deleted.${new Types.ObjectId()}@deleted.inv`, 'someone@deleted.inv']) {
      const res = await api().post('/api/v1/auth/register').send(registerBody(email));
      expect(res.status).toBe(400);
      expect(await User.countDocuments({ email })).toBe(0);
    }
  });

  it('[TC-ACC-P2D-002] a live account cannot change its email to a reserved placeholder address (profile update is 400, email unchanged)', async () => {
    const user = await createUser({ label: 'p2d-profile' });
    const reg = await api().post('/api/v1/auth/login').send({ email: user.email, password: TEST_PASSWORD });
    expect(reg.status).toBe(200);
    const token = reg.body.data.token;
    const res = await api().put('/api/v1/auth/profile').set(authHeader(token)).send({ email: `deleted.${user._id}@deleted.inv` });
    expect(res.status).toBe(400);
    expect((await User.findById(user._id))!.email).toBe(user.email);
  });

  it('[TC-ACC-P2D-003] the user model rejects a reserved placeholder for a live account and another row\'s placeholder even for a deleted one', async () => {
    const live = new User({ name: 'QA', email: 'deleted.abc@deleted.inv', password: TEST_PASSWORD });
    await expect(live.validate()).rejects.toThrow(/reserved/);
    const deleted = new User({ name: 'Deleted User', email: `deleted.${new Types.ObjectId()}@deleted.invalid`, password: TEST_PASSWORD, isDeleted: true });
    await expect(deleted.validate()).rejects.toThrow(/valid email|reserved/);
    const own = new User({ name: 'Deleted User', password: TEST_PASSWORD, isDeleted: true });
    own.email = deletionPlaceholderEmail(own._id);
    await expect(own.validate()).resolves.toBeUndefined();
  });

  it('[TC-PRIV-P2D-003] no email is ever sent to a deletion placeholder address, whatever the template', async () => {
    for (const to of [deletionPlaceholderEmail(new Types.ObjectId()), `deleted.${new Types.ObjectId()}@deleted.inv`]) {
      for (const code of Object.values(EmailTemplateCode)) {
        expect((await sendTo(to, code)).status).toBe('suppressed');
      }
      expect(mail.to(to)).toHaveLength(0);
    }
  });
});

describe('QA-BL-058 (Phase 2D policy) — reused deleted addresses get only essential account email', () => {
  it('[TC-PRIV-P2D-004] every template declares a category; the essential allow-list is exactly verification, password reset and account setup; no marketing template exists; unknown codes are not essential', () => {
    expect(Object.keys(EMAIL_TEMPLATE_CATEGORY).sort()).toEqual(Object.values(EmailTemplateCode).sort());
    expect([...ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES].sort()).toEqual(
      [EmailTemplateCode.ACCOUNT_SETUP, EmailTemplateCode.EMAIL_VERIFICATION, EmailTemplateCode.PASSWORD_RESET].sort()
    );
    expect(Object.values(EMAIL_TEMPLATE_CATEGORY)).not.toContain('marketing');
    expect(getEmailTemplateCategory('NOT_A_TEMPLATE')).toBeUndefined();
  });

  it('[TC-PRIV-P2D-005] re-registered address: essential account templates are delivered; organization and employer interview invitations stay suppressed', async () => {
    const email = testEmail('p2d-reused');
    await registerAndDelete(email);
    const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(reg.status).toBe(201);
    expect(mail.to(email).length).toBeGreaterThanOrEqual(1); // the new account's verification email
    // QA-BL-431 (QA-6C): essential mail other than verification is lifted only after FRESH verification.
    await verifyFromLatestEmail(email, reg.body.data.token);
    mail.clear();

    for (const code of [EmailTemplateCode.EMAIL_VERIFICATION, EmailTemplateCode.PASSWORD_RESET, EmailTemplateCode.ACCOUNT_SETUP]) {
      expect((await sendTo(email, code)).status).toBe('sent');
    }
    expect(mail.to(email)).toHaveLength(3);
    mail.clear();
    for (const code of [EmailTemplateCode.ORGANIZATION_INVITATION, EmailTemplateCode.EMPLOYER_INTERVIEW_INVITATION]) {
      expect((await sendTo(email, code)).status).toBe('suppressed');
    }
    expect(mail.to(email)).toHaveLength(0);
  });

  it('[TC-PRIV-P2D-006] over HTTP: the password-reset email reaches a re-registered address, but an organization invitation to it is recorded as suppressed and not delivered', async () => {
    const email = testEmail('p2d-reused-http');
    await registerAndDelete(email);
    const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
    expect(reg.status).toBe(201);
    // QA-BL-431 (QA-6C): the reset email is delivered only after the new account freshly verified the address.
    await verifyFromLatestEmail(email, reg.body.data.token);
    mail.clear();

    expect((await api().post('/api/v1/auth/forgot-password').send({ email })).status).toBe(200);
    expect(mail.to(email)).toHaveLength(1);
    mail.clear();

    const invite = await api().post(`${ctx.base}/invitations`).set(as(ctx.staff.owner)).send({ email, role: 'member' });
    expect(invite.status).toBe(201);
    expect(mail.to(email)).toHaveLength(0);
    expect(await EmailDelivery.findOne({ recipient: email, templateCode: EmailTemplateCode.ORGANIZATION_INVITATION }).lean()).toMatchObject({ status: 'suppressed' });
  });

  it('[TC-PRIV-P2D-007] with no live account holding the address, every category stays suppressed, essential included', async () => {
    const email = testEmail('p2d-deleted-only');
    await registerAndDelete(email);
    mail.clear();
    for (const code of Object.values(EmailTemplateCode)) {
      expect((await sendTo(email, code)).status).toBe('suppressed');
    }
    expect(mail.to(email)).toHaveLength(0);
  });

  it('[TC-PRIV-P2D-008] a bounce or complaint suppression blocks every category for a live account, essential included', async () => {
    for (const reason of [EmailSuppressionReason.HARD_BOUNCE, EmailSuppressionReason.COMPLAINT]) {
      const email = testEmail(`p2d-${reason}`);
      await registerAndDelete(email);
      expect((await api().post('/api/v1/auth/register').send(registerBody(email))).status).toBe(201);
      await (emailWebhookService as any).suppress(email, reason, 'resend');
      expect(await EmailSuppression.findOne({ normalizedEmail: email }).lean()).toMatchObject({ reason });
      mail.clear();
      for (const code of Object.values(EmailTemplateCode)) {
        expect((await sendTo(email, code)).status).toBe('suppressed');
      }
      expect(mail.to(email)).toHaveLength(0);
    }
  });
});
