/**
 * Unit tests for OrganizationContractService (PR-B2B-BILL-5) — enterprise
 * contract activation idempotency is the critical invariant here: a second
 * activate call on an already-active contract must throw
 * CONTRACT_ALREADY_ACTIVE and must NEVER double-grant credits/subscription.
 */

jest.mock('../../models/OrganizationContract.model', () => ({
  __esModule: true,
  OrganizationContract: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), create: jest.fn() },
}));
jest.mock('../../models/OrganizationManualPayment.model', () => ({
  __esModule: true,
  OrganizationManualPayment: { create: jest.fn(), find: jest.fn(), countDocuments: jest.fn() },
}));
jest.mock('../OrganizationInterviewCreditService', () => ({
  __esModule: true,
  organizationInterviewCreditService: { grantCredits: jest.fn() },
}));
jest.mock('../OrganizationSubscriptionService', () => ({
  __esModule: true,
  organizationSubscriptionService: { activateFromContract: jest.fn() },
}));

import { OrganizationContract } from '../../models/OrganizationContract.model';
import { organizationInterviewCreditService } from '../OrganizationInterviewCreditService';
import { organizationSubscriptionService } from '../OrganizationSubscriptionService';
import { organizationContractService } from '../OrganizationContractService';
import { BillingErrorCode } from '../../constants/billing';

const mockFindOne = OrganizationContract.findOne as jest.Mock;
const mockFindOneAndUpdate = OrganizationContract.findOneAndUpdate as jest.Mock;
const mockGrantCredits = organizationInterviewCreditService.grantCredits as jest.Mock;
const mockActivateFromContract = organizationSubscriptionService.activateFromContract as jest.Mock;

function draftContract(overrides: Partial<Record<string, any>> = {}) {
  return {
    _id: 'contract1',
    organizationId: 'org1',
    status: 'draft',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2027-01-01'),
    creditAllowance: 500,
    planCode: undefined,
    ...overrides,
  };
}

describe('OrganizationContractService.activateContract', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('grants the configured credit allowance exactly once on first activation', async () => {
    mockFindOne.mockResolvedValue(draftContract());
    mockFindOneAndUpdate.mockResolvedValue({ ...draftContract(), status: 'active' });
    mockGrantCredits.mockResolvedValue(undefined);

    const result = await organizationContractService.activateContract('org1', 'contract1');

    expect(result.status).toBe('active');
    expect(mockGrantCredits).toHaveBeenCalledTimes(1);
    expect(mockGrantCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org1',
        amount: 500,
        referenceType: 'contract',
        idempotencyKey: 'contract-activate:contract1',
      })
    );
  });

  it('creates/updates a subscription when the contract has a planCode', async () => {
    mockFindOne.mockResolvedValue(draftContract({ planCode: 'COMPANY_GROWTH', creditAllowance: undefined }));
    mockFindOneAndUpdate.mockResolvedValue({ ...draftContract({ planCode: 'COMPANY_GROWTH', creditAllowance: undefined }), status: 'active' });

    await organizationContractService.activateContract('org1', 'contract1');

    expect(mockGrantCredits).not.toHaveBeenCalled();
    expect(mockActivateFromContract).toHaveBeenCalledTimes(1);
    expect(mockActivateFromContract).toHaveBeenCalledWith('org1', 'COMPANY_GROWTH', expect.any(Object), 'contract1');
  });

  it('rejects activating an already-active contract and never re-grants credits', async () => {
    mockFindOne.mockResolvedValue(draftContract({ status: 'active' }));
    mockFindOneAndUpdate.mockResolvedValue(null); // nothing to resume (QA-BL-118)

    await expect(organizationContractService.activateContract('org1', 'contract1')).rejects.toMatchObject({
      code: BillingErrorCode.CONTRACT_ALREADY_ACTIVE,
    });

    // Phase 2C (QA-BL-118): the only write attempted is the conditional resume of a
    // failed/interrupted grant, which matches nothing for a completed activation.
    expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(mockFindOneAndUpdate.mock.calls[0][0]).toMatchObject({ status: 'active', $or: expect.any(Array) });
    expect(mockGrantCredits).not.toHaveBeenCalled();
  });

  it('fails closed when a concurrent activation already won the draft->active CAS', async () => {
    mockFindOne.mockResolvedValue(draftContract());
    mockFindOneAndUpdate.mockResolvedValue(null); // lost the race

    await expect(organizationContractService.activateContract('org1', 'contract1')).rejects.toMatchObject({
      code: BillingErrorCode.CONTRACT_ALREADY_ACTIVE,
    });

    expect(mockGrantCredits).not.toHaveBeenCalled();
  });
});
