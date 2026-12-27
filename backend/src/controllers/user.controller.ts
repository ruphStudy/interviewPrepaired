import { Response } from 'express';
import { User } from '../models/user.model';
import { Interview, IInterview } from '../models/interview.model';
import { DEFAULT_INTERVIEW_SCOPE, InterviewScope } from '../constants/interviewReportGeneration';
import { ApiError } from '../utils/ApiError';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';
import { AuthRequest } from '../middleware/auth';
import { accountDeletionService } from '../services/AccountDeletionService';
import { emailVerificationService } from '../services/EmailVerificationService';
import { assertEmailAvailable, saveUserMappingDuplicateEmail } from '../utils/userEmailConflict';
import { platformAdminGuardService } from '../services/PlatformAdminGuardService';
import { authSessionService } from '../services/AuthSessionService';

export const getUsers = catchAsync(async (req: AuthRequest, res: Response) => {
  // QA-BL-082: page/limit are validated by the route (page >= 1, 1 <= limit <= 100); the defaults apply when absent.
  const page = req.query.page !== undefined ? Number(req.query.page) : 1;
  const limit = req.query.limit !== undefined ? Number(req.query.limit) : 10;
  const skip = (page - 1) * limit;

  // QA-6B: deterministic order (newest first, unique _id tie-breaker) so pages never overlap or skip rows.
  const users = await User.find().sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).select('-password');
  const total = await User.countDocuments();

  res.status(200).json(
    successResponse('Users retrieved successfully', users, {
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    })
  );
});

export const getUser = catchAsync(async (req: AuthRequest, res: Response) => {
  // QA-BL-039: authorize BEFORE looking the id up, so a non-admin gets the same 403 for another user's id and for an
  // id that does not exist — the response never reveals whether an account exists.
  if (req.user!.role !== 'admin' && req.user!.id !== req.params.id) {
    throw new ApiError(403, 'Not authorized to access this user');
  }

  const user = await User.findById(req.params.id).select('-password');

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  res.status(200).json(successResponse('User retrieved successfully', user));
});

export const updateUser = catchAsync(async (req: AuthRequest, res: Response) => {
  if (req.user!.role !== 'admin' && req.user!.id !== req.params.id) {
    throw new ApiError(403, 'Not authorized to update this user');
  }

  const user = await User.findById(req.params.id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  if (req.body.name) user.name = req.body.name;
  if (req.body.avatar) user.avatar = req.body.avatar;
  if (req.body.preferences) user.preferences = req.body.preferences;

  // Changing the email must never leave the NEW address falsely marked
  // verified — reset the verification challenge and send a fresh one to
  // the new address, mirroring /auth/profile's own email-change handling.
  const nextEmail = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : undefined;
  const emailChanged = nextEmail !== undefined && nextEmail !== user.email;
  if (emailChanged) {
    user.email = nextEmail as string;
    user.isVerified = false;
    user.emailVerifiedAt = undefined;
    user.emailVerificationTokenHash = undefined;
    user.emailVerificationExpire = undefined;
    user.emailVerificationCodeHash = undefined;
    user.emailVerificationCodeExpire = undefined;
    user.emailVerificationCodeAttempts = 0;
  }

  const wasActive = user.isActive !== false;
  if (req.user!.role === 'admin') {
    if (req.body.role) user.role = req.body.role;
    if (typeof req.body.isActive !== 'undefined') user.isActive = req.body.isActive;
  }

  if (emailChanged) {
    await assertEmailAvailable(nextEmail as string, user._id);
  }
  // QA-BL-055: a demotion or deactivation can never remove the last active Super Admin.
  const removesAdminAccess = req.user!.role === 'admin' && (req.body.role === 'user' || req.body.isActive === false);
  if (removesAdminAccess) {
    await platformAdminGuardService.runAdminRemoval(user._id.toString(), () => saveUserMappingDuplicateEmail(user));
  } else {
    await saveUserMappingDuplicateEmail(user);
  }

  // QA-BL-300: same as the admin console — a deactivation revokes every session/token issued before it.
  if (wasActive && user.isActive === false) {
    await authSessionService.revokeForAccountDeactivation(user._id.toString(), req.user!.id);
  }

  if (emailChanged) {
    await emailVerificationService.sendVerificationEmail(user);
    user.emailVerificationTokenHash = undefined as any;
    user.emailVerificationCodeHash = undefined as any;
  }

  user.password = undefined as any;
  res.status(200).json(successResponse('User updated successfully', user));
});

/**
 * Legacy admin-only DELETE /users/:id compatibility path. Never hard-delete
 * the User row: route through the same privacy-safe lifecycle used by the
 * main admin endpoint so sessions are revoked, PII is anonymized, cleanup is
 * queued, and financial/audit records remain intact.
 */
export const deleteUser = catchAsync(async (req: AuthRequest, res: Response) => {
  await accountDeletionService.requestDeletionByAdmin(req.params.id, req.user!.id);
  res.status(202).json(
    successResponse('User account deletion is processing. Access has been revoked and personal data cleanup is queued.')
  );
});

/**
 * QA-BL-073 follow-up (Phase 2D) — personal practice statistics by default:
 * organization-owned attempts (institute assignments, organizationId set)
 * are excluded unless the caller explicitly asks for the combined view with
 * `?scope=all` (validated by the route). The persisted `user.stats` summary
 * is always the PERSONAL figure, whichever view was requested.
 */
export const getUserStats = catchAsync(async (req: AuthRequest, res: Response) => {
  const userId = req.user!.id;
  const scope: InterviewScope = req.query.scope === 'all' ? 'all' : DEFAULT_INTERVIEW_SCOPE;

  const [user, allInterviews] = await Promise.all([
    User.findById(userId).select('-password'),
    Interview.find({ userId }),
  ]);

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const personalInterviews = allInterviews.filter((i) => !i.organizationId);
  const stats = computeUserStats(scope === 'all' ? allInterviews : personalInterviews);
  const personal = scope === 'all' ? computeUserStats(personalInterviews) : stats;

  user.stats = {
    totalInterviews: personal.totalInterviews,
    completedInterviews: personal.completedInterviews,
    averageScore: personal.averageScore,
    lastInterviewDate: personal.lastInterviewDate || undefined,
  };

  await user.save();

  res.status(200).json(successResponse('User stats retrieved successfully', stats, { scope }));
});

function computeUserStats(interviews: IInterview[]) {

  const completedInterviews = interviews.filter(
    (i) => i.status === 'completed' || i.status === 'evaluated'
  );

  const evaluatedInterviews = interviews.filter((i) => i.finalReport);

  const averageScore =
    evaluatedInterviews.length > 0
      ? evaluatedInterviews.reduce(
          (sum, i) => sum + (i.finalReport?.overallScore || 0),
          0
        ) / evaluatedInterviews.length
      : 0;

  const typeBreakdown = interviews.reduce((acc: any, interview) => {
    acc[interview.topic] = (acc[interview.topic] || 0) + 1;
    return acc;
  }, {});

  const difficultyBreakdown = interviews.reduce((acc: any, interview) => {
    acc[interview.difficulty] = (acc[interview.difficulty] || 0) + 1;
    return acc;
  }, {});

  // QA-BL-105: sort a copy newest-first; the newest interview (index 0) is the last interview date.
  const newestFirst = [...interviews].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const recentInterviews = newestFirst.slice(0, 5);

  const stats = {
    totalInterviews: interviews.length,
    completedInterviews: completedInterviews.length,
    evaluatedInterviews: evaluatedInterviews.length,
    averageScore: parseFloat(averageScore.toFixed(2)),
    lastInterviewDate: newestFirst.length > 0 ? newestFirst[0].createdAt : null,
    typeBreakdown,
    difficultyBreakdown,
    recentInterviews,
  };
  return stats;
}