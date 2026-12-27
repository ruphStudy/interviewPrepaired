import { Response, NextFunction } from 'express';
import { OrganizationAuthRequest } from '../middleware/organizationAccess';
import { AuthRequest } from '../middleware/auth';
import { instituteStudentLinkInvitationService } from '../services/InstituteStudentLinkInvitationService';
import { ApiError } from '../utils/ApiError';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';

/**
 * QA-6B student consent flow. Institute routes run behind `requireOrganizationPermission(...)` (trusted
 * organizationId/role on `req.organizationContext`); the account-holder routes run behind `protect` (+
 * `requireVerifiedEmail` for accept/decline) and take the identity from `req.user` only.
 */
export class InstituteStudentLinkInvitationController {
  private context(req: OrganizationAuthRequest) {
    const context = req.organizationContext;
    if (!context) throw new ApiError(500, 'Organization context missing');
    return context;
  }

  private actor(req: AuthRequest): string {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    return userId;
  }

  /** GET /api/v1/organizations/:organizationId/students/:studentId/link-invitation */
  public getLatest = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = this.context(req);
    const invitation = await instituteStudentLinkInvitationService.getLatestForStudent(context.organizationId, context.role, req.params.studentId);
    res.status(200).json(successResponse('Link invitation retrieved successfully', { invitation }));
  });

  /** POST /api/v1/organizations/:organizationId/students/:studentId/link-invitation */
  public send = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = this.context(req);
    const invitation = await instituteStudentLinkInvitationService.sendInvitation(context.organizationId, context.role, req.params.studentId, this.actor(req));
    res.status(201).json(successResponse('Link invitation sent', { invitation }));
  });

  /** POST /api/v1/organizations/:organizationId/students/:studentId/link-invitation/resend */
  public resend = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = this.context(req);
    const invitation = await instituteStudentLinkInvitationService.resendInvitation(context.organizationId, context.role, req.params.studentId, this.actor(req));
    res.status(200).json(successResponse('Link invitation sent again', { invitation }));
  });

  /** POST /api/v1/organizations/:organizationId/students/:studentId/link-invitation/revoke */
  public revoke = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = this.context(req);
    const invitation = await instituteStudentLinkInvitationService.revokeInvitation(context.organizationId, context.role, req.params.studentId, this.actor(req));
    res.status(200).json(successResponse('Link invitation revoked', { invitation }));
  });

  /** GET /api/v1/student-link-invitations/:token — public preview. */
  public preview = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const invitation = await instituteStudentLinkInvitationService.getByToken(req.params.token);
    res.status(200).json(successResponse('Invitation retrieved successfully', invitation));
  });

  /** POST /api/v1/student-link-invitations/:token/accept */
  public accept = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const result = await instituteStudentLinkInvitationService.acceptInvitation(req.params.token, { userId: this.actor(req) });
    res.status(200).json(successResponse('Your account is now linked to your institute', result));
  });

  /** POST /api/v1/student-link-invitations/:token/decline */
  public decline = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const result = await instituteStudentLinkInvitationService.declineInvitation(req.params.token, { userId: this.actor(req) });
    res.status(200).json(successResponse('Invitation declined', result));
  });
}

export default new InstituteStudentLinkInvitationController();
