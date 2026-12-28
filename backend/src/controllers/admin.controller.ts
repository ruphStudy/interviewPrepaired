import { Response } from 'express';
import { User } from '../models/user.model';
import { Interview } from '../models/interview.model';
import { InterviewStatus } from '../constants/interview';
import { ApiError } from '../utils/ApiError';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';
import { AuthRequest } from '../middleware/auth';
import {
  getInterviewUsage,
  getUserUsage,
  getGlobalUsage,
  UsageDateRange,
} from '../services/AIUsageService';
import { userSubscriptionService } from '../services/UserSubscriptionService';
import { interviewCreditService } from '../services/InterviewCreditService';
import { billingAdminService } from '../services/BillingAdminService';
import { emailDeliveryAdminService } from '../services/EmailDeliveryAdminService';
import { storageDiagnosticsService } from '../services/StorageDiagnosticsService';
import { accountDeletionService } from '../services/AccountDeletionService';
import { PrivacyActionAudit } from '../models/PrivacyActionAudit.model';
import { getEventTypeCountsSince, getInterviewPathSummary } from '../services/InterviewConversationAnalyticsService';
import { platformAdminGuardService } from '../services/PlatformAdminGuardService';
import { authSessionService } from '../services/AuthSessionService';
import { emailVerificationService } from '../services/EmailVerificationService';
import { escapeRegExp } from '../utils/escapeRegExp';
import { interviewAudioService } from '../services/InterviewAudioService';

/** Shared by the three usage endpoints — malformed from/to must fail clearly rather than silently produce a wrong range. */
function parseUsageDateRange(query: Record<string, unknown>): UsageDateRange {
  const range: UsageDateRange = {};
  if (query.from !== undefined) {
    const from = new Date(String(query.from));
    if (isNaN(from.getTime())) throw new ApiError(400, 'Invalid "from" date');
    range.from = from;
  }
  if (query.to !== undefined) {
    const to = new Date(String(query.to));
    if (isNaN(to.getTime())) throw new ApiError(400, 'Invalid "to" date');
    range.to = to;
  }
  return range;
}

/**
 * Admin Dashboard Statistics
 * GET /api/admin/dashboard
 */
export const getDashboardStats = catchAsync(
  async (_req: AuthRequest, res: Response) => {
    // Total users
    const totalUsers = await User.countDocuments();
    const activeUsers = await User.countDocuments({ isActive: true });
    
    // Total interviews
    const totalInterviews = await Interview.countDocuments();
    const completedInterviews = await Interview.countDocuments({ status: InterviewStatus.COMPLETED });
    const evaluatedInterviews = await Interview.countDocuments({ status: InterviewStatus.EVALUATED });
    
    // Average score across all interviews
    const scoreAggregation = await Interview.aggregate([
      { $match: { 'finalReport.averageOverallScore': { $exists: true } } },
      {
        $group: {
          _id: null,
          averageScore: { $avg: '$finalReport.averageOverallScore' },
        },
      },
    ]);
    
    const averageScore = scoreAggregation.length > 0 
      ? parseFloat(scoreAggregation[0].averageScore.toFixed(2)) 
      : 0;
    
    // Most popular topics
    const topicAggregation = await Interview.aggregate([
      {
        $group: {
          _id: '$topic',
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 5 },
    ]);
    
    // Recent interviews
    const recentInterviews = await Interview.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .populate('userId', 'name email')
      .lean();
    
    res.status(200).json(
      successResponse('Dashboard statistics retrieved successfully', {
        stats: {
          totalUsers,
          activeUsers,
          totalInterviews,
          completedInterviews,
          evaluatedInterviews,
          averageScore,
        },
        topicStats: topicAggregation.map((t) => ({
          topic: t._id,
          count: t.count,
        })),
        recentInterviews: recentInterviews.map((interview: any) => ({
          id: interview._id.toString(),
          topic: interview.topic,
          difficulty: interview.difficulty,
          status: interview.status,
          userName: interview.userId?.name || 'Unknown',
          userEmail: interview.userId?.email || 'Unknown',
          createdAt: interview.createdAt,
        })),
      })
    );
  }
);

/**
 * Get All Users (with pagination and search)
 * GET /api/admin/users
 */
export const getAllUsers = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = parseInt(req.query.page as string) || 1;
  const limit = parseInt(req.query.limit as string) || 10;
  const search = req.query.search as string;
  const role = req.query.role as string;
  
  const query: any = {};
  
  if (search) {
    // QA-BL-078: literal, case-insensitive match — raw input must never be compiled as a pattern.
    const literal = new RegExp(escapeRegExp(search), 'i');
    query.$or = [{ name: literal }, { email: literal }];
  }
  
  if (role && ['user', 'admin'].includes(role)) {
    query.role = role;
  }
  
  const total = await User.countDocuments(query);
  const users = await User.find(query)
    .select('-password')
    .sort({ createdAt: -1, _id: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();
  
  res.status(200).json(
    successResponse('Users retrieved successfully', {
      users,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    })
  );
});

/**
 * Get User by ID
 * GET /api/admin/users/:id
 */
export const getUserById = catchAsync(async (req: AuthRequest, res: Response) => {
  const user = await User.findById(req.params.id).select('-password');
  
  if (!user) {
    throw new ApiError(404, 'User not found');
  }
  
  // Get user's interview statistics
  const interviewStats = await Interview.aggregate([
    { $match: { userId: user._id } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        completed: {
          $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] },
        },
        evaluated: {
          $sum: { $cond: [{ $eq: ['$status', 'evaluated'] }, 1, 0] },
        },
        averageScore: { $avg: '$finalReport.averageOverallScore' },
      },
    },
  ]);
  
  const stats = interviewStats.length > 0 ? interviewStats[0] : {
    total: 0,
    completed: 0,
    evaluated: 0,
    averageScore: 0,
  };
  
  res.status(200).json(
    successResponse('User retrieved successfully', {
      user,
      interviewStats: stats,
    })
  );
});

/**
 * Update User
 * PUT /api/admin/users/:id
 */
export const updateUser = catchAsync(async (req: AuthRequest, res: Response) => {
  const { name, email, role, isActive } = req.body;

  // QA-BL-371: an email change must never leave the NEW address marked verified. Mirrors PUT /users/:id and
  // PUT /auth/profile: the address is normalized (trim + lower case, as the schema stores it); only a real change
  // resets verification and sends a fresh challenge to the new address. Same address in other case/whitespace
  // is not a change. Outstanding reset/set-up links are bound to the old address (QA-BL-351), so they can no
  // longer verify the account.
  const nextEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;
  let emailChanged = false;
  if (nextEmail !== undefined) {
    const current = await User.findById(req.params.id).select('email');
    if (!current) {
      throw new ApiError(404, 'User not found');
    }
    emailChanged = nextEmail !== current.email;
  }
  const verificationReset = emailChanged
    ? {
        isVerified: false,
        emailVerificationCodeAttempts: 0,
        $unset: {
          emailVerifiedAt: 1,
          emailVerificationTokenHash: 1,
          emailVerificationExpire: 1,
          emailVerificationCodeHash: 1,
          emailVerificationCodeExpire: 1,
        },
      }
    : {};

  const apply = () =>
    User.findByIdAndUpdate(
      req.params.id,
      {
        name,
        email: nextEmail,
        role,
        isActive,
        updatedAt: new Date(),
        ...verificationReset,
      },
      { new: true, runValidators: true }
    ).select('-password');

  // QA-BL-055: a demotion or deactivation can never remove the last active Super Admin.
  const removesAdminAccess = role === 'user' || isActive === false;
  const user = removesAdminAccess ? await platformAdminGuardService.runAdminRemoval(req.params.id, apply) : await apply();
  
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  // QA-BL-300: deactivation revokes every session/token issued before it, so a later reactivation restores nothing.
  if (isActive !== undefined && user.isActive === false) {
    await authSessionService.revokeForAccountDeactivation(user._id.toString(), req.user!.id);
  }

  // QA-BL-371: fresh verification challenge to the new address (same service and template as the other paths).
  if (emailChanged) {
    await emailVerificationService.sendVerificationEmail(user);
    user.emailVerificationTokenHash = undefined;
    user.emailVerificationCodeHash = undefined;
  }

  res.status(200).json(successResponse('User updated successfully', user));
});

/**
 * Delete User (privacy-safe — PR-PRIVACY admin lifecycle)
 * DELETE /api/admin/users/:id
 *
 * Never hard-deletes the User row. Routes through the same
 * AccountDeletionService lifecycle as self-service deletion: revokes every
 * session, anonymizes PII in place, clears reset/verification tokens, queues
 * the existing OperationalJob-based interview cleanup + email suppression,
 * and records a PrivacyActionAudit row with the acting admin as actor
 * (distinct from the subject). Financial/audit records are never touched.
 * requestDeletionByAdmin itself rejects an admin attempting to delete their
 * own currently-authenticated account through this route.
 */
export const deleteUser = catchAsync(async (req: AuthRequest, res: Response) => {
  await accountDeletionService.requestDeletionByAdmin(req.params.id, req.user!.id);

  res.status(202).json(
    successResponse('User account deletion is processing. Access has been revoked and personal data cleanup is queued.')
  );
});

/**
 * Get All Interviews (Admin view)
 * GET /api/admin/interviews
 */
export const getAllInterviews = catchAsync(
  async (req: AuthRequest, res: Response) => {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const status = req.query.status as string;
    const topic = req.query.topic as string;
    
    const query: any = {};
    
    if (status) {
      query.status = status;
    }
    
    if (topic) {
      query.topic = new RegExp(escapeRegExp(topic), 'i'); // QA-BL-078
    }
    
    const total = await Interview.countDocuments(query);
    const interviews = await Interview.find(query)
      .populate('userId', 'name email')
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    
    res.status(200).json(
      successResponse('Interviews retrieved successfully', {
        interviews: interviews.map((interview: any) => ({
          id: interview._id.toString(),
          topic: interview.topic,
          difficulty: interview.difficulty,
          status: interview.status,
          totalQuestions: interview.totalQuestions,
          currentQuestion: interview.currentQuestion,
          overallScore: interview.finalReport?.averageOverallScore || 0,
          userName: interview.userId?.name || 'Unknown',
          userEmail: interview.userId?.email || 'Unknown',
          createdAt: interview.createdAt,
        })),
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      })
    );
  }
);

/**
 * Delete Interview (Admin)
 * DELETE /api/admin/interviews/:id
 */
export const deleteInterview = catchAsync(
  async (req: AuthRequest, res: Response) => {
    const interview = await Interview.findByIdAndDelete(req.params.id);
    
    if (!interview) {
      throw new ApiError(404, 'Interview not found');
    }
    
    res.status(200).json(successResponse('Interview deleted successfully'));
  }
);

/**
 * Get Analytics Data
 * GET /api/admin/analytics
 */
export const getAnalytics = catchAsync(async (_req: AuthRequest, res: Response) => {
  // Interviews over time (last 30 days)
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  
  const interviewTrend = await Interview.aggregate([
    { $match: { createdAt: { $gte: thirtyDaysAgo } } },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
        },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  
  // Score distribution
  const scoreDistribution = await Interview.aggregate([
    { $match: { 'finalReport.averageOverallScore': { $exists: true } } },
    {
      $bucket: {
        groupBy: '$finalReport.averageOverallScore',
        // QA-BL-103: $bucket boundaries are upper-exclusive, so the top bucket (_id 8, labelled 8-10) must extend just
        // past 10 for a perfect score to be counted in it rather than in "Other".
        boundaries: [0, 2, 4, 6, 8, 10.000001],
        default: 'Other',
        output: {
          count: { $sum: 1 },
        },
      },
    },
  ]);
  
  // Average scores by difficulty
  const scoresByDifficulty = await Interview.aggregate([
    { $match: { 'finalReport.averageOverallScore': { $exists: true } } },
    {
      $group: {
        _id: '$difficulty',
        averageScore: { $avg: '$finalReport.averageOverallScore' },
        count: { $sum: 1 },
      },
    },
  ]);
  
  res.status(200).json(
    successResponse('Analytics data retrieved successfully', {
      interviewTrend,
      scoreDistribution,
      scoresByDifficulty,
    })
  );
});

/**
 * Get AI usage/cost for one interview
 * GET /api/admin/usage/interview/:interviewId
 */
export const getInterviewAIUsage = catchAsync(async (req: AuthRequest, res: Response) => {
  const { interviewId } = req.params;
  const usage = await getInterviewUsage(interviewId);
  if (!usage) {
    throw new ApiError(404, 'Interview not found');
  }
  res.status(200).json(successResponse('Interview AI usage retrieved successfully', usage));
});

/**
 * Get AI usage/cost aggregated across one user's interviews
 * GET /api/admin/usage/user/:userId?from=&to=
 */
export const getUserAIUsage = catchAsync(async (req: AuthRequest, res: Response) => {
  const { userId } = req.params;
  const range = parseUsageDateRange(req.query as Record<string, unknown>);
  const usage = await getUserUsage(userId, range);
  if (!usage) {
    throw new ApiError(400, 'Invalid user ID');
  }
  res.status(200).json(successResponse('User AI usage retrieved successfully', usage));
});

/**
 * Get AI usage/cost aggregated across all interviews
 * GET /api/admin/usage?from=&to=
 */
export const getGlobalAIUsage = catchAsync(async (req: AuthRequest, res: Response) => {
  const range = parseUsageDateRange(req.query as Record<string, unknown>);
  const usage = await getGlobalUsage(range);
  // Interview Experience 2.0 — additive, read-only: interviewer TTS usage and ESTIMATED cost.
  const tts = await interviewAudioService.getUsageSummary(range);
  res.status(200).json(successResponse('Global AI usage retrieved successfully', { ...usage, tts }));
});

// ============================================================================
// Phase 13 (13A/13B) — read-only interview-conversation analytics. Purely
// observational data (InterviewConversationEvent), admin-gated by the SAME
// `protect, authorize('admin')` guard admin.routes.ts already applies to
// every route in this file — never a candidate-facing endpoint.
// ============================================================================

/**
 * Aggregate event-type counts across ALL interviews in the last N days.
 * GET /api/admin/conversation-analytics/event-counts?days=7
 */
export const getConversationEventCountsAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const days = req.query.days !== undefined ? parseInt(req.query.days as string, 10) : 7;
  const counts = await getEventTypeCountsSince(Number.isFinite(days) && days > 0 ? days : 7);
  res.status(200).json(successResponse('Conversation event counts retrieved successfully', { days, counts }));
});

/**
 * Compact, derived-on-demand interview-path summary for ONE interview.
 * GET /api/admin/conversation-analytics/interviews/:interviewId
 */
export const getInterviewPathSummaryAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { interviewId } = req.params;
  const summary = await getInterviewPathSummary(interviewId);
  if (!summary) {
    throw new ApiError(400, 'Invalid interview ID');
  }
  res.status(200).json(successResponse('Interview path summary retrieved successfully', summary));
});

// ============================================================================
// User Subscription / Interview Credit Admin Controls
// ============================================================================

/**
 * Get a user's current subscription, plan, and credit balance.
 * GET /api/admin/users/:userId/subscription
 */
export const getUserSubscriptionAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { userId } = req.params;

  const user = await User.findById(userId).select('name email');
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  // Lazily backfills a FREE subscription/credit for a legacy user with none.
  const { plan, subscription } = await userSubscriptionService.getSubscriptionDetails(userId);
  const balance = await interviewCreditService.getBalance(userId);

  res.status(200).json(
    successResponse('User subscription retrieved successfully', {
      user: {
        id: String(user._id),
        name: user.name,
        email: user.email,
      },
      plan: {
        code: plan.code,
        name: plan.name,
        priceInrPaise: plan.priceInrPaise,
        billingInterval: plan.billingInterval,
        includedInterviews: plan.includedInterviews,
      },
      subscription: {
        status: subscription.status,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        startedAt: subscription.startedAt,
        cancelledAt: subscription.cancelledAt,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        source: subscription.source,
      },
      credits: { balance },
    })
  );
});

/**
 * Manually assign/change a user's plan (admin operation — no payment verification).
 * POST /api/admin/users/:userId/subscription/plan
 */
export const changeUserPlanAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { userId } = req.params;
  const { planCode } = req.body;

  const userExists = await User.exists({ _id: userId });
  if (!userExists) {
    throw new ApiError(404, 'User not found');
  }

  // Plan-credit grant behavior lives entirely inside UserSubscriptionService/
  // InterviewCreditService — not duplicated here.
  const subscription = await userSubscriptionService.changePlan(userId, planCode, 'admin');
  const balance = await interviewCreditService.getBalance(userId);

  res.status(200).json(
    successResponse('User plan updated successfully', {
      subscription: {
        planCode: subscription.planCode,
        status: subscription.status,
        currentPeriodStart: subscription.currentPeriodStart,
        currentPeriodEnd: subscription.currentPeriodEnd,
        startedAt: subscription.startedAt,
        source: subscription.source,
      },
      credits: { balance },
    })
  );
});

/**
 * Manually add or remove interview credits for a user.
 * POST /api/admin/users/:userId/credits/adjust
 */
export const adjustUserCreditsAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { amount, reason, idempotencyKey } = req.body;
  // QA-BL-295/296 (QA-5): audited like the organization adjustment, with the same validation and key rules.
  const transaction = await billingAdminService.adjustUserCredits(req.params.userId, req.user!.id, {
    amount: Number(amount),
    reason,
    idempotencyKey: String(idempotencyKey),
  });
  res.status(200).json(successResponse('Credit adjustment applied successfully', transaction));
});

/**
 * Get a user's credit balance + paginated transaction history (with the acting
 * Super Admin of each adjustment, QA-BL-295).
 * GET /api/admin/users/:userId/credits?page=&limit=
 */
export const getUserCreditsAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
  const result = await billingAdminService.getUserCredits(req.params.userId, { page, limit });
  res.status(200).json(successResponse('User credit history retrieved successfully', result));
});

/**
 * Cancel a user's current subscription (admin operation — no refund).
 * POST /api/admin/users/:userId/subscription/cancel
 */
export const cancelUserSubscriptionAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { userId } = req.params;

  const userExists = await User.exists({ _id: userId });
  if (!userExists) {
    throw new ApiError(404, 'User not found');
  }

  const cancelAtPeriodEnd = req.body?.cancelAtPeriodEnd === true;
  const subscription = await userSubscriptionService.cancelSubscription(userId, cancelAtPeriodEnd, 'admin');

  if (!subscription) {
    res.status(200).json(successResponse('No active subscription to cancel'));
    return;
  }

  res.status(200).json(
    successResponse('User subscription cancelled successfully', {
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      cancelledAt: subscription.cancelledAt,
      currentPeriodEnd: subscription.currentPeriodEnd,
    })
  );
});

/**
 * Minimal admin-safe billing order visibility (PR-BILL-8) — no secrets, no
 * raw webhook payload. Reuses the same admin RBAC as every other admin
 * route.
 */
export const listPaymentOrdersAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
  const userId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;

  const result = await billingAdminService.listOrders({ userId, status, page, limit });
  res.status(200).json(successResponse('Payment orders retrieved successfully', result));
});

export const getPaymentOrderAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const order = await billingAdminService.getOrder(req.params.orderId);
  res.status(200).json(successResponse('Payment order retrieved successfully', order));
});

/** Read-only — queries the provider's own record for comparison; never auto-alters local entitlement/status. */
export const reconcilePaymentOrderAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const result = await billingAdminService.reconcileOrder(req.params.orderId);
  res.status(200).json(successResponse('Reconciliation retrieved successfully', result));
});

/** Admin-only refund action — the provider refund must succeed before anything local is marked final. */
export const refundPaymentOrderAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { amountPaise, reason } = req.body;
  const order = await billingAdminService.refundOrder(req.params.orderId, req.user!.id, { amountPaise, reason });
  res.status(200).json(successResponse('Refund processed successfully', order));
});

/**
 * Refund credit reviews (Phase 2D, QA-BL-072 policy): refunds whose credits could
 * not be reconciled automatically wait for an audited Super Admin decision.
 * GET  /api/v1/admin/payment-orders/refund-credit-reviews?state=open|resolved
 * POST /api/v1/admin/payment-orders/:orderId/refund-credit-review/resolve
 */
export const listRefundCreditReviewsAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const state = req.query.state === 'resolved' ? 'resolved' : 'open';
  const page = req.query.page ? Number(req.query.page) : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : undefined;
  const result = await billingAdminService.listRefundCreditReviews({ state, page, limit });
  res.status(200).json(successResponse('Refund credit reviews retrieved successfully', result));
});

export const resolveRefundCreditReviewAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { resolution, credits, reason } = req.body;
  const review = await billingAdminService.resolveRefundCreditReview(req.params.orderId, req.user!.id, {
    resolution,
    credits: credits === undefined ? undefined : Number(credits),
    reason,
  });
  res.status(200).json(successResponse('Refund credit review resolved', review));
});

/**
 * Audited Super Admin organization credit adjustment (Phase 2D, QA-BL-018 policy).
 * POST /api/v1/admin/organizations/:organizationId/interview-credits/adjust
 * GET  /api/v1/admin/organizations/:organizationId/interview-credits
 */
export const adjustOrganizationCreditsAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const { amount, reason, idempotencyKey } = req.body;
  const transaction = await billingAdminService.adjustOrganizationCredits(req.params.organizationId, req.user!.id, {
    amount: Number(amount),
    reason,
    idempotencyKey: String(idempotencyKey),
  });
  res.status(200).json(successResponse('Organization credit adjustment applied successfully', transaction));
});

export const getOrganizationCreditsAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = req.query.page ? Number(req.query.page) : undefined;
  const limit = req.query.limit ? Number(req.query.limit) : undefined;
  const result = await billingAdminService.getOrganizationCredits(req.params.organizationId, { page, limit });
  res.status(200).json(successResponse('Organization credit history retrieved successfully', result));
});

/**
 * Minimal admin-safe transactional-email delivery visibility (PR-COMM-6) —
 * masked recipient only, never the rendered body/token.
 */
export const listEmailDeliveriesAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 20;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const templateCode = typeof req.query.templateCode === 'string' ? req.query.templateCode : undefined;

  const result = await emailDeliveryAdminService.listDeliveries({ status, templateCode, page, limit });
  res.status(200).json(successResponse('Email deliveries retrieved successfully', result));
});

export const getEmailDeliveryAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const delivery = await emailDeliveryAdminService.getDelivery(req.params.deliveryId);
  res.status(200).json(successResponse('Email delivery retrieved successfully', delivery));
});

/**
 * Read-only orphan-metadata diagnostic (PR-STORAGE-5) — checks a bounded,
 * recent sample of this application's own tracked object-storage rows for
 * "DB metadata → missing object" drift. Never deletes anything.
 */
export const runStorageOrphanScanAdmin = catchAsync(async (_req: AuthRequest, res: Response) => {
  const result = await storageDiagnosticsService.runOrphanScan();
  res.status(200).json(successResponse('Storage diagnostics retrieved successfully', result));
});

/**
 * Read-only privacy action audit visibility (PR-PRIVACY-5) — safe fields
 * only; `metadata` is deliberately never returned here even though the
 * model's own contract already forbids it holding anything sensitive.
 */
export const listPrivacyAuditAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
  const limit = Math.min(req.query.limit ? parseInt(req.query.limit as string, 10) : 20, 100);
  const filter: Record<string, unknown> = {};
  if (typeof req.query.action === 'string') filter.action = req.query.action;
  if (typeof req.query.status === 'string') filter.status = req.query.status;

  const [rows, total] = await Promise.all([
    PrivacyActionAudit.find(filter)
      .select('action actorUserId subjectUserId organizationId candidateId status requestedAt completedAt retainedCategories failureCode createdAt')
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    PrivacyActionAudit.countDocuments(filter),
  ]);

  res.status(200).json(
    successResponse('Privacy audit entries retrieved successfully', {
      entries: rows,
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    })
  );
});
