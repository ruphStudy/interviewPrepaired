/**
 * Unit tests for OrganizationBillingCheckoutService (PR-B2B-BILL-2/3).
 * Every mongoose model / collaborating service is mocked — these are pure
 * business-logic tests, never touching a real database (this codebase has
 * no mongodb-memory-server dependency; see other __tests__ files for the
 * same convention).
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/PaymentOrder.model', () => ({
  __esModule: true,
  // findOneAndUpdate/findById back the atomic provider-order claim (QA-BL-060); the default implementation applies
  // the update's $set to an order that is in the expected state.
  PaymentOrder: { findOne: jest.fn(), create: jest.fn(), findOneAndUpdate: jest.fn(), findById: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('../OrganizationSubscriptionService', () => ({
  __esModule: true,
  organizationSubscriptionService: { getCurrentSubscription: jest.fn() },
}));
jest.mock('../../payments', () => ({
  __esModule: true,
  getPaymentProvider: jest.fn(),
}));

import Organization from '../../models/Organization.model';
import { PaymentOrder } from '../../models/PaymentOrder.model';
import { organizationSubscriptionService } from '../OrganizationSubscriptionService';
import { getPaymentProvider } from '../../payments';
import { organizationBillingCheckoutService } from '../OrganizationBillingCheckoutService';
import { BillingErrorCode } from '../../constants/billing';

const mockOrganizationFindById = Organization.findById as jest.Mock;
const mockPaymentOrderFindOne = PaymentOrder.findOne as jest.Mock;
const mockPaymentOrderCreate = PaymentOrder.create as jest.Mock;
// Minimal in-memory stand-in for the claim/store updates on the single order a test creates.
let claimStore: Record<string, any> | null = null;
(PaymentOrder.findOneAndUpdate as jest.Mock).mockImplementation(async (_filter: unknown, update: { $set?: Record<string, unknown>; $unset?: Record<string, unknown> }) => {
  if (!claimStore) return null;
  Object.assign(claimStore, update.$set ?? {});
  for (const key of Object.keys(update.$unset ?? {})) delete claimStore[key];
  return claimStore;
});
(PaymentOrder.findById as jest.Mock).mockImplementation(async () => claimStore);
const mockGetCurrentSubscription = organizationSubscriptionService.getCurrentSubscription as jest.Mock;
const mockGetPaymentProvider = getPaymentProvider as jest.Mock;

function fakeOrg(overrides: Partial<{ type: string; status: string }> = {}) {
  return { _id: 'org1', type: overrides.type ?? 'institute', status: overrides.status ?? 'active' };
}

describe('OrganizationBillingCheckoutService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('createCreditsCheckout', () => {
    it('rejects a purchase for an archived organization', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ status: 'archived' }));

      await expect(
        organizationBillingCheckoutService.createCreditsCheckout('org1', 'user1', 'STARTER', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_ARCHIVED });

      expect(mockPaymentOrderCreate).not.toHaveBeenCalled();
    });

    it('rejects a suspended organization the same way as archived', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ status: 'suspended' }));

      await expect(
        organizationBillingCheckoutService.createCreditsCheckout('org1', 'user1', 'STARTER', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_ARCHIVED });
    });

    it('rejects credit checkout for a company organization (institute-only)', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'company' }));

      await expect(
        organizationBillingCheckoutService.createCreditsCheckout('org1', 'user1', 'STARTER', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_BILLING_NOT_ALLOWED });
    });

    it('rejects the ENTERPRISE plan — custom volume/pricing can never be self-service checkout', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'institute' }));

      await expect(
        organizationBillingCheckoutService.createCreditsCheckout('org1', 'user1', 'ENTERPRISE', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_CREDIT_PLAN_INVALID });

      expect(mockPaymentOrderCreate).not.toHaveBeenCalled();
    });

    it('rejects an unknown plan code', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'institute' }));

      await expect(
        organizationBillingCheckoutService.createCreditsCheckout('org1', 'user1', 'NOT_A_REAL_PLAN', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_CREDIT_PLAN_INVALID });
    });

    it('derives amountPaise strictly from the server-side plan catalog — never from client input', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'institute' }));
      mockPaymentOrderFindOne.mockResolvedValue(null);

      let createdArgs: any;
      mockPaymentOrderCreate.mockImplementation(async (args: any) => {
        createdArgs = args;
        claimStore = {
          ...args,
          _id: 'order1',
          save: jest.fn().mockResolvedValue(undefined),
        };
        return claimStore;
      });
      mockGetPaymentProvider.mockReturnValue({
        publicKeyId: 'key_test',
        createOrder: jest.fn().mockResolvedValue({ id: 'provider_order_1' }),
      });

      const payload = await organizationBillingCheckoutService.createCreditsCheckout(
        'org1',
        'user1',
        'STARTER',
        'idem-key-12345678'
      );

      // STARTER = priceINR 2999 -> 299900 paise (constants/institutePlan.ts) —
      // the checkout method signature accepts only planCode + idempotencyKey,
      // so there is structurally no way for a caller to influence this.
      expect(createdArgs.amountPaise).toBe(299900);
      expect(createdArgs.buyerType).toBe('organization');
      expect(createdArgs.organizationId).toBe('org1');
      expect(createdArgs.userId).toBe('user1');
      expect(payload.amountPaise).toBe(299900);
      expect(payload.organizationId).toBe('org1');
    });
  });

  describe('createSubscriptionCheckout', () => {
    it('rejects subscription checkout for an institute organization (company-only)', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'institute' }));

      await expect(
        organizationBillingCheckoutService.createSubscriptionCheckout('org1', 'user1', 'COMPANY_STARTER', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_BILLING_NOT_ALLOWED });
    });

    it('rejects the COMPANY_ENTERPRISE plan — custom, contact-sales only', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'company' }));

      await expect(
        organizationBillingCheckoutService.createSubscriptionCheckout('org1', 'user1', 'COMPANY_ENTERPRISE', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_PLAN_INVALID });
    });

    it('rejects checkout when the organization already has this exact plan active', async () => {
      mockOrganizationFindById.mockResolvedValue(fakeOrg({ type: 'company' }));
      mockGetCurrentSubscription.mockResolvedValue({ planCode: 'COMPANY_STARTER', status: 'active', cancelAtPeriodEnd: false });

      await expect(
        organizationBillingCheckoutService.createSubscriptionCheckout('org1', 'user1', 'COMPANY_STARTER', 'idem-key-12345678')
      ).rejects.toMatchObject({ code: BillingErrorCode.ORGANIZATION_SUBSCRIPTION_ALREADY_ACTIVE });
    });
  });
});
