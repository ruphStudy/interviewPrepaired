/**
 * QA-5B (approved product decisions) — Super Admin credit adjustment rules and insufficient-credit responses.
 *  - QA-BL-315: a replay with the same NORMALIZED payload (trimmed reason, same integer amount, same target, same
 *    kind) returns the original result with no new ledger or audit row; any material change (amount, reason, target)
 *    is 409 IDEMPOTENCY_KEY_CONFLICT and changes no balance, ledger or audit row. Both routes.
 *  - QA-BL-318: one key scope for both routes: a key identifies exactly one adjustment; reuse for another user,
 *    another organization or the other kind is 409. Enforced through the audit collection (no new index); the ledger
 *    stays scoped per user / organization, so a key never returns or touches another account (QA-BL-051 stays fixed).
 *  - QA-BL-316: a SUSPENDED organization may be adjusted (status recorded in the audit row); ARCHIVED stays 409; the
 *    suspended organization still cannot consume credits (QA-BL-007 / QA-BL-138).
 *  - QA-BL-317: every insufficient-credit refusal is HTTP 402 with code INSUFFICIENT_INTERVIEW_CREDITS.
 * In-memory MongoDB only; no external provider is involved (no assignment start succeeds, so no AI call is made).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createOrganization, createUser, tokenFor } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from './fixtures';
import { OrganizationStatus } from '../../../src/constants/organization';
import Organization from '../../../src/models/Organization.model';
import Interview from '../../../src/models/interview.model';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { FinancialAdjustmentAudit } from '../../../src/models/FinancialAdjustmentAudit.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { ASSESSMENT_UNAVAILABLE_CODE } from '../../../src/services/PublicEmployerInterviewInvitationService';
import { INSUFFICIENT_CREDITS_CODE, OrganizationInsufficientCreditsError } from '../../../src/utils/ApiError';
import { as, assignInterview, createBatch, createCourse, createInstituteWorld, createStudent, createTemplate, markAccountProvisionedBy } from '../institute/fixtures';

const userAdjust = (token: string, userId: unknown, body: Record<string, unknown>) =>
  api().post(`${ADMIN_BASE}/users/${userId}/credits/adjust`).set(authHeader(token)).send(body);
const orgAdjust = (token: string, organizationId: unknown, body: Record<string, unknown>) =>
  api().post(`${ADMIN_BASE}/organizations/${organizationId}/interview-credits/adjust`).set(authHeader(token)).send(body);
const userBalance = (id: unknown) => interviewCreditService.getBalance(String(id));
const orgBalance = (id: unknown) => organizationInterviewCreditService.getBalance(String(id));
const key = (label: string) => `qa5b-${label}-${new Types.ObjectId()}`;

/** Ledger rows + audit rows of one target, to prove a refused request wrote nothing. */
async function snapshot(target: { userId?: unknown; organizationId?: unknown }) {
  if (target.userId) {
    return {
      balance: await userBalance(target.userId),
      ledger: await InterviewCreditLedger.countDocuments({ userId: target.userId }),
      audits: await FinancialAdjustmentAudit.countDocuments({ userId: target.userId }),
    };
  }
  return {
    balance: await orgBalance(target.organizationId),
    ledger: await OrganizationInterviewCreditLedger.countDocuments({ organizationId: target.organizationId as Types.ObjectId }),
    audits: await FinancialAdjustmentAudit.countDocuments({ organizationId: target.organizationId as Types.ObjectId }),
  };
}

describe('QA-BL-315 — replay with the same normalized payload, conflict on any material change', () => {
  it('[TC-QA5B-CRD-001] an identical replay (reason with surrounding spaces, amount as a numeric string) returns the original result on both routes with no new ledger or audit row', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'qa5b-replay' });
    const { organization } = await createOrganization();
    for (const [send, target] of [
      [(b: Record<string, unknown>) => userAdjust(token, user._id, b), { userId: user._id }],
      [(b: Record<string, unknown>) => orgAdjust(token, organization._id, b), { organizationId: organization._id }],
    ] as const) {
      const body = { amount: 8, reason: 'Support ticket 7781', idempotencyKey: key('replay') };
      const first = await send(body);
      expect(first.status).toBe(200);
      const before = await snapshot(target);
      const replay = await send({ ...body, amount: '8', reason: '   Support ticket 7781  ' });
      expect(replay.status).toBe(200);
      expect(replay.body.data).toEqual(first.body.data);
      expect(await snapshot(target)).toEqual(before);
      expect(before).toEqual({ balance: 8, ledger: 1, audits: 1 });
    }
  });

  it.each([
    ['a different amount', { amount: 9 }],
    ['the opposite sign', { amount: -8 }],
    ['a different reason', { reason: 'Support ticket 7782' }],
    ['a different reason only in letter case', { reason: 'support ticket 7781' }],
  ])('[TC-QA5B-CRD-002] the same key with %s is 409 IDEMPOTENCY_KEY_CONFLICT on both routes; balance, ledger and audit rows are unchanged', async (_label, change) => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'qa5b-conflict' });
    const { organization } = await createOrganization();
    for (const [send, target] of [
      [(b: Record<string, unknown>) => userAdjust(token, user._id, b), { userId: user._id }],
      [(b: Record<string, unknown>) => orgAdjust(token, organization._id, b), { organizationId: organization._id }],
    ] as const) {
      const body = { amount: 8, reason: 'Support ticket 7781', idempotencyKey: key('conflict') };
      expect((await send(body)).status).toBe(200);
      const before = await snapshot(target);
      const conflict = await send({ ...body, ...change });
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect(conflict.body.data).toBeUndefined();
      expect(await snapshot(target)).toEqual(before);
      const audit = await FinancialAdjustmentAudit.findOne({ 'metadata.ledgerIdempotencyKey': { $regex: `${body.idempotencyKey}$` } }).lean();
      expect(audit).toMatchObject({ status: 'completed', creditChange: 8, reason: 'Support ticket 7781' });
      // The original request still replays after the refused one.
      expect((await send(body)).status).toBe(200);
      expect(await snapshot(target)).toEqual(before);
    }
  });
});

describe('QA-BL-318 — one key scope for personal and organization adjustments', () => {
  it('[TC-QA5B-CRD-010] a key reused for another user, another organization or the other kind is 409 and writes nothing for the second target', async () => {
    const { token } = await createSuperAdmin();
    const a = await createUser({ label: 'qa5b-scope-a' });
    const b = await createUser({ label: 'qa5b-scope-b' });
    const { organization: orgA } = await createOrganization();
    const { organization: orgB } = await createOrganization();
    const body = { amount: 5, reason: 'Scope rule check', idempotencyKey: key('scope') };
    const orgBody = { ...body, idempotencyKey: key('scope-org') };
    expect((await userAdjust(token, a._id, body)).status).toBe(200);
    expect((await orgAdjust(token, orgA._id, orgBody)).status).toBe(200);

    for (const [res, target] of [
      [await userAdjust(token, b._id, body), { userId: b._id }],
      [await orgAdjust(token, orgB._id, orgBody), { organizationId: orgB._id }],
      [await orgAdjust(token, orgB._id, body), { organizationId: orgB._id }], // user key on the organization route
      [await userAdjust(token, b._id, orgBody), { userId: b._id }], // organization key on the user route
    ] as const) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect(JSON.stringify(res.body)).not.toContain('Scope rule check');
      expect(await snapshot(target)).toEqual({ balance: 0, ledger: 0, audits: 0 });
    }
    expect(await snapshot({ userId: a._id })).toEqual({ balance: 5, ledger: 1, audits: 1 });
    expect(await snapshot({ organizationId: orgA._id })).toEqual({ balance: 5, ledger: 1, audits: 1 });
  });

  it('[TC-QA5B-CRD-011] concurrent requests with one key for different users apply at most once; every refusal is 409, and the audit rows match the ledger with no pending row left', async () => {
    const { token } = await createSuperAdmin();
    const users = await Promise.all([0, 1, 2, 3].map((i) => createUser({ label: `qa5b-race-${i}` })));
    const shared = key('race');
    const results = await Promise.all(users.map((u) => userAdjust(token, u._id, { amount: 3, reason: 'Concurrent scope race', idempotencyKey: shared })));
    const applied = results.filter((r) => r.status === 200);
    expect(applied.length).toBeLessThanOrEqual(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    }
    const ids = users.map((u) => u._id);
    expect(await InterviewCreditLedger.countDocuments({ userId: { $in: ids } })).toBe(applied.length);
    expect(await FinancialAdjustmentAudit.countDocuments({ userId: { $in: ids }, status: 'completed' })).toBe(applied.length);
    expect(await FinancialAdjustmentAudit.countDocuments({ userId: { $in: ids }, status: 'pending' })).toBe(0);
    const balances = await Promise.all(ids.map(userBalance));
    expect(balances.reduce((s, x) => s + x, 0)).toBe(3 * applied.length);
  });

  it('[TC-QA5B-CRD-012] QA-BL-051 stays fixed: a key another user spent on a purchase grant never returns that user\'s transaction; the adjustment applies to its own account only', async () => {
    const { token } = await createSuperAdmin();
    const a = await createUser({ label: 'qa5b-051-a' });
    const b = await createUser({ label: 'qa5b-051-b' });
    const k = key('051');
    await interviewCreditService.addCredits({ userId: a._id.toString(), amount: 10, type: 'PACK_GRANT', idempotencyKey: k, description: 'Private pack of A' });
    const res = await userAdjust(token, b._id, { amount: 2, reason: 'B goodwill', idempotencyKey: k });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ type: 'ADMIN_ADJUSTMENT', amount: 2, balanceAfter: 2, description: 'B goodwill' });
    expect(JSON.stringify(res.body)).not.toContain('Private pack of A');
    expect(await userBalance(a._id)).toBe(10);
    expect(await userBalance(b._id)).toBe(2);
  });

  it('[TC-QA5B-CRD-013] no index or data migration: FinancialAdjustmentAudit keeps exactly its existing indexes and the ledgers keep their per-account partial unique key indexes', async () => {
    await FinancialAdjustmentAudit.init();
    const auditIndexes = (await FinancialAdjustmentAudit.collection.indexes()).map((i) => JSON.stringify(i.key)).sort();
    expect(auditIndexes).toEqual(
      ['{"_id":1}', '{"action":1,"auditKey":1}', '{"organizationId":1,"createdAt":-1}', '{"paymentOrderId":1,"createdAt":-1}', '{"userId":1,"createdAt":-1}'].sort()
    );
    await InterviewCreditLedger.init();
    await OrganizationInterviewCreditLedger.init();
    const userIdx = (await InterviewCreditLedger.collection.indexes()).find((i) => i.key.idempotencyKey === 1);
    const orgIdx = (await OrganizationInterviewCreditLedger.collection.indexes()).find((i) => i.key.idempotencyKey === 1);
    expect(userIdx).toMatchObject({ key: { userId: 1, idempotencyKey: 1 }, unique: true });
    expect(orgIdx).toMatchObject({ key: { organizationId: 1, idempotencyKey: 1 }, unique: true });
  });
});

describe('QA-BL-316 — Super Admin adjustment of a suspended organization', () => {
  it('[TC-QA5B-CRD-020] a SUSPENDED organization is adjusted (200) and the audit row records the status at the time; an active one records "active"; ARCHIVED is still 409 with nothing written', async () => {
    const { token } = await createSuperAdmin();
    const { organization: suspended } = await createOrganization({ status: OrganizationStatus.SUSPENDED });
    const { organization: active } = await createOrganization();
    const { organization: archived } = await createOrganization({ status: OrganizationStatus.ARCHIVED });

    const res = await orgAdjust(token, suspended._id, { amount: 6, reason: 'Correction while suspended', idempotencyKey: key('susp') });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ amount: 6, balanceAfter: 6 });
    expect((await orgAdjust(token, active._id, { amount: 1, reason: 'Active top-up', idempotencyKey: key('act') })).status).toBe(200);
    expect(await FinancialAdjustmentAudit.findOne({ organizationId: suspended._id }).lean()).toMatchObject({
      status: 'completed',
      creditChange: 6,
      reason: 'Correction while suspended',
      metadata: { organizationStatus: 'suspended' },
    });
    expect(await FinancialAdjustmentAudit.findOne({ organizationId: active._id }).lean()).toMatchObject({ metadata: { organizationStatus: 'active' } });

    const arch = await orgAdjust(token, archived._id, { amount: 1, reason: 'Archived top-up', idempotencyKey: key('arch') });
    expect(arch.status).toBe(409);
    expect(arch.body.message).toBe('Organization is archived');
    expect(await snapshot({ organizationId: archived._id })).toEqual({ balance: 0, ledger: 0, audits: 0 });
    // The mandatory reason still applies to a suspended organization.
    expect((await orgAdjust(token, suspended._id, { amount: 1, idempotencyKey: key('noreason') })).status).toBe(400);
  });

  it('[TC-QA5B-CRD-021] a suspended institute topped up by a Super Admin still cannot consume credits: the student start is 409 ASSESSMENT_UNAVAILABLE and the admin start 409, with no Interview and the balance unchanged', async () => {
    const { token: adminToken } = await createSuperAdmin();
    const world = await createInstituteWorld();
    const course = await createCourse(world, { name: 'QA5B course' });
    const batch = await createBatch(world, course.id, { name: 'QA5B batch' });
    const { templateId } = await createTemplate(world, { batchId: batch.id });
    const studentUser = await markAccountProvisionedBy(world, await createUser({ label: 'qa5b-student' })); // QA-BL-009
    const student = await createStudent(world, { firstName: 'QA5B', email: studentUser.email, batchId: batch.id });
    const [assignmentId] = await assignInterview(world, templateId, [student.id]);
    await Organization.updateOne({ _id: world.organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });

    const topUp = await orgAdjust(adminToken, world.organization._id, { amount: 5, reason: 'Goodwill while suspended', idempotencyKey: key('inst') });
    expect(topUp.status).toBe(200);
    expect(await orgBalance(world.organization._id)).toBe(5);

    const studentStart = await api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(await tokenFor(studentUser)));
    expect(studentStart.status).toBe(409);
    expect(studentStart.body.code).toBe(ASSESSMENT_UNAVAILABLE_CODE);
    const ownerStart = await as(world.owner.token).post(`${world.base}/interview-assignments/${assignmentId}/start`);
    expect(ownerStart.status).toBe(409);
    expect(ownerStart.body.message).toBe('Organization is suspended');

    expect(await Interview.countDocuments({ organizationId: world.organization._id })).toBe(0);
    expect(await orgBalance(world.organization._id)).toBe(5);
    const ledger = await OrganizationInterviewCreditLedger.find({ organizationId: world.organization._id }).lean();
    expect(ledger.map((l) => l.type)).toEqual(['ADMIN_ADJUSTMENT']);
  });
});

describe('QA-BL-317 — every insufficient-credit refusal is 402 INSUFFICIENT_INTERVIEW_CREDITS', () => {
  it('[TC-QA5B-CRD-030] user and organization removals above the balance return the same status and code and write nothing', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'qa5b-402' });
    const { organization } = await createOrganization();
    const u = await userAdjust(token, user._id, { amount: -1, reason: 'Removal above balance', idempotencyKey: key('u402') });
    const o = await orgAdjust(token, organization._id, { amount: -1, reason: 'Removal above balance', idempotencyKey: key('o402') });
    expect([u.status, o.status]).toEqual([402, 402]);
    expect([u.body.code, o.body.code]).toEqual([INSUFFICIENT_CREDITS_CODE, INSUFFICIENT_CREDITS_CODE]);
    expect(INSUFFICIENT_CREDITS_CODE).toBe('INSUFFICIENT_INTERVIEW_CREDITS');
    expect(await snapshot({ userId: user._id })).toEqual({ balance: 0, ledger: 0, audits: 0 });
    expect(await snapshot({ organizationId: organization._id })).toEqual({ balance: 0, ledger: 0, audits: 0 });
  });

  it('[TC-QA5B-CRD-031] the service-level personal and organization debits raise 402 with the shared code (consumers: practice start, assignment start, refund reviews)', async () => {
    const user = await createUser({ label: 'qa5b-402-svc' });
    const { organization } = await createOrganization();
    await expect(interviewCreditService.consumeCredits({ userId: user._id.toString(), amount: 1 })).rejects.toMatchObject({ statusCode: 402, code: INSUFFICIENT_CREDITS_CODE });
    const orgError = await organizationInterviewCreditService
      .consumeCredit({ organizationId: organization._id.toString(), interviewId: new Types.ObjectId().toString() })
      .catch((e: unknown) => e);
    expect(orgError).toBeInstanceOf(OrganizationInsufficientCreditsError);
    expect(orgError).toMatchObject({ statusCode: 402, code: INSUFFICIENT_CREDITS_CODE });
  });
});
