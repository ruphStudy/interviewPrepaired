/**
 * Unit tests for BillingSettlementService's organization (B2B) settlement
 * path (PR-B2B-BILL). Covers: granting organization interview credits with
 * a stable per-order idempotency key, duplicate-settlement (webhook replay)
 * safety via the same CAS this service already uses for B2C, and the
 * fail-closed default case for an unrecognized buyerType.
 */

jest.mock('../../models/PaymentOrder.model', () => ({
  __esModule: true,
  PaymentOrder: { findOneAndUpdate: jest.fn(), findById: jest.fn(), updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }) },
}));
jest.mock('../UserSubscriptionService', () => ({
  __esModule: true,
  userSubscriptionService: { changePlan: jest.fn(), getSubscriptionDetails: jest.fn() },
}));
jest.mock('../InterviewCreditService', () => ({
  __esModule: true,
  interviewCreditService: { addCredits: jest.fn(), getBalance: jest.fn().mockResolvedValue(0) },
}));
jest.mock('../CreditPackService', () => ({
  __esModule: true,
  creditPackService: { getPackByCode: jest.fn() },
}));
jest.mock('../OrganizationInterviewCreditService', () => ({
  __esModule: true,
  organizationInterviewCreditService: { grantCredits: jest.fn(), getBalance: jest.fn().mockResolvedValue(500) },
}));
jest.mock('../OrganizationSubscriptionService', () => ({
  __esModule: true,
  organizationSubscriptionService: { activateFromPayment: jest.fn(), getCurrentSubscription: jest.fn().mockResolvedValue(null) },
}));

import { PaymentOrder } from '../../models/PaymentOrder.model';
import { organizationInterviewCreditService } from '../OrganizationInterviewCreditService';
import { organizationSubscriptionService } from '../OrganizationSubscriptionService';
import { userSubscriptionService } from '../UserSubscriptionService';
import { interviewCreditService } from '../InterviewCreditService';
import { billingSettlementService } from '../BillingSettlementService';

const mockFindOneAndUpdate = PaymentOrder.findOneAndUpdate as jest.Mock;
const mockFindById = PaymentOrder.findById as jest.Mock;
const mockGrantCredits = organizationInterviewCreditService.grantCredits as jest.Mock;
const mockActivateFromPayment = organizationSubscriptionService.activateFromPayment as jest.Mock;
const mockChangePlan = userSubscriptionService.changePlan as jest.Mock;
const mockAddCredits = interviewCreditService.addCredits as jest.Mock;

function orgCreditOrder(overrides: Partial<Record<string, any>> = {}) {
  return {
    _id: 'order1',
    userId: 'user1',
    buyerType: 'organization',
    organizationId: 'org1',
    purchaseType: 'organization_credit_pack',
    planCode: 'STARTER',
    status: 'paid',
    providerPaymentId: 'pay_1',
    metadata: { creditsGranted: 100 },
    ...overrides,
  };
}

describe('BillingSettlementService — organization (B2B) settlement', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGrantCredits.mockResolvedValue(undefined);
    (organizationInterviewCreditService.getBalance as jest.Mock).mockResolvedValue(500);
  });

  it('grants organization interview credits with a stable per-order idempotency key', async () => {
    mockFindOneAndUpdate.mockResolvedValue(orgCreditOrder());

    const result = await billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'verify' });

    expect(mockGrantCredits).toHaveBeenCalledTimes(1);
    expect(mockGrantCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org1',
        amount: 100,
        referenceType: 'payment',
        idempotencyKey: 'org-credit-grant:order1',
      })
    );
    expect(result.organizationId).toBe('org1');
    expect(result.credits.balance).toBe(500);

    // Never touches B2C entitlement paths for an organization order.
    expect(mockChangePlan).not.toHaveBeenCalled();
    expect(mockAddCredits).not.toHaveBeenCalled();
  });

  it('[TC-QA5A-EMP-065] QA-BL-284: the organization credit ledger line names the plan from the catalog, never the internal code', async () => {
    mockFindOneAndUpdate.mockResolvedValue(orgCreditOrder({ planCode: 'STARTER' }));
    await billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'verify' });
    expect(mockGrantCredits).toHaveBeenCalledWith(expect.objectContaining({ description: '100 interview credit(s) — Starter plan' }));

    mockGrantCredits.mockClear();
    mockFindOneAndUpdate.mockResolvedValue(orgCreditOrder({ planCode: 'LEGACY_X' }));
    await billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'verify' });
    const description = mockGrantCredits.mock.calls[0][0].description as string;
    expect(description).toBe('100 interview credit(s) — credit plan');
    expect(description).not.toContain('LEGACY_X');
  });

  it('activates a company subscription for an organization_subscription order', async () => {
    mockFindOneAndUpdate.mockResolvedValue(
      orgCreditOrder({ purchaseType: 'organization_subscription', planCode: 'COMPANY_STARTER', metadata: undefined })
    );
    mockActivateFromPayment.mockResolvedValue(undefined);

    await billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'verify' });

    expect(mockActivateFromPayment).toHaveBeenCalledWith('org1', 'COMPANY_STARTER', 'pay_1', 'order1');
    expect(mockGrantCredits).not.toHaveBeenCalled();
  });

  it('never double-grants when settlement is invoked twice for the same order (duplicate webhook safety)', async () => {
    // First call wins the CAS and grants.
    mockFindOneAndUpdate.mockResolvedValueOnce(orgCreditOrder());
    await billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'webhook' });
    expect(mockGrantCredits).toHaveBeenCalledTimes(1);

    // Second call (replay) loses the CAS — order is already 'paid'.
    mockFindOneAndUpdate.mockResolvedValueOnce(null);
    mockFindById.mockResolvedValueOnce(orgCreditOrder());
    await billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'webhook' });

    // Still exactly one grant across both calls.
    expect(mockGrantCredits).toHaveBeenCalledTimes(1);
  });

  it('fails closed for an unrecognized buyerType — never falls through to any grant path', async () => {
    mockFindOneAndUpdate.mockResolvedValue(orgCreditOrder({ buyerType: 'bogus' }));

    // The payment stays recorded as paid, but the failed grant is no longer swallowed (QA-BL-048 audit):
    // the order's fulfillment is recorded as failed for retry and the caller gets a retryable error.
    await expect(
      billingSettlementService.settleSuccessfulPayment('order1', { providerPaymentId: 'pay_1', source: 'verify' })
    ).rejects.toMatchObject({ statusCode: 503, code: 'PAYMENT_FULFILLMENT_PENDING' });
    expect(PaymentOrder.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'order1', fulfillmentStatus: 'in_progress' }),
      { $set: expect.objectContaining({ fulfillmentStatus: 'failed' }) }
    );

    expect(mockGrantCredits).not.toHaveBeenCalled();
    expect(mockActivateFromPayment).not.toHaveBeenCalled();
    expect(mockChangePlan).not.toHaveBeenCalled();
    expect(mockAddCredits).not.toHaveBeenCalled();
  });
});
