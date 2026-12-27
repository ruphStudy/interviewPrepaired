import { Response } from 'express';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';
import { AuthRequest } from '../middleware/auth';
import { adminReportRetryService } from '../services/AdminReportRetryService';

/**
 * QA-BL-433 — Super Admin manual retry of a terminal ('failed') final interview report.
 * POST /api/v1/admin/interviews/:interviewId/report/retry  { reason: 5-300 characters }
 * Audited, rate-limited (persisted) and duplicate-protected; see AdminReportRetryService.
 */
export const retryInterviewReportAdmin = catchAsync(async (req: AuthRequest, res: Response) => {
  const result = await adminReportRetryService.retryFailedReport(req.params.interviewId, req.user!.id, String(req.body.reason ?? ''));
  const message =
    result.outcome === 'report_ready'
      ? 'The report was generated.'
      : result.outcome === 'generating'
        ? 'The report is being generated.'
        : 'The retry ran but the report could not be generated; it stays failed.';
  res.status(200).json(successResponse(message, result));
});
