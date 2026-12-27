import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * QA-BL-433 (QA-6C approved policy) — append-only audit of every Super Admin manual retry of a final interview report
 * that became terminal ('failed') after the automatic attempts. One row per accepted request, written BEFORE the
 * retry runs (`pending`) and finalized with the outcome. The rows are also the persisted, multi-instance-safe rate
 * limit: accepted rows (anything but `rejected`) are counted per admin per hour and per interview per day.
 * Bounded, non-sensitive fields only — never interview answers, prompts or provider payloads.
 */
export type InterviewReportRetryStatus = 'pending' | 'succeeded' | 'failed' | 'rejected';

export interface IInterviewReportRetryAudit extends Document {
  actorUserId: Types.ObjectId;
  interviewId: Types.ObjectId;
  /** The interview's owner (the candidate / user), for traceability. */
  interviewUserId?: Types.ObjectId;
  reason: string;
  status: InterviewReportRetryStatus;
  /** Machine-readable outcome: report_ready, still_failed, generating, rate_limited, report_limit, state_changed, error. */
  outcome?: string;
  failedAttemptsBefore?: number;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const interviewReportRetryAuditSchema = new Schema<IInterviewReportRetryAudit>(
  {
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    interviewId: { type: Schema.Types.ObjectId, ref: 'Interview', required: true },
    interviewUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    reason: { type: String, required: true, trim: true, minlength: 5, maxlength: 300 },
    status: { type: String, enum: ['pending', 'succeeded', 'failed', 'rejected'], required: true },
    outcome: { type: String, maxlength: 50 },
    failedAttemptsBefore: { type: Number, min: 0 },
    completedAt: { type: Date },
  },
  { timestamps: true, collection: 'interviewreportretryaudits' }
);

// Rate-limit windows: per admin per hour, per interview per day.
interviewReportRetryAuditSchema.index({ actorUserId: 1, createdAt: -1 });
interviewReportRetryAuditSchema.index({ interviewId: 1, createdAt: -1 });

export const InterviewReportRetryAudit = mongoose.model<IInterviewReportRetryAudit>('InterviewReportRetryAudit', interviewReportRetryAuditSchema);
export default InterviewReportRetryAudit;
