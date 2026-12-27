/**
 * QA-5 (approved fixes QA-BL-295, QA-BL-296): Super Admin credit adjustments, personal (user) and organization.
 *  - QA-BL-295: every applied adjustment leaves exactly one completed FinancialAdjustmentAudit row naming the acting
 *    Super Admin, the target, the signed change, the reason, the balance before/after, the ledger idempotency key and
 *    timestamps; refused, invalid and conflicting requests leave none; the admin read endpoints expose the actor.
 *  - QA-BL-296: POST /admin/users/:userId/credits/adjust uses exactly the organization rules (non-zero integer within
 *    +/-1,000,000, reason 5-300 after trim, idempotency key required 8-200, reused key with a different amount 409
 *    IDEMPOTENCY_KEY_CONFLICT, identical retry returns the original result).
 *  - Authorization (Super Admin only), audit integrity and tenant isolation, checked against the database.
 * In-memory MongoDB only; no external provider is involved.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUser, createUserWithToken, tokenFor } from '../helpers/factories';
import { ADMIN_BASE, createSuperAdmin } from './fixtures';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { InterviewCreditLedger } from '../../../src/models/InterviewCreditLedger.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { FinancialAdjustmentAudit, beginFinancialAdjustment } from '../../../src/models/FinancialAdjustmentAudit.model';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { buildFinancialReconciliationReport } from '../../../src/migrations/financialReconciliationReport';
import { FINANCIAL_AUDIT_PENDING_STALE_MS } from '../../../src/constants/billing';

const userAdjust = (token: string | null, userId: unknown, body: Record<string, unknown>) => {
  const req = api().post(`${ADMIN_BASE}/users/${userId}/credits/adjust`);
  return (token ? req.set(authHeader(token)) : req).send(body);
};
const orgAdjust = (token: string | null, organizationId: unknown, body: Record<string, unknown>) => {
  const req = api().post(`${ADMIN_BASE}/organizations/${organizationId}/interview-credits/adjust`);
  return (token ? req.set(authHeader(token)) : req).send(body);
};
const userCredits = (token: string, userId: unknown) => api().get(`${ADMIN_BASE}/users/${userId}/credits`).set(authHeader(token));
const orgCredits = (token: string, organizationId: unknown) => api().get(`${ADMIN_BASE}/organizations/${organizationId}/interview-credits`).set(authHeader(token));
const userBalance = (id: unknown) => interviewCreditService.getBalance(String(id));
const orgBalance = (id: unknown) => organizationInterviewCreditService.getBalance(String(id));
const key = (label: string) => `qa5-${label}-${new Types.ObjectId()}`;
/** Audit rows of these targets only (the in-memory database is shared by the tests of this file). */
const auditCount = (targets: { userIds?: unknown[]; organizationIds?: unknown[] }) =>
  FinancialAdjustmentAudit.countDocuments({ $or: [{ userId: { $in: (targets.userIds ?? []) as Types.ObjectId[] } }, { organizationId: { $in: (targets.organizationIds ?? []) as Types.ObjectId[] } }] });

describe('QA-BL-295 — every credit adjustment is audited with the acting Super Admin', () => {
  it('[TC-QA5A-ADM-015] a user adjustment writes one completed audit row: actor, target user, change, reason, balance before/after, ledger key, timestamps', async () => {
    const { user: admin, token } = await createSuperAdmin('qa5-audit-admin');
    const target = await createUser({ label: 'qa5-audit-target' });
    const addKey = key('user-add');
    const removeKey = key('user-remove');

    const add = await userAdjust(token, target._id, { amount: 12, reason: '  Goodwill for ticket 42  ', idempotencyKey: addKey });
    expect(add.status).toBe(200);
    expect(add.body.data).toMatchObject({ type: 'ADMIN_ADJUSTMENT', amount: 12, balanceAfter: 12, description: 'Goodwill for ticket 42' });
    const remove = await userAdjust(token, target._id, { amount: -5, reason: 'Duplicate grant correction', idempotencyKey: removeKey });
    expect(remove.status).toBe(200);
    expect(remove.body.data).toMatchObject({ amount: -5, balanceAfter: 7 });

    const rows = await FinancialAdjustmentAudit.find({ action: 'user_credit_adjustment', userId: target._id }).sort({ createdAt: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      status: 'completed',
      creditChange: 12,
      requestedCreditChange: 12,
      balanceBefore: 0,
      balanceAfter: 12,
      reason: 'Goodwill for ticket 42',
      metadata: { ledgerIdempotencyKey: addKey },
      auditKey: `${target._id}:${addKey}`,
    });
    expect(rows[1]).toMatchObject({ status: 'completed', creditChange: -5, balanceBefore: 12, balanceAfter: 7, reason: 'Duplicate grant correction' });
    for (const row of rows) {
      expect(row.actorUserId.toString()).toBe(admin._id.toString());
      expect(row.organizationId).toBeUndefined();
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.completedAt).toBeInstanceOf(Date);
    }
    // Every ledger adjustment row has its audit row (same key, same change).
    const ledger = await InterviewCreditLedger.find({ userId: target._id, type: 'ADMIN_ADJUSTMENT' }).lean();
    expect(ledger.map((l) => [l.idempotencyKey, l.amount]).sort()).toEqual(rows.map((r) => [(r.metadata as { ledgerIdempotencyKey: string }).ledgerIdempotencyKey, r.creditChange]).sort());
    expect(await userBalance(target._id)).toBe(7);
  });

  it('[TC-QA5A-ADM-016] an organization adjustment audit row records the actor, the right organization and the balance before/after', async () => {
    const { user: admin, token } = await createSuperAdmin('qa5-org-audit-admin');
    const { organization } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const k1 = key('org-add');
    expect((await orgAdjust(token, organization._id, { amount: 40, reason: 'Pilot allowance', idempotencyKey: k1 })).status).toBe(200);
    const res = await orgAdjust(token, organization._id, { amount: -15, reason: 'Pilot allowance correction', idempotencyKey: key('org-remove') });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ amount: -15, balanceAfter: 25 });

    const rows = await FinancialAdjustmentAudit.find({ action: 'organization_credit_adjustment', organizationId: organization._id }).sort({ createdAt: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: 'completed', creditChange: 40, balanceBefore: 0, balanceAfter: 40, reason: 'Pilot allowance', metadata: { ledgerIdempotencyKey: `admin-org-adjust:${k1}` } });
    expect(rows[1]).toMatchObject({ status: 'completed', creditChange: -15, balanceBefore: 40, balanceAfter: 25 });
    expect(rows.every((r) => r.actorUserId.toString() === admin._id.toString() && r.userId === undefined)).toBe(true);
  });

  it('[TC-QA5A-ADM-017] the admin read endpoints name the acting Super Admin of each adjustment (id, name, email) and give null for rows no administrator made', async () => {
    const { user: adminA, token: tokenA } = await createSuperAdmin('qa5-actor-a');
    const { user: adminB, token: tokenB } = await createSuperAdmin('qa5-actor-b');
    const target = await createUser({ label: 'qa5-actor-target' });
    const { organization } = await createOrganization({ type: OrganizationType.COMPANY });
    await interviewCreditService.addCredits({ userId: target._id.toString(), amount: 3, type: 'PACK_GRANT', idempotencyKey: key('pack') });

    expect((await userAdjust(tokenA, target._id, { amount: 2, reason: 'Admin A goodwill', idempotencyKey: key('a') })).status).toBe(200);
    expect((await userAdjust(tokenB, target._id, { amount: -1, reason: 'Admin B correction', idempotencyKey: key('b') })).status).toBe(200);
    expect((await orgAdjust(tokenB, organization._id, { amount: 9, reason: 'Admin B org top-up', idempotencyKey: key('org') })).status).toBe(200);

    const history = await userCredits(tokenA, target._id);
    expect(history.status).toBe(200);
    expect(history.body.data.balance).toBe(4);
    const byReason = (d: string) => history.body.data.transactions.find((t: { description?: string }) => t.description === d);
    expect(byReason('Admin A goodwill').actor).toEqual({ id: adminA._id.toString(), name: adminA.name, email: adminA.email });
    expect(byReason('Admin B correction').actor).toEqual({ id: adminB._id.toString(), name: adminB.name, email: adminB.email });
    const pack = history.body.data.transactions.find((t: { type: string }) => t.type === 'PACK_GRANT');
    expect(pack.actor).toBeNull();
    expect(JSON.stringify(history.body)).not.toMatch(/idempotencyKey|metadata|password/);

    const orgHistory = await orgCredits(tokenA, organization._id);
    expect(orgHistory.status).toBe(200);
    expect(orgHistory.body.data.transactions).toEqual([
      expect.objectContaining({ amount: 9, balanceAfter: 9, description: 'Admin B org top-up', actor: { id: adminB._id.toString(), name: adminB.name, email: adminB.email } }),
    ]);
  });
});

describe('QA-BL-296 — user and organization adjustments share the organization validation rules', () => {
  const valid = { amount: 5, reason: 'Valid reason', idempotencyKey: 'qa5-valid-key-0001' };
  it.each([
    ['amount above 1,000,000', { ...valid, amount: 1000001 }, 'amount must be an integer between -1000000 and 1000000'],
    ['amount below -1,000,000', { ...valid, amount: -1000001 }, 'amount must be an integer between -1000000 and 1000000'],
    ['zero amount', { ...valid, amount: 0 }, 'amount must not be zero'],
    ['fractional amount', { ...valid, amount: 1.5 }, 'amount must be an integer'],
    ['text amount', { ...valid, amount: 'ten' }, 'amount must be an integer'],
    ['missing reason', { amount: 5, idempotencyKey: valid.idempotencyKey }, 'reason is required'],
    ['4-character reason', { ...valid, reason: 'abcd' }, 'reason must be 5-300 characters'],
    ['reason that is 4 characters after trim', { ...valid, reason: '   abcd   ' }, 'reason must be 5-300 characters'],
    ['301-character reason', { ...valid, reason: 'r'.repeat(301) }, 'reason must be 5-300 characters'],
    ['missing idempotency key', { amount: 5, reason: valid.reason }, 'idempotencyKey is required'],
    ['7-character idempotency key', { ...valid, idempotencyKey: 'k'.repeat(7) }, 'idempotencyKey must be 8-200 characters'],
    ['201-character idempotency key', { ...valid, idempotencyKey: 'k'.repeat(201) }, 'idempotencyKey must be 8-200 characters'],
  ])('[TC-QA5A-ADM-018] %s is refused with the same 400 on the user and the organization route and writes nothing', async (_label, body, message) => {
    const { token } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-invalid' });
    const { organization } = await createOrganization();
    const user = await userAdjust(token, target._id, body);
    const org = await orgAdjust(token, organization._id, body);
    expect(user.status).toBe(400);
    expect(org.status).toBe(400);
    expect(JSON.stringify(user.body)).toContain(message);
    expect(JSON.stringify(org.body)).toContain(message);
    expect(await InterviewCreditLedger.countDocuments({ userId: target._id })).toBe(0);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id })).toBe(0);
    expect(await auditCount({ userIds: [target._id], organizationIds: [organization._id] })).toBe(0);
  });

  it('[TC-QA5A-ADM-019] boundaries are accepted on both routes: +1,000,000 and -1,000,000, a 5-character trimmed reason, a 300-character reason, 8- and 200-character keys', async () => {
    const { token } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-bounds' });
    const { organization } = await createOrganization();
    const cases = [
      { amount: 1000000, reason: '  abcde  ', idempotencyKey: 'k'.repeat(8) },
      { amount: -1000000, reason: 'r'.repeat(300), idempotencyKey: 'q'.repeat(200) },
    ];
    for (const body of cases) {
      const u = await userAdjust(token, target._id, body);
      // QA-BL-318 (QA-5B): a key identifies one adjustment, so the organization request uses its own key of the same length.
      const o = await orgAdjust(token, organization._id, { ...body, idempotencyKey: 'o'.repeat(body.idempotencyKey.length) });
      expect([u.status, o.status]).toEqual([200, 200]);
    }
    expect(await userBalance(target._id)).toBe(0);
    expect(await orgBalance(organization._id)).toBe(0);
    const userAudit = await FinancialAdjustmentAudit.find({ action: 'user_credit_adjustment', userId: target._id }).sort({ createdAt: 1 }).lean();
    expect(userAudit.map((r) => [r.creditChange, r.reason?.length])).toEqual([[1000000, 5], [-1000000, 300]]);
    expect(await FinancialAdjustmentAudit.countDocuments({ action: 'organization_credit_adjustment', organizationId: organization._id })).toBe(2);
  });

  it('[TC-QA5A-ADM-020] a reused key with a different amount is 409 IDEMPOTENCY_KEY_CONFLICT on both routes and changes nothing; an identical retry returns the original result without a second ledger or audit row', async () => {
    const { token } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-reuse' });
    const { organization } = await createOrganization();
    const userBody = { amount: 6, reason: 'Original adjustment', idempotencyKey: key('reuse') };
    // QA-BL-318 (QA-5B): reusing the user key on the organization route would be a cross-target conflict, so each route has its own key.
    const orgBody = { ...userBody, idempotencyKey: key('reuse-org') };

    for (const [body, send, ledgerCount, balance] of [
      [userBody, (b: Record<string, unknown>) => userAdjust(token, target._id, b), () => InterviewCreditLedger.countDocuments({ userId: target._id }), () => userBalance(target._id)],
      [orgBody, (b: Record<string, unknown>) => orgAdjust(token, organization._id, b), () => OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id }), () => orgBalance(organization._id)],
    ] as const) {
      const first = await send(body);
      expect(first.status).toBe(200);
      const conflict = await send({ ...body, amount: 60 });
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      const reversed = await send({ ...body, amount: -6 });
      expect(reversed.status).toBe(409);
      const retry = await send(body);
      expect(retry.status).toBe(200);
      expect(retry.body.data).toMatchObject({ amount: 6, balanceAfter: 6, description: 'Original adjustment', createdAt: first.body.data.createdAt });
      expect(await ledgerCount()).toBe(1);
      expect(await balance()).toBe(6);
    }
    expect(await FinancialAdjustmentAudit.find({ action: 'user_credit_adjustment', userId: target._id }).lean()).toEqual([
      expect.objectContaining({ creditChange: 6, requestedCreditChange: 6, status: 'completed', reason: 'Original adjustment' }),
    ]);
    expect(await FinancialAdjustmentAudit.countDocuments({ action: 'organization_credit_adjustment', organizationId: organization._id })).toBe(1);
  });

  it('[TC-QA5A-ADM-021] the same key and amount with a different reason is 409 IDEMPOTENCY_KEY_CONFLICT on both routes and changes nothing (QA-BL-315 approved in QA-5B; was: replayed the original)', async () => {
    const { token } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-reason-reuse' });
    const { organization } = await createOrganization();
    const userBody = { amount: 4, reason: 'First reason text', idempotencyKey: key('reason') };
    const orgBody = { ...userBody, idempotencyKey: key('reason-org') };
    expect((await userAdjust(token, target._id, userBody)).status).toBe(200);
    expect((await orgAdjust(token, organization._id, orgBody)).status).toBe(200);
    const u = await userAdjust(token, target._id, { ...userBody, reason: 'Second reason text' });
    const o = await orgAdjust(token, organization._id, { ...orgBody, reason: 'Second reason text' });
    expect([u.status, o.status]).toEqual([409, 409]);
    expect([u.body.code, o.body.code]).toEqual(['IDEMPOTENCY_KEY_CONFLICT', 'IDEMPOTENCY_KEY_CONFLICT']);
    expect(await userBalance(target._id)).toBe(4);
    expect(await orgBalance(organization._id)).toBe(4);
    expect(await auditCount({ userIds: [target._id], organizationIds: [organization._id] })).toBe(2);
    expect(await FinancialAdjustmentAudit.countDocuments({ $or: [{ userId: target._id }, { organizationId: organization._id }], reason: 'First reason text' })).toBe(2);
  });

  it('[TC-QA5A-ADM-022] concurrent identical user adjustments apply once and leave one audit row', async () => {
    const { token } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-race' });
    const body = { amount: 3, reason: 'Concurrent retry', idempotencyKey: key('race') };
    const results = await Promise.all([0, 1, 2].map(() => userAdjust(token, target._id, body)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(results.every((r) => r.body.data.balanceAfter === 3)).toBe(true);
    expect(await InterviewCreditLedger.countDocuments({ userId: target._id })).toBe(1);
    expect(await FinancialAdjustmentAudit.find({ action: 'user_credit_adjustment', userId: target._id }).lean()).toEqual([
      expect.objectContaining({ status: 'completed', creditChange: 3, balanceAfter: 3 }),
    ]);
  });
});

describe('Audit integrity for refused requests, authorization and tenant isolation', () => {
  it('[TC-QA5A-ADM-023] refused requests leave no audit row and no ledger change: insufficient balance, unknown user or organization, archived organization, key used by another credit operation', async () => {
    const { token } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-refused' });
    const { organization } = await createOrganization();
    const { organization: archived } = await createOrganization({ status: OrganizationStatus.ARCHIVED });
    const consumeKey = key('consume');
    await interviewCreditService.addCredits({ userId: target._id.toString(), amount: 2, type: 'PACK_GRANT', idempotencyKey: consumeKey });

    const overdraw = await userAdjust(token, target._id, { amount: -3, reason: 'Too large removal', idempotencyKey: key('over') });
    expect(overdraw.status).toBe(402); // QA-BL-317 (QA-5B): was 400
    expect(overdraw.body.message).toBe('Insufficient interview credit balance');
    expect(overdraw.body.code).toBe('INSUFFICIENT_INTERVIEW_CREDITS');
    const orgOverdraw = await orgAdjust(token, organization._id, { amount: -1, reason: 'Too large removal', idempotencyKey: key('org-over') });
    expect(orgOverdraw.status).toBe(402); // organization insufficient-credits error (existing status, unchanged)
    expect(orgOverdraw.body.code).toBe('INSUFFICIENT_INTERVIEW_CREDITS'); // QA-BL-317: one shared code
    expect((await userAdjust(token, new Types.ObjectId(), { amount: 1, reason: 'Unknown user', idempotencyKey: key('ghost') })).status).toBe(404);
    expect((await orgAdjust(token, new Types.ObjectId(), { amount: 1, reason: 'Unknown org', idempotencyKey: key('ghost-org') })).status).toBe(404);
    const arch = await orgAdjust(token, archived._id, { amount: 1, reason: 'Archived org top-up', idempotencyKey: key('arch') });
    expect(arch.status).toBe(409);
    expect(arch.body.message).toBe('Organization is archived');
    const otherOp = await userAdjust(token, target._id, { amount: 1, reason: 'Key of another op', idempotencyKey: consumeKey });
    expect(otherOp.status).toBe(409);
    expect(otherOp.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    expect(await auditCount({ userIds: [target._id], organizationIds: [organization._id, archived._id] })).toBe(0);
    expect(await userBalance(target._id)).toBe(2);
    expect(await InterviewCreditLedger.countDocuments({ userId: target._id })).toBe(1);
    expect(await orgBalance(organization._id)).toBe(0);
    expect(await orgBalance(archived._id)).toBe(0);

    // A refused removal retried with the same key is refused again and still leaves no audit row; a valid adjustment is audited once.
    const k = key('after-refusal');
    expect((await userAdjust(token, target._id, { amount: -5, reason: 'Too large removal', idempotencyKey: k })).status).toBe(402); // QA-BL-317: was 400
    expect((await userAdjust(token, target._id, { amount: -5, reason: 'Too large removal', idempotencyKey: k })).status).toBe(402);
    expect(await auditCount({ userIds: [target._id] })).toBe(0);
    const applied = await userAdjust(token, target._id, { amount: -1, reason: 'Too large removal', idempotencyKey: key('valid-after') });
    expect(applied.status).toBe(200);
    expect(await auditCount({ userIds: [target._id] })).toBe(1);
  });

  it('[TC-QA5A-ADM-024] only a Super Admin may adjust or read: unauthenticated 401; individual users and organization owners/admins (even of the target organization) 403; nothing is written', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const orgAdmin = await createUserWithToken({ label: 'qa5-org-admin' });
    await addMember(organization, orgAdmin.user, OrganizationMemberRole.ADMIN);
    const recruiter = await createUserWithToken({ label: 'qa5-recruiter' });
    await addMember(organization, recruiter.user, OrganizationMemberRole.RECRUITER);
    const individual = await createUserWithToken({ label: 'qa5-individual' });
    const realOwnerToken = await tokenFor(owner);
    const body = { amount: 50, reason: 'Unauthorized attempt', idempotencyKey: key('authz') };

    expect((await userAdjust(null, individual.user._id, body)).status).toBe(401);
    expect((await orgAdjust(null, organization._id, body)).status).toBe(401);
    expect((await api().get(`${ADMIN_BASE}/users/${individual.user._id}/credits`)).status).toBe(401);
    expect((await api().get(`${ADMIN_BASE}/organizations/${organization._id}/interview-credits`)).status).toBe(401);
    for (const token of [realOwnerToken, orgAdmin.token, recruiter.token, individual.token]) {
      expect((await userAdjust(token, individual.user._id, body)).status).toBe(403);
      expect((await orgAdjust(token, organization._id, body)).status).toBe(403);
      expect((await userCredits(token, individual.user._id)).status).toBe(403);
      expect((await orgCredits(token, organization._id)).status).toBe(403);
    }
    // Self-adjustment by a non-admin is refused as well.
    expect((await userAdjust(individual.token, individual.user._id, { ...body, idempotencyKey: key('self') })).status).toBe(403);
    expect(await auditCount({ userIds: [individual.user._id, owner._id, orgAdmin.user._id, recruiter.user._id], organizationIds: [organization._id] })).toBe(0);
    expect(await userBalance(individual.user._id)).toBe(0);
    expect(await orgBalance(organization._id)).toBe(0);
  });

  it('[TC-QA5A-ADM-025] tenant isolation: adjusting organization A changes neither organization B, the owner, nor the acting admin; a user adjustment never touches an organization; audit rows and histories reference only their own target', async () => {
    const { user: admin, token } = await createSuperAdmin('qa5-iso-admin');
    const { organization: orgA, owner: ownerA } = await createOrganization({ type: OrganizationType.COMPANY });
    const { organization: orgB } = await createOrganization({ type: OrganizationType.COMPANY });
    const sharedKey = key('shared');

    expect((await orgAdjust(token, orgA._id, { amount: 30, reason: 'Org A top-up', idempotencyKey: sharedKey })).status).toBe(200);
    // QA-BL-318 (QA-5B): the organization's key cannot be reused for the owner's personal adjustment (409, nothing written).
    const reused = await userAdjust(token, ownerA._id, { amount: 2, reason: 'Owner A personal', idempotencyKey: sharedKey });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect((await userAdjust(token, ownerA._id, { amount: 2, reason: 'Owner A personal', idempotencyKey: key('owner') })).status).toBe(200);

    expect(await orgBalance(orgA._id)).toBe(30);
    expect(await orgBalance(orgB._id)).toBe(0);
    expect(await userBalance(ownerA._id)).toBe(2);
    expect(await userBalance(admin._id)).toBe(0);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: orgB._id })).toBe(0);

    const orgRows = await FinancialAdjustmentAudit.find({ organizationId: { $in: [orgA._id, orgB._id] } }).lean();
    expect(orgRows).toHaveLength(1);
    expect(orgRows[0].organizationId!.toString()).toBe(orgA._id.toString());
    const userRows = await FinancialAdjustmentAudit.find({ userId: { $in: [ownerA._id, admin._id] } }).lean();
    expect(userRows).toHaveLength(1);
    expect(userRows[0].userId!.toString()).toBe(ownerA._id.toString());
    expect(userRows[0].organizationId).toBeUndefined();

    const historyB = await orgCredits(token, orgB._id);
    expect(historyB.body.data).toMatchObject({ balance: 0, total: 0, transactions: [] });
    const ownerHistory = await userCredits(token, ownerA._id);
    expect(ownerHistory.body.data.transactions.map((t: { description: string }) => t.description)).toEqual(['Owner A personal']);
    expect(JSON.stringify(ownerHistory.body)).not.toContain('Org A top-up');
  });

  it('[TC-QA5A-ADM-026] an interrupted user adjustment (pending audit row) is listed by the reconciliation report with whether the ledger change was applied', async () => {
    const { user: admin } = await createSuperAdmin();
    const target = await createUser({ label: 'qa5-pending' });
    const k = key('pending');
    await beginFinancialAdjustment({
      action: 'user_credit_adjustment',
      auditKey: `${target._id}:${k}`,
      actorUserId: admin._id,
      userId: target._id,
      reason: 'Interrupted adjustment',
      metadata: { ledgerIdempotencyKey: k },
      requestedCreditChange: 5,
    });
    const report = await buildFinancialReconciliationReport({ now: new Date(Date.now() + FINANCIAL_AUDIT_PENDING_STALE_MS + 60_000) });
    const items = (report as unknown as { items: { pendingFinancialAudits: Array<Record<string, unknown>> } }).items.pendingFinancialAudits;
    expect(items).toEqual([expect.objectContaining({ action: 'user_credit_adjustment', userId: target._id.toString(), ledgerIdempotencyKey: k, requestedCreditChange: 5, ledgerChangeApplied: false })]);
  });
});
