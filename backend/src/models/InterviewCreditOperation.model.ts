import mongoose, { Schema, Document, Types } from 'mongoose';

export type InterviewCreditOperationStatus = 'PENDING' | 'COMPLETED' | 'FAILED';

/**
 * Idempotency claim for one {userId, idempotencyKey} B2C credit operation
 * (Phase 2B; same design as OrganizationInterviewCreditOperation). Only the
 * caller whose insert wins this collection's unique index may mutate the
 * user's InterviewCreditBalance for that key; concurrent same-key callers
 * wait for and return its ledger row instead of mutating the balance too.
 * Before this, every same-key racer changed the balance and the losers
 * reversed it afterwards, so the winner's ledger row could record a
 * balanceAfter that never really existed.
 *
 * Not audit history — InterviewCreditLedger remains the record of what
 * happened. Keys that already have a ledger row from before this collection
 * existed are matched on the ledger first and never re-applied.
 */
export interface IInterviewCreditOperation extends Document {
  userId: Types.ObjectId;
  idempotencyKey: string;
  type: string;
  status: InterviewCreditOperationStatus;
  ledgerTransactionId?: Types.ObjectId;
  /**
   * QA-BL-120: the mutation this claim stands for (amount, type, ledger
   * fields), so a claim abandoned after its balance change can be completed
   * by recovery with the ledger row it was going to write.
   */
  payload?: Record<string, unknown>;
  /** Set when a stale PENDING claim was taken over by recovery. */
  recoveredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const interviewCreditOperationSchema = new Schema<IInterviewCreditOperation>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    idempotencyKey: { type: String, required: true },
    type: { type: String, required: true },
    status: { type: String, enum: ['PENDING', 'COMPLETED', 'FAILED'], required: true, default: 'PENDING' },
    ledgerTransactionId: { type: Schema.Types.ObjectId, ref: 'InterviewCreditLedger' },
    payload: { type: Schema.Types.Mixed },
    recoveredAt: { type: Date },
  },
  { timestamps: true, collection: 'interview_credit_operations' }
);

interviewCreditOperationSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });
// Reconciliation report: claims still PENDING long after they were taken.
interviewCreditOperationSchema.index({ status: 1, updatedAt: 1 }, { partialFilterExpression: { status: 'PENDING' } });

export const InterviewCreditOperation = mongoose.model<IInterviewCreditOperation>('InterviewCreditOperation', interviewCreditOperationSchema);
