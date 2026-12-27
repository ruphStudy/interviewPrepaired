import { Response, NextFunction } from 'express';
import { OrganizationAuthRequest } from '../middleware/organizationAccess';
import { instituteInterviewCreditService } from '../services/InstituteInterviewCreditService';
import { ApiError } from '../utils/ApiError';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';
import { Types } from 'mongoose';
import { beginFinancialAdjustment, completeFinancialAdjustment, abandonFinancialAdjustment } from '../models/FinancialAdjustmentAudit.model';
import { OrganizationInterviewCreditLedger } from '../models/OrganizationInterviewCreditLedger.model';
import { getInstitutePlan } from '../constants/institutePlan';
import { BillingErrorCode } from '../constants/billing';

/** Credits a valid grant request asks for (plan credits or a positive whole amount); undefined when the service will refuse it. */
function requestedGrantAmount(planCode: unknown, amount: unknown): number | undefined {
  if (planCode && (amount === undefined || amount === null)) {
    const credits = getInstitutePlan(String(planCode))?.interviewCredits;
    return typeof credits === 'number' && credits > 0 ? credits : undefined;
  }
  if (!planCode && typeof amount === 'number' && Number.isInteger(amount) && amount > 0) return amount;
  return undefined;
}

/** Runs behind `requireOrganizationPermission(...)` (see organization.routes.ts) — `req.organizationContext` is always present by the time these run. */
export class InstituteInterviewCreditController {
  /** GET /api/v1/organizations/:organizationId/interview-credits */
  public getCreditSummary = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = req.organizationContext;
    if (!context) {
      throw new ApiError(500, 'Organization context missing');
    }

    const summary = await instituteInterviewCreditService.getCreditSummary(context.organizationId, context.role);
    res.status(200).json(successResponse('Interview credit summary retrieved successfully', summary));
  });

  /** GET /api/v1/organizations/:organizationId/interview-credits/ledger */
  public getLedger = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = req.organizationContext;
    if (!context) {
      throw new ApiError(500, 'Organization context missing');
    }

    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);

    const result = await instituteInterviewCreditService.getLedger(context.organizationId, context.role, { page, limit });
    res.status(200).json(successResponse('Interview credit ledger retrieved successfully', result));
  });

  /** POST /api/v1/organizations/:organizationId/interview-credits/grant */
  public grantCredits = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = req.organizationContext;
    if (!context) {
      throw new ApiError(500, 'Organization context missing');
    }

    const { planCode, amount, idempotencyKey } = req.body;
    // QA-BL-435: validated (5-300 characters, trimmed) by the route; recorded on the ledger row and the audit row.
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    const organizationId = context.organizationId;
    const action = 'organization_credit_grant' as const;
    // QA-BL-134: keyed by the grant's idempotency key (the org ledger key), so the row can exist before the ledger change.
    const auditKey = `${organizationId}:grant:${String(idempotencyKey).slice(0, 200)}`;
    const auditRow = {
      action,
      auditKey,
      actorUserId: new Types.ObjectId(String(req.user!._id)),
      organizationId: new Types.ObjectId(organizationId),
      reason,
      metadata: { planCode, membershipId: context.member._id.toString(), idempotencyKey: String(idempotencyKey).slice(0, 200) },
    };
    const keyReused = () =>
      new ApiError(409, 'This idempotency key was already used for a different credit grant', undefined, BillingErrorCode.IDEMPOTENCY_KEY_CONFLICT);

    // Phase 2D (QA-BL-018 policy) + QA-BL-134: every manual organization credit grant is audited — a pending row is
    // written before the ledger change (when the requested amount is known; an invalid request is refused by the
    // service below) and finalized with the change actually applied. A retry completes it and writes nothing new.
    const requested = requestedGrantAmount(planCode, amount);
    if (requested !== undefined) {
      const stored = await beginFinancialAdjustment({ ...auditRow, requestedCreditChange: requested });
      // QA-BL-435: like the admin adjust routes (QA-BL-315), a key reused with a different reason is a different grant.
      if ((stored.requestedCreditChange ?? stored.creditChange) !== requested || (stored.reason && stored.reason !== reason)) throw keyReused();
    }

    let transaction;
    try {
      transaction = await instituteInterviewCreditService.grantCredits(
        organizationId,
        context.role,
        context.member._id.toString(),
        { planCode, amount, idempotencyKey, reason }
      );
    } catch (error) {
      // No ledger row for the key: no credit moved, so the pending intent is withdrawn.
      const written = typeof idempotencyKey === 'string' && idempotencyKey
        ? await OrganizationInterviewCreditLedger.exists({ organizationId, idempotencyKey })
        : null;
      if (!written) await abandonFinancialAdjustment(action, auditKey);
      throw error;
    }

    await completeFinancialAdjustment({
      ...auditRow,
      creditChange: transaction.amount,
      balanceAfter: transaction.balanceAfter,
      reason,
    });
    // A reused key returns the earlier grant: refuse it when it is not the grant this request asked for.
    if (requested !== undefined && transaction.amount !== requested) throw keyReused();

    res.status(200).json(successResponse('Interview credits granted successfully', { transaction }));
  });
}

export default new InstituteInterviewCreditController();
