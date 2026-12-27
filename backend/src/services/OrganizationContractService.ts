import crypto from 'crypto';
import { Types } from 'mongoose';
import {
  OrganizationContract,
  IOrganizationContract,
  OrganizationContractBillingModel,
} from '../models/OrganizationContract.model';
import { OrganizationManualPayment, IOrganizationManualPayment, OrganizationManualPaymentMethod } from '../models/OrganizationManualPayment.model';
import { organizationInterviewCreditService } from './OrganizationInterviewCreditService';
import { organizationSubscriptionService } from './OrganizationSubscriptionService';
import { ApiError } from '../utils/ApiError';
import { BillingErrorCode, FULFILLMENT_LEASE_MS } from '../constants/billing';
import Organization from '../models/Organization.model';
import { getCompanyPlan } from '../constants/organizationBillingPlan';
import { getInstitutePlan } from '../constants/institutePlan';
import { systemCreditGrantMetadata } from '../constants/creditGrantAudit';

interface CreateContractInput {
  organizationId: string;
  startDate: Date;
  endDate?: Date;
  billingModel: OrganizationContractBillingModel;
  planCode?: string;
  contractValueInrPaise?: number;
  creditAllowance?: number;
  renewalTerms?: string;
  externalReference?: string;
  createdByAdminUserId: string;
}

interface RecordManualPaymentInput {
  organizationId: string;
  method: OrganizationManualPaymentMethod;
  amountPaise: number;
  referenceNote?: string;
  paymentDate: Date;
  recordedByAdminUserId: string;
  contractId?: string;
  notes?: string;
}

function generateContractCode(): string {
  return `CONTRACT-${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Global-admin-only enterprise contract lifecycle (PR-B2B-BILL-5). A
 * contract is never a self-service purchase — it exists entirely outside
 * the checkout/verify/webhook path, and its own credit grant / subscription
 * activation reuses the exact same underlying primitives
 * (organizationInterviewCreditService.grantCredits,
 * organizationSubscriptionService.activateFromContract) so there is still
 * only ONE way credits/subscriptions ever get created — never a duplicated
 * mechanism. Contracts/manual-payments are never hard-deleted, only
 * status-flipped, preserving financial history permanently.
 */
class OrganizationContractService {
  async createContract(input: CreateContractInput): Promise<IOrganizationContract> {
    if (input.endDate && input.endDate <= input.startDate) {
      throw new ApiError(400, 'endDate must be after startDate');
    }
    await assertOrganizationExists(input.organizationId);
    // QA-BL-071: a contract can only carry a plan from the organization plan catalogue.
    if (input.planCode !== undefined && !isOrganizationPlanCode(input.planCode)) {
      throw new ApiError(400, `Plan "${input.planCode}" is not an organization plan`, undefined, BillingErrorCode.ORGANIZATION_PLAN_INVALID);
    }

    let contractCode = generateContractCode();
    // Vanishingly unlikely collision — retry with a fresh code rather than fail.
    for (let attempt = 0; attempt < 3; attempt++) {
      const exists = await OrganizationContract.findOne({ contractCode });
      if (!exists) break;
      contractCode = generateContractCode();
    }

    return OrganizationContract.create({
      organizationId: input.organizationId,
      contractCode,
      status: 'draft',
      startDate: input.startDate,
      endDate: input.endDate,
      billingModel: input.billingModel,
      planCode: input.planCode,
      contractValueInrPaise: input.contractValueInrPaise,
      creditAllowance: input.creditAllowance,
      renewalTerms: input.renewalTerms,
      externalReference: input.externalReference,
      createdByAdminUserId: input.createdByAdminUserId,
    });
  }

  async listContracts(organizationId: string, options: { page?: number; limit?: number } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const page = Math.max(options.page ?? 1, 1);
    const [contracts, total] = await Promise.all([
      OrganizationContract.find({ organizationId })
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      OrganizationContract.countDocuments({ organizationId }),
    ]);
    return { contracts, page, limit, total };
  }

  async getContract(organizationId: string, contractId: string): Promise<IOrganizationContract> {
    const contract = await OrganizationContract.findOne({ _id: contractId, organizationId });
    if (!contract) {
      throw new ApiError(404, 'Contract not found');
    }
    return contract;
  }

  /** The organization's current active contract, if any — read-only, used by billing status/UI endpoints. */
  async getActiveContract(organizationId: string): Promise<IOrganizationContract | null> {
    return OrganizationContract.findOne({ organizationId, status: 'active' }).sort({ createdAt: -1 });
  }

  /**
   * Only draft -> active is allowed. The caller that wins the atomic
   * draft->active transition grants the contract's entitlements; a concurrent
   * duplicate is told the contract is already active (409) and grants nothing.
   *
   * QA-BL-118: the grant is tracked by activationStatus. If it fails or the
   * process dies mid-grant, the contract stays active with activationStatus
   * 'failed' (or a stale 'in_progress') and calling activate again resumes the
   * grant — claimed by exactly one caller — instead of being refused forever.
   * Every grant is idempotent per contract (credit key
   * `contract-activate:<id>`, subscription keyed by the contract), so a resume
   * never grants twice. A completed activation stays 409 CONTRACT_ALREADY_ACTIVE.
   */
  async activateContract(organizationId: string, contractId: string, triggeredByUserId?: string): Promise<IOrganizationContract> {
    const contract = await this.getContract(organizationId, contractId);
    const now = new Date();

    let claimed: IOrganizationContract | null = null;
    if (contract.status === 'draft') {
      // Atomic CAS: only the caller that wins this exact draft->active
      // transition proceeds to grant credits/activate a subscription.
      claimed = await OrganizationContract.findOneAndUpdate(
        { _id: contractId, organizationId, status: 'draft' },
        { $set: { status: 'active', activatedAt: now, activationStatus: 'in_progress', activationClaimedAt: now }, $inc: { activationAttempts: 1 } },
        { new: true }
      );
    } else if (contract.status !== 'active') {
      throw new ApiError(409, `Only a draft contract can be activated (current status: ${contract.status})`);
    }

    if (!claimed) {
      // Already active: resume an interrupted grant, if there is one.
      claimed = await OrganizationContract.findOneAndUpdate(
        {
          _id: contractId,
          organizationId,
          status: 'active',
          $or: [
            { activationStatus: 'failed' },
            { activationStatus: 'in_progress', activationClaimedAt: { $lt: new Date(now.getTime() - FULFILLMENT_LEASE_MS) } },
          ],
        },
        { $set: { activationStatus: 'in_progress', activationClaimedAt: now }, $inc: { activationAttempts: 1 } },
        { new: true }
      );
      if (!claimed) {
        const current = await OrganizationContract.findOne({ _id: contractId, organizationId }, 'activationStatus');
        throw new ApiError(
          409,
          current?.activationStatus === 'in_progress' ? 'This contract is being activated — retry shortly' : 'This contract is already active',
          undefined,
          BillingErrorCode.CONTRACT_ALREADY_ACTIVE
        );
      }
    }

    const contractIdStr = (claimed._id as Types.ObjectId).toString();
    const claimedAt = claimed.activationClaimedAt;

    try {
      if (claimed.creditAllowance && claimed.creditAllowance > 0) {
        await organizationInterviewCreditService.grantCredits({
          organizationId,
          amount: claimed.creditAllowance,
          referenceType: 'contract',
          referenceId: contractIdStr,
          idempotencyKey: `contract-activate:${contractIdStr}`,
          description: 'Enterprise contract activation',
          // QA-BL-441: system actor, source, transaction reference and reason on the (exactly-once) ledger row.
          metadata: systemCreditGrantMetadata({
            actor: 'contract_activation',
            grantSource: 'organization_contract',
            referenceType: 'contract',
            referenceId: contractIdStr,
            reason: `Enterprise contract activation: ${claimed.creditAllowance} interview credit(s) for contract ${contractIdStr}`,
            triggeredByUserId,
          }),
        });
      }

      if (claimed.planCode) {
        await organizationSubscriptionService.activateFromContract(
          organizationId,
          claimed.planCode,
          { start: claimed.startDate, end: claimed.endDate },
          contractIdStr
        );
      }
    } catch (error) {
      const message = String((error as Error)?.message || error).slice(0, 500);
      await OrganizationContract.updateOne(
        { _id: claimed._id, activationStatus: 'in_progress', activationClaimedAt: claimedAt },
        { $set: { activationStatus: 'failed', activationError: message } }
      );
      console.error('[OrganizationContractService] Contract entitlement grant failed — activation can be retried', { contractId: contractIdStr, error: message });
      throw new ApiError(
        503,
        'The contract is active but its entitlements could not be granted yet. Retry the activation; nothing will be granted twice.',
        undefined,
        BillingErrorCode.CONTRACT_ACTIVATION_INCOMPLETE
      );
    }

    const completed = await OrganizationContract.findOneAndUpdate(
      { _id: claimed._id, activationStatus: 'in_progress', activationClaimedAt: claimedAt },
      { $set: { activationStatus: 'completed' }, $unset: { activationError: 1 } },
      { new: true }
    );
    return completed ?? claimed;
  }

  async expireContract(organizationId: string, contractId: string): Promise<IOrganizationContract> {
    const contract = await this.getContract(organizationId, contractId);
    if (contract.status === 'expired') {
      return contract;
    }
    // QA-BL-102: only an active contract can run out; a draft never started
    // and a cancelled contract keeps its cancellation on record.
    if (contract.status !== 'active') {
      throw new ApiError(409, `Only an active contract can be expired (current status: ${contract.status})`);
    }
    contract.status = 'expired';
    contract.expiredAt = new Date();
    await contract.save();
    return contract;
  }

  async cancelContract(organizationId: string, contractId: string): Promise<IOrganizationContract> {
    const contract = await this.getContract(organizationId, contractId);
    if (contract.status === 'cancelled') {
      return contract;
    }
    contract.status = 'cancelled';
    contract.cancelledAt = new Date();
    await contract.save();
    return contract;
  }

  async recordManualPayment(input: RecordManualPaymentInput): Promise<IOrganizationManualPayment> {
    if (!Number.isInteger(input.amountPaise) || input.amountPaise <= 0) {
      throw new ApiError(400, 'amountPaise must be a positive integer');
    }
    await assertOrganizationExists(input.organizationId);
    // QA-BL-079: a manual payment may only reference this organization's own contract.
    if (input.contractId && !(await OrganizationContract.exists({ _id: input.contractId, organizationId: input.organizationId }))) {
      throw new ApiError(400, 'contractId does not belong to this organization');
    }
    return OrganizationManualPayment.create({
      organizationId: input.organizationId,
      method: input.method,
      amountPaise: input.amountPaise,
      currency: 'INR',
      referenceNote: input.referenceNote,
      paymentDate: input.paymentDate,
      recordedByAdminUserId: input.recordedByAdminUserId,
      source: 'manual',
      contractId: input.contractId,
      notes: input.notes,
    });
  }

  async listManualPayments(organizationId: string, options: { page?: number; limit?: number } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const page = Math.max(options.page ?? 1, 1);
    const [payments, total] = await Promise.all([
      OrganizationManualPayment.find({ organizationId })
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      OrganizationManualPayment.countDocuments({ organizationId }),
    ]);
    return { payments, page, limit, total };
  }
}

export const organizationContractService = new OrganizationContractService();

/** QA-BL-081: contracts and manual payments are only recorded against an existing organization. */
async function assertOrganizationExists(organizationId: string): Promise<void> {
  if (!Types.ObjectId.isValid(organizationId) || !(await Organization.exists({ _id: organizationId }))) {
    throw new ApiError(404, 'Organization not found');
  }
}

/** A plan code from the organization plan catalogue (company or institute plans). */
export function isOrganizationPlanCode(code: string): boolean {
  return Boolean(getCompanyPlan(code) || getInstitutePlan(code));
}
