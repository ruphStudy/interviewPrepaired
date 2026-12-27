import { Response } from 'express';
import { catchAsync } from '../utils/catchAsync';
import { successResponse } from '../utils/ApiResponse';
import { subscriptionPlanService } from '../services/SubscriptionPlanService';
import { userSubscriptionService } from '../services/UserSubscriptionService';
import { interviewCreditService } from '../services/InterviewCreditService';
import { AuthRequest } from '../middleware/auth';
import { resolvePlanDisplayNames } from '../services/planDisplayName';

export const getActivePlans = catchAsync(async (_req: AuthRequest, res: Response) => {
  const plans = await subscriptionPlanService.getActivePlans();

  const data = plans.map((plan) => ({
    code: plan.code,
    name: plan.name,
    description: plan.description,
    priceInrPaise: plan.priceInrPaise,
    priceInr: plan.priceInrPaise / 100,
    billingInterval: plan.billingInterval,
    includedInterviews: plan.includedInterviews,
    features: plan.features,
  }));

  res.status(200).json(successResponse('Subscription plans retrieved successfully', data));
});

export const getMySubscription = catchAsync(async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  // QA-BL-114: read the balance AFTER the subscription details, which may
  // create the FREE subscription and grant its starter credit on first call.
  const { plan, subscription } = await userSubscriptionService.getSubscriptionDetails(userId);
  const balance = await interviewCreditService.getBalance(userId);
  // QA-BL-284: name the scheduled plan from the catalog (absent for an unknown code; nothing invented).
  const pendingPlanName = subscription.pendingPlanCode
    ? (await resolvePlanDisplayNames({ planCodes: [subscription.pendingPlanCode] })).planNames.get(subscription.pendingPlanCode)
    : undefined;

  res.status(200).json(
    successResponse('Current subscription retrieved successfully', {
      plan: {
        code: plan.code,
        name: plan.name,
        priceInrPaise: plan.priceInrPaise,
        priceInr: plan.priceInrPaise / 100,
        billingInterval: plan.billingInterval,
        includedInterviews: plan.includedInterviews,
        features: plan.features,
      },
      subscription: {
        status: subscription.status,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        startedAt: subscription.startedAt,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        cancelledAt: subscription.cancelledAt,
        autoRenew: subscription.autoRenew,
        source: subscription.source,
        pendingPlanCode: subscription.pendingPlanCode,
        pendingPlanName,
        pendingPlanEffectiveAt: subscription.pendingPlanEffectiveAt,
      },
      credits: {
        balance,
      },
    })
  );
});

export const getMyCredits = catchAsync(async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;

  const [balance, ledgerPage] = await Promise.all([
    interviewCreditService.getBalance(userId),
    interviewCreditService.getLedger(userId, { page: 1, limit: 20 }),
  ]);

  res.status(200).json(
    successResponse('Credit balance retrieved successfully', {
      balance,
      recentTransactions: ledgerPage.transactions.map((tx) => ({
        type: tx.type,
        amount: tx.amount,
        balanceAfter: tx.balanceAfter,
        description: tx.description,
        createdAt: tx.createdAt,
      })),
    })
  );
});

export const getMyCreditHistory = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;

  const ledgerPage = await interviewCreditService.getLedger(req.user!.id, { page, limit });

  res.status(200).json(
    successResponse('Credit history retrieved successfully', {
      transactions: ledgerPage.transactions.map((tx) => ({
        type: tx.type,
        amount: tx.amount,
        balanceAfter: tx.balanceAfter,
        description: tx.description,
        createdAt: tx.createdAt,
      })),
      page: ledgerPage.page,
      limit: ledgerPage.limit,
      total: ledgerPage.total,
    })
  );
});

export const cancelMySubscription = catchAsync(async (req: AuthRequest, res: Response) => {
  const cancelAtPeriodEnd = req.body?.cancelAtPeriodEnd === true;

  const subscription = await userSubscriptionService.cancelSubscription(req.user!.id, cancelAtPeriodEnd);

  if (!subscription) {
    res.status(200).json(successResponse('No active subscription to cancel'));
    return;
  }

  res.status(200).json(
    successResponse('Subscription cancelled successfully', {
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      autoRenew: subscription.autoRenew,
      cancelledAt: subscription.cancelledAt,
      currentPeriodEnd: subscription.currentPeriodEnd,
    })
  );
});

/** POST /subscription/me/cancel-at-period-end — authenticated user only, no userId accepted from the client. */
export const cancelMySubscriptionAtPeriodEnd = catchAsync(async (req: AuthRequest, res: Response) => {
  const subscription = await userSubscriptionService.cancelSubscription(req.user!.id, true);

  if (!subscription) {
    res.status(200).json(successResponse('No active subscription to cancel'));
    return;
  }

  res.status(200).json(
    successResponse('Subscription will not renew after the current period', {
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      autoRenew: subscription.autoRenew,
      currentPeriodEnd: subscription.currentPeriodEnd,
    })
  );
});

/** POST /subscription/me/resume-renewal — authenticated user only, no userId accepted from the client. */
export const resumeMySubscriptionRenewal = catchAsync(async (req: AuthRequest, res: Response) => {
  const subscription = await userSubscriptionService.resumeRenewal(req.user!.id);

  res.status(200).json(
    successResponse('Subscription renewal resumed', {
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      autoRenew: subscription.autoRenew,
      currentPeriodEnd: subscription.currentPeriodEnd,
    })
  );
});
