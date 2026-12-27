/**
 * QA Phase 2, group A: Super Admin enterprise contracts and manual payments for organizations over real HTTP.
 * /api/v1/admin/organizations/:organizationId/contracts[...] and /manual-payments. Activation must grant the
 * contract's credits exactly once (organization credit ledger) and activate the subscription from the contract.
 */
import { api } from '../helpers/app';
import { createOrganization, authHeader } from '../helpers/factories';
import { OrganizationContract } from '../../../src/models/OrganizationContract.model';
import { OrganizationManualPayment } from '../../../src/models/OrganizationManualPayment.model';
import { OrganizationInterviewCreditLedger } from '../../../src/models/OrganizationInterviewCreditLedger.model';
import { OrganizationSubscription } from '../../../src/models/OrganizationSubscription.model';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { OrganizationType } from '../../../src/constants/organization';
import { ADMIN_BASE, createSuperAdmin, oid } from './fixtures';
import { Types } from 'mongoose';

const contracts = (orgId: unknown) => `${ADMIN_BASE}/organizations/${String(orgId)}/contracts`;
const payments = (orgId: unknown) => `${ADMIN_BASE}/organizations/${String(orgId)}/manual-payments`;

describe('Contract creation, listing and detail', () => {
  it('[TC-ADM-CON-001] a contract is created as draft with a generated code and the admin recorded, and reads back identically', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const body = {
      startDate: '2027-01-01T00:00:00.000Z',
      endDate: '2027-12-31T00:00:00.000Z',
      billingModel: 'annual',
      planCode: 'COMPANY_GROWTH',
      contractValueInrPaise: 12000000,
      creditAllowance: 50,
      renewalTerms: 'Renews annually unless cancelled 30 days prior.',
      externalReference: 'PO-QA-001',
    };
    const res = await api().post(contracts(organization._id)).set(authHeader(token)).send(body);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      organizationId: organization._id.toString(),
      status: 'draft',
      billingModel: 'annual',
      planCode: 'COMPANY_GROWTH',
      contractValueInrPaise: 12000000,
      creditAllowance: 50,
      externalReference: 'PO-QA-001',
      createdByAdminUserId: admin._id.toString(),
      startDate: body.startDate,
      endDate: body.endDate,
    });
    expect(res.body.data.contractCode).toMatch(/^CONTRACT-[0-9A-F]{12}$/);

    const detail = await api().get(`${contracts(organization._id)}/${res.body.data.id}`).set(authHeader(token));
    expect(detail.status).toBe(200);
    expect(detail.body.data).toEqual(res.body.data);
    // Creating a contract grants nothing until it is activated.
    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(0);
    expect(await OrganizationSubscription.countDocuments({ organizationId: organization._id })).toBe(0);
  });

  it.each([
    ['end before start', { startDate: '2027-06-01', endDate: '2027-01-01', billingModel: 'annual' }, 'endDate must be after startDate'],
    ['missing start date', { billingModel: 'annual' }, 'startDate must be a valid date'],
    ['unknown billing model', { startDate: '2027-01-01', billingModel: 'weekly' }, 'Invalid billingModel'],
    ['negative credits', { startDate: '2027-01-01', billingModel: 'prepaid', creditAllowance: -5 }, 'creditAllowance'],
    ['negative value', { startDate: '2027-01-01', billingModel: 'prepaid', contractValueInrPaise: -1 }, 'contractValueInrPaise'],
  ])('[TC-ADM-CON-002] an invalid contract (%s) is a 400 and nothing is stored', async (_label, body, message) => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const res = await api().post(contracts(organization._id)).set(authHeader(token)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await OrganizationContract.countDocuments({ organizationId: organization._id })).toBe(0);
  });

  it('[TC-ADM-CON-003] the list is scoped to the organization, newest first, and paged; another organization\'s contract is 404 here', async () => {
    const { token } = await createSuperAdmin();
    const { organization: a } = await createOrganization();
    const { organization: b } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ids: string[] = [];
    for (const ref of ['A-1', 'A-2', 'A-3']) {
      const r = await api().post(contracts(a._id)).set(authHeader(token)).send({ startDate: '2027-01-01', billingModel: 'custom', externalReference: ref });
      ids.push(r.body.data.id);
      await OrganizationContract.collection.updateOne({ _id: new Types.ObjectId(r.body.data.id) }, { $set: { createdAt: new Date(Date.now() + ids.length * 60_000) } });
    }
    const bContract = await api().post(contracts(b._id)).set(authHeader(token)).send({ startDate: '2027-01-01', billingModel: 'monthly' });

    const list = await api().get(`${contracts(a._id)}?limit=2`).set(authHeader(token));
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({ page: 1, limit: 2, total: 3 });
    expect(list.body.data.contracts.map((c: { externalReference: string }) => c.externalReference)).toEqual(['A-3', 'A-2']);
    const p2 = await api().get(`${contracts(a._id)}?limit=2&page=2`).set(authHeader(token));
    expect(p2.body.data.contracts.map((c: { id: string }) => c.id)).toEqual([ids[0]]);

    const cross = await api().get(`${contracts(a._id)}/${bContract.body.data.id}`).set(authHeader(token));
    expect(cross.status).toBe(404);
    const crossActivate = await api().post(`${contracts(a._id)}/${bContract.body.data.id}/activate`).set(authHeader(token));
    expect(crossActivate.status).toBe(404);
    expect((await OrganizationContract.findById(bContract.body.data.id))!.status).toBe('draft');

    expect((await api().get(`${contracts(a._id)}?limit=0`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${contracts(a._id)}/not-an-id`).set(authHeader(token))).status).toBe(400);
  });
});

describe('Contract activation, expiry and cancellation', () => {
  it('[TC-ADM-CON-004] activation grants the credit allowance once and activates the plan from the contract period; a repeat is 409 CONTRACT_ALREADY_ACTIVE', async () => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const created = await api()
      .post(contracts(organization._id))
      .set(authHeader(token))
      .send({ startDate: '2026-01-01T00:00:00.000Z', endDate: '2027-01-01T00:00:00.000Z', billingModel: 'annual', planCode: 'COMPANY_PRO', creditAllowance: 25 });
    const id = created.body.data.id;

    const res = await api().post(`${contracts(organization._id)}/${id}/activate`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('active');
    expect(res.body.data.activatedAt).toBeTruthy();

    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(25);
    const grants = await OrganizationInterviewCreditLedger.find({ organizationId: organization._id });
    expect(grants.map((g) => [g.type, g.amount, g.referenceType, g.referenceId])).toEqual([['GRANT', 25, 'contract', id]]);
    const sub = await OrganizationSubscription.findOne({ organizationId: organization._id });
    expect(sub).toMatchObject({ planCode: 'COMPANY_PRO', status: 'active', source: 'contract', externalReference: id, autoRenew: false });
    expect(sub!.currentPeriodStart.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(sub!.currentPeriodEnd!.toISOString()).toBe('2027-01-01T00:00:00.000Z');

    const again = await api().post(`${contracts(organization._id)}/${id}/activate`).set(authHeader(token));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('CONTRACT_ALREADY_ACTIVE');
    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(25);
  });

  it('[TC-ADM-CON-005] simultaneous activations grant the credits exactly once', async () => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const created = await api().post(contracts(organization._id)).set(authHeader(token)).send({ startDate: '2026-01-01', billingModel: 'prepaid', creditAllowance: 10 });
    const id = created.body.data.id;
    const results = await Promise.all([0, 1, 2].map(() => api().post(`${contracts(organization._id)}/${id}/activate`).set(authHeader(token))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(10);
    expect(await OrganizationInterviewCreditLedger.countDocuments({ organizationId: organization._id })).toBe(1);
  });

  it('[TC-ADM-CON-006] expire and cancel record their timestamps and are idempotent; an expired contract can no longer be activated', async () => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const mk = async () => (await api().post(contracts(organization._id)).set(authHeader(token)).send({ startDate: '2026-01-01', billingModel: 'monthly' })).body.data.id;
    const toExpire = await mk();
    const toCancel = await mk();
    await api().post(`${contracts(organization._id)}/${toExpire}/activate`).set(authHeader(token));

    const e1 = await api().post(`${contracts(organization._id)}/${toExpire}/expire`).set(authHeader(token));
    expect(e1.status).toBe(200);
    expect(e1.body.data.status).toBe('expired');
    const expiredAt = e1.body.data.expiredAt;
    const e2 = await api().post(`${contracts(organization._id)}/${toExpire}/expire`).set(authHeader(token));
    expect(e2.body.data.expiredAt).toBe(expiredAt);
    const reactivate = await api().post(`${contracts(organization._id)}/${toExpire}/activate`).set(authHeader(token));
    expect(reactivate.status).toBe(409);
    expect(reactivate.body.message).toBe('Only a draft contract can be activated (current status: expired)');

    const c1 = await api().post(`${contracts(organization._id)}/${toCancel}/cancel`).set(authHeader(token));
    expect(c1.status).toBe(200);
    expect(c1.body.data.status).toBe('cancelled');
    const c2 = await api().post(`${contracts(organization._id)}/${toCancel}/cancel`).set(authHeader(token));
    expect(c2.body.data.cancelledAt).toBe(c1.body.data.cancelledAt);
    expect((await api().post(`${contracts(organization._id)}/${toCancel}/activate`).set(authHeader(token))).status).toBe(409);

    // Contracts are never deleted, only status-flipped.
    expect(await OrganizationContract.countDocuments({ organizationId: organization._id })).toBe(2);
    expect((await api().post(`${contracts(organization._id)}/${oid()}/expire`).set(authHeader(token))).status).toBe(404);
  });
});

describe('Manual payments', () => {
  it('[TC-ADM-CON-007] a manual payment is recorded in INR against the organization (optionally a contract), listed newest first and paged', async () => {
    const { user: admin, token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const contract = await api().post(contracts(organization._id)).set(authHeader(token)).send({ startDate: '2026-01-01', billingModel: 'custom' });
    const first = await api()
      .post(payments(organization._id))
      .set(authHeader(token))
      .send({ method: 'bank_transfer', amountPaise: 500000, paymentDate: '2026-02-01', referenceNote: 'NEFT QA-1', contractId: contract.body.data.id, notes: 'First tranche' });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({
      organizationId: organization._id.toString(),
      method: 'bank_transfer',
      amountPaise: 500000,
      currency: 'INR',
      source: 'manual',
      contractId: contract.body.data.id,
      recordedByAdminUserId: admin._id.toString(),
      referenceNote: 'NEFT QA-1',
    });
    const second = await api().post(payments(organization._id)).set(authHeader(token)).send({ method: 'invoice', amountPaise: 250000, paymentDate: '2026-03-01' });
    await OrganizationManualPayment.collection.updateOne({ _id: new Types.ObjectId(second.body.data.id) }, { $set: { createdAt: new Date(Date.now() + 60_000) } });

    const list = await api().get(`${payments(organization._id)}?limit=1`).set(authHeader(token));
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({ page: 1, limit: 1, total: 2 });
    expect(list.body.data.payments[0]).toMatchObject({ method: 'invoice', amountPaise: 250000 });
    const stored = await OrganizationManualPayment.find({ organizationId: organization._id });
    expect(stored.reduce((s, p) => s + p.amountPaise, 0)).toBe(750000);
    // Recording a payment never grants credits by itself.
    expect(await organizationInterviewCreditService.getBalance(organization._id.toString())).toBe(0);
  });

  it.each([
    ['unknown method', { method: 'cash', amountPaise: 100, paymentDate: '2026-01-01' }, 'Invalid method'],
    ['zero amount', { method: 'offline', amountPaise: 0, paymentDate: '2026-01-01' }, 'amountPaise must be a positive integer'],
    ['fractional amount', { method: 'offline', amountPaise: 10.5, paymentDate: '2026-01-01' }, 'amountPaise must be a positive integer'],
    ['missing date', { method: 'offline', amountPaise: 100 }, 'paymentDate must be a valid date'],
    ['malformed contract id', { method: 'offline', amountPaise: 100, paymentDate: '2026-01-01', contractId: 'x' }, 'Invalid contract ID'],
  ])('[TC-ADM-CON-008] an invalid manual payment (%s) is a 400 and nothing is stored', async (_label, body, message) => {
    const { token } = await createSuperAdmin();
    const { organization } = await createOrganization();
    const res = await api().post(payments(organization._id)).set(authHeader(token)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await OrganizationManualPayment.countDocuments({ organizationId: organization._id })).toBe(0);
  });
});
