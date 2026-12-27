import { Response, NextFunction } from 'express';
import { OrganizationAuthRequest } from '../middleware/organizationAccess';
import { employerJobApplicationNoteService } from '../services/EmployerJobApplicationNoteService';
import { ApiError } from '../utils/ApiError';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';
import { parseListPaging } from '../utils/listPaging';

/** Runs behind `requireOrganizationPermission(ORGANIZATION_VIEW)` (see organization.routes.ts) — `req.organizationContext` is always present by the time this runs. */
export class EmployerCollaborationMentionsController {
  /** GET /api/v1/organizations/:organizationId/collaboration/mentions — requires ORGANIZATION_VIEW. In-app discoverability only — no email/SMS/push. */
  public getMentions = catchAsync(async (req: OrganizationAuthRequest, res: Response, _next: NextFunction) => {
    const context = req.organizationContext;
    if (!context) {
      throw new ApiError(500, 'Organization context missing');
    }

    // QA-BL-082: zero/negative/non-numeric page or limit is a 400 (never a 500 or a negative pagination echo).
    const { page, limit } = parseListPaging(req.query, { defaultLimit: 20, maxLimit: 100 });

    const result = await employerJobApplicationNoteService.getMentionsForMember(
      context.organizationId,
      context.role,
      context.member._id.toString(),
      page,
      limit
    );

    res.status(200).json(successResponse('Mentions retrieved successfully', result));
  });
}

export default new EmployerCollaborationMentionsController();
