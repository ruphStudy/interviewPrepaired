import { Types } from 'mongoose';
import Interview from '../models/interview.model';
import { InterviewReportRetryAudit } from '../models/InterviewReportRetryAudit.model';
import {
  REPORT_MANUAL_RETRY_ADMIN_HOURLY_LIMIT,
  REPORT_MANUAL_RETRY_PER_REPORT_DAILY_LIMIT,
  ReportGenerationStatus,
} from '../constants/interviewReportGeneration';
import { InterviewService, describeReportGeneration } from './InterviewService';
import { ApiError } from '../utils/ApiError';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const interviewService = new InterviewService();

export interface ReportRetryResult {
  interviewId: string;
  auditId: string;
  outcome: 'report_ready' | 'still_failed' | 'generating';
  reportGeneration: ReturnType<typeof describeReportGeneration>;
}

/**
 * QA-BL-433 (QA-6C approved policy) — Super Admin manual retry of a final report that is terminal ('failed') after
 * the automatic attempts. The route allows Super Admins only (protect + authorize('admin')). Every accepted request is
 * audited (who, when, interview, reason, outcome) BEFORE the paid provider call; the audit rows are also the
 * persisted rate limit (per admin per hour, per interview per day — counted in the database, so it holds across API
 * instances). Duplicate protection: a retry is refused while one is generating, and the reset itself is one atomic
 * conditional update, so of two simultaneous retries exactly one runs.
 */
export class AdminReportRetryService {
  async retryFailedReport(interviewId: string, adminUserId: string, rawReason: string): Promise<ReportRetryResult> {
    const reason = (rawReason ?? '').trim();
    if (reason.length < 5 || reason.length > 300) {
      throw new ApiError(400, 'reason must be 5-300 characters');
    }
    if (!Types.ObjectId.isValid(interviewId)) throw new ApiError(400, 'Invalid interview ID');

    const interview = await Interview.findById(interviewId).select('userId status finalReport reportGeneration evaluationHold').lean();
    if (!interview) throw new ApiError(404, 'Interview not found');

    const current = describeReportGeneration(interview as never);
    if (current.status === ReportGenerationStatus.GENERATING) {
      throw new ApiError(409, 'A report generation for this interview is already in progress.', { reportStatus: current.status }, 'REPORT_RETRY_IN_PROGRESS');
    }
    if (current.status !== ReportGenerationStatus.FAILED) {
      throw new ApiError(
        409,
        `Only a report whose automatic generation has stopped (status "failed") can be retried manually; current status is "${current.status}".`,
        { reportStatus: current.status },
        'REPORT_RETRY_NOT_ALLOWED'
      );
    }

    // Audit first: the row is the record of the decision and the unit the rate limit counts.
    const audit = await InterviewReportRetryAudit.create({
      actorUserId: new Types.ObjectId(adminUserId),
      interviewId: interview._id,
      interviewUserId: interview.userId,
      reason,
      status: 'pending',
      failedAttemptsBefore: current.failedAttempts,
    });
    const finish = async (status: 'succeeded' | 'failed' | 'rejected', outcome: string) => {
      await InterviewReportRetryAudit.updateOne({ _id: audit._id }, { $set: { status, outcome, completedAt: new Date() } });
    };

    const now = Date.now();
    const accepted = { status: { $ne: 'rejected' as const } };
    const [byAdmin, byReport] = await Promise.all([
      InterviewReportRetryAudit.countDocuments({ ...accepted, actorUserId: audit.actorUserId, createdAt: { $gte: new Date(now - HOUR_MS) } }),
      InterviewReportRetryAudit.countDocuments({ ...accepted, interviewId: interview._id, createdAt: { $gte: new Date(now - DAY_MS) } }),
    ]);
    if (byAdmin > REPORT_MANUAL_RETRY_ADMIN_HOURLY_LIMIT) {
      await finish('rejected', 'rate_limited');
      throw new ApiError(
        429,
        `Too many report retries: at most ${REPORT_MANUAL_RETRY_ADMIN_HOURLY_LIMIT} per hour per administrator. Try again later.`,
        undefined,
        'REPORT_RETRY_RATE_LIMITED'
      );
    }
    if (byReport > REPORT_MANUAL_RETRY_PER_REPORT_DAILY_LIMIT) {
      await finish('rejected', 'report_limit');
      throw new ApiError(
        429,
        `This report was already retried ${REPORT_MANUAL_RETRY_PER_REPORT_DAILY_LIMIT} times in the last 24 hours. Try again later.`,
        undefined,
        'REPORT_RETRY_LIMIT_REACHED'
      );
    }

    let persisted;
    try {
      persisted = await interviewService.retryTerminalReportGeneration(interview._id.toString());
    } catch (error) {
      await finish('failed', 'error');
      throw error;
    }
    if (!persisted) {
      await finish('rejected', 'state_changed');
      throw new ApiError(409, 'The report state changed (another retry or generation is running). Refresh and try again.', undefined, 'REPORT_RETRY_CONFLICT');
    }

    const after = describeReportGeneration(persisted);
    const outcome = after.status === ReportGenerationStatus.READY ? 'report_ready' : after.status === ReportGenerationStatus.GENERATING ? 'generating' : 'still_failed';
    await finish(outcome === 'still_failed' ? 'failed' : 'succeeded', outcome);
    return { interviewId: interview._id.toString(), auditId: audit._id.toString(), outcome, reportGeneration: after };
  }
}

export const adminReportRetryService = new AdminReportRetryService();
export default adminReportRetryService;
