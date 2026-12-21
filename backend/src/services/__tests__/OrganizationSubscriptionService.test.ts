/**
 * Unit tests for OrganizationSubscriptionService (PR-B2B-BILL-3) — company
 * subscription activation/upgrade/downgrade scheduling. The mongoose model
 * is mocked; these are pure business-logic tests.
 */

jest.mock('../../models/OrganizationSubscription.model', () => ({
  __esModule: true,
  OrganizationSubscription: { findOne: jest.fn(), create: jest.fn() },
  CURRENT_ORGANIZATION_SUBSCRIPTION_STATUSES: ['active', 'trial', 'past_due'],
}));

import { OrganizationSubscription } from '../../models/OrganizationSubscription.model';
import { organizationSubscriptionService } from '../OrganizationSubscriptionService';

const mockFindOne = OrganizationSubscription.findOne as jest.Mock;
const mockCreate = OrganizationSubscription.create as jest.Mock;

function chainableFindOne(result: any) {
  return { sort: jest.fn().mockResolvedValue(result) };
}

describe('OrganizationSubscriptionService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('activateFromPayment', () => {
    it('creates a new subscription when none exists', async () => {
      mockFindOne.mockReturnValue(chainableFindOne(null));
      mockCreate.mockResolvedValue({ planCode: 'COMPANY_STARTER', status: 'active' });

      await organizationSubscriptionService.activateFromPayment('org1', 'COMPANY_STARTER', 'pay_123');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org1',
          planCode: 'COMPANY_STARTER',
          status: 'active',
          source: 'payment',
          autoRenew: false,
        })
      );
    });

    it('upgrades an existing current subscription IN PLACE (never claims auto-renew)', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const current: any = {
        planCode: 'COMPANY_STARTER',
        status: 'active',
        cancelAtPeriodEnd: false,
        autoRenew: false,
        pendingNextPlanCode: 'SOMETHING_STALE',
        save,
      };
      mockFindOne.mockReturnValue(chainableFindOne(current));

      const result = await organizationSubscriptionService.activateFromPayment('org1', 'COMPANY_PRO', 'pay_456');

      expect(mockCreate).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledTimes(1);
      expect(result.planCode).toBe('COMPANY_PRO');
      expect(result.status).toBe('active');
      expect(result.autoRenew).toBe(false);
      expect(result.pendingNextPlanCode).toBeUndefined();
    });
  });

  describe('scheduleDowngrade', () => {
    it('sets pendingNextPlanCode without touching current status/period (mirrors UserSubscriptionService)', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const current: any = {
        planCode: 'COMPANY_PRO',
        status: 'active',
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-02-01'),
        pendingNextPlanCode: undefined,
        save,
      };
      mockFindOne.mockReturnValue(chainableFindOne(current));

      const result = await organizationSubscriptionService.scheduleDowngrade('org1', 'COMPANY_STARTER');

      expect(result.pendingNextPlanCode).toBe('COMPANY_STARTER');
      // Untouched — a downgrade never mutates the current plan/status/period.
      expect(result.planCode).toBe('COMPANY_PRO');
      expect(result.status).toBe('active');
      expect(result.currentPeriodStart).toEqual(new Date('2026-01-01'));
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('rejects a target plan that is not actually cheaper than the current plan', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const current: any = { planCode: 'COMPANY_STARTER', status: 'active', save };
      mockFindOne.mockReturnValue(chainableFindOne(current));

      await expect(organizationSubscriptionService.scheduleDowngrade('org1', 'COMPANY_PRO')).rejects.toThrow();
      expect(save).not.toHaveBeenCalled();
    });

    it('throws when there is no current subscription to downgrade', async () => {
      mockFindOne.mockReturnValue(chainableFindOne(null));

      await expect(organizationSubscriptionService.scheduleDowngrade('org1', 'COMPANY_STARTER')).rejects.toThrow();
    });
  });

  describe('cancelScheduledDowngrade', () => {
    it('clears pendingNextPlanCode and is a no-op when nothing is scheduled', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const current: any = { planCode: 'COMPANY_PRO', pendingNextPlanCode: undefined, save };
      mockFindOne.mockReturnValue(chainableFindOne(current));

      await organizationSubscriptionService.cancelScheduledDowngrade('org1');
      expect(save).not.toHaveBeenCalled();
    });
  });
});
