/**
 * QA Phase 2, group E — M14 institute interview credits: summary, ledger,
 * platform-admin grants (idempotency and concurrency), and consumption by real
 * institute interview starts (POST /interview-assignments/:id/start), including
 * insufficient balance, parallel starts and refund on a failed start.
 *
 * Interview starts use uploaded question sets only (no AI call).
 */
import { createUser, tokenFor, addMember } from '../helpers/factories';
import { installFakePaymentGateway, orgWithStaff, OrgWithStaff, orgUrl, as, idemKey, errorFields } from './fixtures';
import { OrganizationCreditLedgerType, OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { OrganizationInterviewCreditBalance } from '../../../src/models/OrganizationInterviewCreditBalance.model';
import Organization from '../../../src/models/Organization.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import QuestionSet from '../../../src/models/QuestionSet.model';
import Interview from '../../../src/models/interview.model';
import { InterviewService } from '../../../src/services/InterviewService';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

const institute = (status?: OrganizationStatus) => orgWithStaff({ type: OrganizationType.INSTITUTE, status });

/** A Super Admin who is also an admin member of the institute (the grant route requires both, see QA-BL-018). */
async function platformAdminFor(org: OrgWithStaff) {
  const admin = await createUser({ label: 'platform-admin', role: 'admin' });
  await addMember(org.organization, admin, OrganizationMemberRole.ADMIN);
  return { user: admin, token: await tokenFor(admin) };
}

// QA-BL-435 (QA-6C): every grant now needs a 5-300 character reason — sent by default unless the body sets its own.
const GRANT_REASON = 'QA institute credit grant';
const grant = (token: string, org: OrgWithStaff, body: object) =>
  as(token).post(orgUrl(org.organization, '/interview-credits/grant'), { reason: GRANT_REASON, ...body });
const balanceOf = async (org: OrgWithStaff) => (await OrganizationInterviewCreditBalance.findOne({ organizationId: org.organization._id }).lean())?.balance ?? 0;
const ledgerOf = (org: OrgWithStaff, type?: string) =>
  OrganizationInterviewCreditLedger.find({ organizationId: org.organization._id, ...(type ? { type: type as OrganizationCreditLedgerType } : {}) }).sort({ createdAt: 1 }).lean();

/** A ready-to-start assignment: linked student account, active template over an uploaded question set. */
async function assignment(org: OrgWithStaff, label: string, questions = [{ questionText: 'Explain a hash map.' }, { questionText: 'What is a deadlock?' }]) {
  const studentUser = await createUser({ label: `student-${label}` });
  const student = await InstituteStudent.create({ organizationId: org.organization._id, firstName: `Stu ${label}`, userId: studentUser._id });
  const questionSet = await QuestionSet.create({ userId: org.owner._id, organizationId: org.organization._id, name: `QS ${label}`, questions, source: 'uploaded' });
  const template = await InstituteInterviewTemplate.create({ organizationId: org.organization._id, name: `Template ${label}`, questionSetId: questionSet._id });
  const row = await InstituteStudentInterviewAssignment.create({
    organizationId: org.organization._id,
    studentId: student._id,
    templateId: template._id,
    assignedByMembershipId: org.ownerMember._id,
  });
  return { id: row._id.toString(), studentUser };
}

const start = (org: OrgWithStaff, assignmentId: string, token = org.ownerToken) => as(token).post(orgUrl(org.organization, `/interview-assignments/${assignmentId}/start`));

describe('Credit summary and ledger', () => {
  it('[TC-OCRED-001] every institute member role reads the balance and plan catalog; a company org is 400 and an outsider 403', async () => {
    const inst = await institute();
    for (const role of [OrganizationMemberRole.ADMIN, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER]) {
      const s = await inst.staff(role);
      const res = await as(s.token).get(orgUrl(inst.organization, '/interview-credits'));
      expect(res.status).toBe(200);
      expect(res.body.data.balance).toBe(0);
      expect(res.body.data.plans.map((p: { code: string }) => p.code)).toEqual(['STARTER', 'GROWTH', 'PRO', 'ENTERPRISE']);
    }
    const comp = await orgWithStaff({ type: OrganizationType.COMPANY });
    expect((await as(comp.ownerToken).get(orgUrl(comp.organization, '/interview-credits'))).status).toBe(400);
    expect((await as(comp.ownerToken).get(orgUrl(comp.organization, '/interview-credits/ledger'))).status).toBe(400);
    expect((await as(comp.ownerToken).get(orgUrl(inst.organization, '/interview-credits'))).status).toBe(403);
  });
});

describe('Platform-admin credit grants', () => {
  it('[TC-OCRED-002] plan and manual grants add up; balance, ledger rows (newest first) and balanceAfter are consistent; ledger paginates', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    const byPlan = await grant(admin.token, inst, { planCode: 'GROWTH', idempotencyKey: idemKey() });
    expect(byPlan.status).toBe(200);
    expect(byPlan.body.data.transaction).toMatchObject({ type: 'GRANT', amount: 300, balanceAfter: 300, referenceType: 'plan', referenceId: 'GROWTH' });
    const manual = await grant(admin.token, inst, { amount: 25, idempotencyKey: idemKey() });
    expect(manual.body.data.transaction).toMatchObject({ type: 'GRANT', amount: 25, balanceAfter: 325, referenceType: 'admin' });
    await grant(admin.token, inst, { amount: 5, idempotencyKey: idemKey() });

    expect(await balanceOf(inst)).toBe(330);
    const summary = await as(inst.ownerToken).get(orgUrl(inst.organization, '/interview-credits'));
    expect(summary.body.data.balance).toBe(330);
    const page1 = await as(inst.ownerToken).get(`${orgUrl(inst.organization, '/interview-credits/ledger')}?limit=2`);
    expect(page1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 3, pages: 2 });
    expect(page1.body.data.transactions.map((t: { amount: number }) => t.amount)).toEqual([5, 25]);
    const page2 = await as(inst.ownerToken).get(`${orgUrl(inst.organization, '/interview-credits/ledger')}?limit=2&page=2`);
    expect(page2.body.data.transactions.map((t: { amount: number }) => t.amount)).toEqual([300]);
    expect((await as(inst.ownerToken).get(`${orgUrl(inst.organization, '/interview-credits/ledger')}?limit=101`)).status).toBe(400);
  });

  it('[TC-OCRED-003] invalid grants are 400 and change nothing: both or neither of planCode/amount, Enterprise, unknown plan, zero/negative amount, missing key', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    for (const [body, field] of [
      [{ planCode: 'STARTER', amount: 5, idempotencyKey: idemKey() }, ''],
      [{ idempotencyKey: idemKey() }, ''],
      [{ planCode: 'ENTERPRISE', idempotencyKey: idemKey() }, ''],
      [{ planCode: 'MEGA', idempotencyKey: idemKey() }, 'planCode'],
      [{ amount: 0, idempotencyKey: idemKey() }, 'amount'],
      [{ amount: -10, idempotencyKey: idemKey() }, 'amount'],
      [{ amount: 1.5, idempotencyKey: idemKey() }, 'amount'],
      [{ amount: 10 }, 'idempotencyKey'],
    ] as Array<[object, string]>) {
      const res = await grant(admin.token, inst, body);
      expect(res.status).toBe(400);
      if (field) expect(errorFields(res)).toContain(field);
    }
    expect(await balanceOf(inst)).toBe(0);
    expect(await ledgerOf(inst)).toHaveLength(0);
  });

  it('[TC-OCRED-004] a repeated grant with the same idempotency key is applied once, even when four copies arrive at the same time', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    const key = idemKey('once');
    const results = await Promise.all([1, 2, 3, 4].map(() => grant(admin.token, inst, { amount: 40, idempotencyKey: key })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.data.transaction.id)).size).toBe(1);
    const later = await grant(admin.token, inst, { amount: 40, idempotencyKey: key });
    expect(later.body.data.transaction.id).toBe(results[0].body.data.transaction.id);
    expect(await balanceOf(inst)).toBe(40);
    expect(await ledgerOf(inst)).toHaveLength(1);
  });

  it('[TC-OCRED-005] five concurrent grants with distinct keys are all applied: the balance is the exact sum and every balanceAfter is distinct', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    const amounts = [1, 2, 3, 4, 5];
    const results = await Promise.all(amounts.map((amount) => grant(admin.token, inst, { amount, idempotencyKey: idemKey(`c${amount}`) })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await balanceOf(inst)).toBe(15);
    const rows = await ledgerOf(inst);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.balanceAfter)).size).toBe(5);
    expect(Math.max(...rows.map((r) => r.balanceAfter))).toBe(15);
  });

  it('[TC-OCRED-006] the institute\'s own owner cannot self-grant credits (403); an archived institute refuses grants (409) but stays readable', async () => {
    const inst = await institute();
    const self = await grant(inst.ownerToken, inst, { amount: 1000, idempotencyKey: idemKey() });
    expect(self.status).toBe(403);
    expect(await balanceOf(inst)).toBe(0);

    const archived = await institute(OrganizationStatus.ARCHIVED);
    const admin = await platformAdminFor(archived);
    expect((await grant(admin.token, archived, { amount: 10, idempotencyKey: idemKey() })).status).toBe(409);
    expect((await as(archived.ownerToken).get(orgUrl(archived.organization, '/interview-credits'))).status).toBe(200);
    expect(await balanceOf(archived)).toBe(0);
  });

  it('[TC-QA6C-POL-010] QA-BL-435: the legacy grant route refuses a missing, blank, too-short or too-long reason (400 on "reason", nothing granted, no audit row); a valid reason is trimmed onto the ledger row and the completed audit row; a retried key grants once', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { FinancialAdjustmentAudit } = require('../../../src/models/FinancialAdjustmentAudit.model');
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    const url = orgUrl(inst.organization, '/interview-credits/grant');
    for (const reason of [undefined, '', '    ', 'abcd', 'x'.repeat(301), 42]) {
      const res = await as(admin.token).post(url, { amount: 10, idempotencyKey: idemKey(), ...(reason === undefined ? {} : { reason }) });
      expect([reason, res.status]).toEqual([reason, 400]);
      expect(errorFields(res)).toContain('reason');
    }
    expect(await balanceOf(inst)).toBe(0);
    expect(await ledgerOf(inst)).toHaveLength(0);
    expect(await FinancialAdjustmentAudit.countDocuments({ organizationId: inst.organization._id })).toBe(0);

    const key = idemKey('reasoned');
    const body = { amount: 12, idempotencyKey: key, reason: '   Pilot cohort top-up   ' };
    const first = await as(admin.token).post(url, body);
    expect(first.status).toBe(200);
    expect(first.body.data.transaction.description).toBe('Manual credit grant of 12 interview credit(s): Pilot cohort top-up');
    const retried = await as(admin.token).post(url, body);
    expect(retried.body.data.transaction.id).toBe(first.body.data.transaction.id);
    const otherReason = await as(admin.token).post(url, { ...body, reason: 'A different justification' });
    expect(otherReason.status).toBe(409);
    expect(JSON.stringify(otherReason.body)).toContain('IDEMPOTENCY_KEY_CONFLICT');
    expect(await balanceOf(inst)).toBe(12);
    const [row] = await ledgerOf(inst);
    expect(row.metadata).toMatchObject({ reason: 'Pilot cohort top-up' });
    const audits = await FinancialAdjustmentAudit.find({ organizationId: inst.organization._id, action: 'organization_credit_grant' }).lean();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ status: 'completed', creditChange: 12, reason: 'Pilot cohort top-up' });
    expect(audits[0].actorUserId.toString()).toBe(admin.user._id.toString());
  });
});

describe('Credit consumption by institute interviews', () => {
  it('[TC-OCRED-007] starting an assigned interview consumes exactly one organization credit; a repeated start is idempotent', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    await grant(admin.token, inst, { amount: 2, idempotencyKey: idemKey() });
    const a = await assignment(inst, 'one');

    const res = await start(inst, a.id);
    expect(res.status).toBe(200);
    const interviewId = res.body.data.assignment.interviewId;
    expect(interviewId).toEqual(expect.any(String));
    const interview = await Interview.findById(interviewId).lean();
    expect(interview!.userId!.toString()).toBe(a.studentUser._id.toString());
    expect(await balanceOf(inst)).toBe(1);
    const consumed = await ledgerOf(inst, 'CONSUME');
    expect(consumed).toHaveLength(1);
    expect(consumed[0]).toMatchObject({ amount: -1, balanceAfter: 1, referenceId: a.id });

    const again = await start(inst, a.id);
    expect(again.status).toBe(200);
    expect(await balanceOf(inst)).toBe(1);
    expect(await ledgerOf(inst, 'CONSUME')).toHaveLength(1);
    expect(await Interview.countDocuments({ userId: a.studentUser._id })).toBe(1);
  });

  it('[TC-OCRED-008] with no credits the start is refused with 402, no interview is created, and the assignment can be started once credits arrive', async () => {
    const inst = await institute();
    const a = await assignment(inst, 'broke');
    const res = await start(inst, a.id);
    expect(res.status).toBe(402);
    expect(await Interview.countDocuments({ userId: a.studentUser._id })).toBe(0);
    expect((await InstituteStudentInterviewAssignment.findById(a.id).lean())!.status).toBe('assigned');
    expect(await ledgerOf(inst)).toHaveLength(0);

    const admin = await platformAdminFor(inst);
    await grant(admin.token, inst, { amount: 1, idempotencyKey: idemKey() });
    expect((await start(inst, a.id)).status).toBe(200);
    expect(await balanceOf(inst)).toBe(0);
  });

  it('[TC-OCRED-009] two different interviews started at the same time with one credit left: exactly one starts, the other gets 402, balance never goes negative', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    await grant(admin.token, inst, { amount: 1, idempotencyKey: idemKey() });
    const a = await assignment(inst, 'race-a');
    const b = await assignment(inst, 'race-b');
    const results = await Promise.all([start(inst, a.id), start(inst, b.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 402]);
    expect(await balanceOf(inst)).toBe(0);
    expect(await ledgerOf(inst, 'CONSUME')).toHaveLength(1);
    const statuses = (await InstituteStudentInterviewAssignment.find({ _id: { $in: [a.id, b.id] } }).lean()).map((r) => r.status).sort();
    expect(statuses).toEqual(['assigned', 'in_progress']);
  });

  it('[TC-OCRED-010] if the interview cannot be created after the credit was taken, the credit is refunded and the assignment is restored; a retry then succeeds', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    await grant(admin.token, inst, { amount: 1, idempotencyKey: idemKey() });
    const a = await assignment(inst, 'refund');
    const failure = jest.spyOn(InterviewService.prototype, 'createInstituteUploadedInterview').mockRejectedValueOnce(new Error('QA simulated interview store failure'));
    const failed = await start(inst, a.id);
    expect(failed.status).toBe(500);
    failure.mockRestore();

    expect(await balanceOf(inst)).toBe(1);
    expect((await ledgerOf(inst)).map((r) => r.type)).toEqual(['GRANT', 'CONSUME', 'REFUND']);
    expect((await InstituteStudentInterviewAssignment.findById(a.id).lean())!.status).toBe('assigned');
    expect(await Interview.countDocuments({ userId: a.studentUser._id })).toBe(0);

    expect((await start(inst, a.id)).status).toBe(200);
    expect(await balanceOf(inst)).toBe(0);
    expect(await Interview.countDocuments({ userId: a.studentUser._id })).toBe(1);
  });

  it('[TC-OCRED-011] an empty question set is rejected before any credit is taken', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    await grant(admin.token, inst, { amount: 3, idempotencyKey: idemKey() });
    const a = await assignment(inst, 'empty', [{ questionText: '--- ? ---' }]);
    const res = await start(inst, a.id);
    expect(res.status).toBe(400);
    expect(await balanceOf(inst)).toBe(3);
    expect(await ledgerOf(inst, 'CONSUME')).toHaveLength(0);
  });

  it('[TC-OCRED-012] end to end: the owner buys STARTER credits through checkout, a trainer starts an interview, and the balance is 99 with a matching ledger', async () => {
    const gateway = installFakePaymentGateway();
    try {
      const inst = await institute();
      const co = await as(inst.ownerToken).post(orgUrl(inst.organization, '/billing/checkout/credits'), { planCode: 'STARTER', idempotencyKey: idemKey() });
      const paid = await as(inst.ownerToken).post('/api/v1/billing/payments/verify', { paymentOrderId: co.body.data.paymentOrderId, ...gateway.pay(co.body.data.providerOrderId) });
      expect(paid.body.data.credits.balance).toBe(100);
      const trainer = await inst.staff(OrganizationMemberRole.TRAINER);
      const a = await assignment(inst, 'e2e');
      expect((await start(inst, a.id, trainer.token)).status).toBe(200);
      const summary = await as(inst.ownerToken).get(orgUrl(inst.organization, '/interview-credits'));
      expect(summary.body.data.balance).toBe(99);
      const ledger = await as(inst.ownerToken).get(orgUrl(inst.organization, '/interview-credits/ledger'));
      expect(ledger.body.data.transactions.map((t: { type: string; amount: number; balanceAfter: number }) => [t.type, t.amount, t.balanceAfter])).toEqual([
        ['CONSUME', -1, 99],
        ['GRANT', 100, 100],
      ]);
      // Organization credits never touch personal (B2C) credits of the student.
      const personal = await as(await tokenFor(a.studentUser)).get('/api/v1/subscription/credits');
      expect(personal.status).toBe(200);
      expect(personal.body.data.balance).toBe(0);
      expect(personal.body.data.recentTransactions).toEqual([]);
    } finally {
      gateway.restore();
    }
  });

  it('[TC-OCRED-013] a suspended institute cannot start interviews (409) and no credit is consumed', async () => {
    const inst = await institute();
    const admin = await platformAdminFor(inst);
    await grant(admin.token, inst, { amount: 2, idempotencyKey: idemKey() });
    const a = await assignment(inst, 'suspended');
    await Organization.updateOne({ _id: inst.organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
    expect((await start(inst, a.id)).status).toBe(409);
    expect(await balanceOf(inst)).toBe(2);
    expect(await ledgerOf(inst, 'CONSUME')).toHaveLength(0);
  });
});
