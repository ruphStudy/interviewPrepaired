import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * Append-only audit trail for manual financial decisions (Phase 2D):
 *  - refund_credit_review_resolved: a Super Admin resolved a refund whose credits
 *    could not be reconciled automatically (QA-BL-072: partial refund, credits
 *    already consumed, removal failure);
 *  - organization_credit_adjustment: a Super Admin added or removed organization
 *    credits through the admin API (QA-BL-018);
 *  - organization_credit_grant: the legacy organization-scoped grant route
 *    (Super Admin who is also a member) granted credits;
 *  - user_credit_adjustment: a Super Admin added or removed a user's personal
 *    interview credits through the admin API (QA-BL-295, QA-5). Same two-step
 *    pending/completed write as the organization adjustment; `userId` is the
 *    target and `metadata.ledgerIdempotencyKey` the user ledger key.
 *
 * Rows are written once per decision and never updated; `auditKey` makes a
 * retried request idempotent (the second write is a no-op). No secrets, no
 * provider payloads — bounded, non-sensitive fields only.
 *
 * QA-BL-134 (Super Admin adjustment and legacy grant): the row is written
 * BEFORE the ledger change as `status: 'pending'` (keyed by the same
 * idempotency key, unique on {action, auditKey}) and finalized to 'completed'
 * with the change actually applied once the ledger write returns. A crash in
 * between leaves a pending row (listed by the reconciliation report) instead
 * of an unaudited credit change, and a retry with the same key completes it.
 * A pending row whose ledger change provably never happened is removed.
 * Rows without `status` were written in one step and are complete.
 */
export type FinancialAdjustmentAction =
  | 'refund_credit_review_resolved'
  | 'organization_credit_adjustment'
  | 'organization_credit_grant'
  | 'user_credit_adjustment';

export interface IFinancialAdjustmentAudit extends Document {
  action: FinancialAdjustmentAction;
  auditKey: string;
  actorUserId: Types.ObjectId;
  organizationId?: Types.ObjectId;
  userId?: Types.ObjectId;
  paymentOrderId?: Types.ObjectId;
  /** Signed credit change actually applied (0 when the decision changed no balance). */
  creditChange: number;
  balanceAfter?: number;
  /** QA-BL-295: balance before the change (balanceAfter - creditChange), set when the row is completed. */
  balanceBefore?: number;
  resolution?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
  /** Absent on single-step rows (complete). 'pending' = written before the ledger change, not yet finalized. */
  status?: FinancialAdjustmentStatus;
  /** Signed change the request asked for (pending/two-step rows); a reused key with a different amount is refused. */
  requestedCreditChange?: number;
  completedAt?: Date;
  createdAt: Date;
}

export type FinancialAdjustmentStatus = 'pending' | 'completed';

const financialAdjustmentAuditSchema = new Schema<IFinancialAdjustmentAudit>(
  {
    action: {
      type: String,
      enum: ['refund_credit_review_resolved', 'organization_credit_adjustment', 'organization_credit_grant', 'user_credit_adjustment'],
      required: true,
    },
    auditKey: { type: String, required: true, maxlength: 300 },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization' },
    userId: { type: Schema.Types.ObjectId, ref: 'User' },
    paymentOrderId: { type: Schema.Types.ObjectId, ref: 'PaymentOrder' },
    creditChange: { type: Number, required: true },
    balanceAfter: { type: Number },
    balanceBefore: { type: Number },
    resolution: { type: String, maxlength: 50 },
    reason: { type: String, maxlength: 500 },
    metadata: { type: Schema.Types.Mixed },
    status: { type: String, enum: ['pending', 'completed'] },
    requestedCreditChange: { type: Number },
    completedAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

financialAdjustmentAuditSchema.index({ action: 1, auditKey: 1 }, { unique: true });
financialAdjustmentAuditSchema.index({ paymentOrderId: 1, createdAt: -1 });
financialAdjustmentAuditSchema.index({ organizationId: 1, createdAt: -1 });
financialAdjustmentAuditSchema.index({ userId: 1, createdAt: -1 });

export const FinancialAdjustmentAudit = mongoose.model<IFinancialAdjustmentAudit>(
  'FinancialAdjustmentAudit',
  financialAdjustmentAuditSchema
);

/** Writes the audit row once; a retry with the same key changes nothing. */
export async function recordFinancialAdjustment(
  row: Omit<IFinancialAdjustmentAudit, keyof Document | 'createdAt'>
): Promise<void> {
  await FinancialAdjustmentAudit.updateOne(
    { action: row.action, auditKey: row.auditKey },
    { $setOnInsert: row },
    { upsert: true }
  ).catch((error: unknown) => {
    // A concurrent identical upsert can race on the unique index: the row exists, which is the goal.
    if ((error as { code?: number })?.code !== 11000) throw error;
  });
}

type AuditRow = Omit<IFinancialAdjustmentAudit, keyof Document | 'createdAt'>;

/**
 * QA-BL-134 step 1: records the intended change as a pending row before the
 * ledger is touched and returns the row stored for this key — a new pending
 * row, or the existing (pending or completed) row of an earlier attempt, which
 * the caller compares with its own request.
 */
export async function beginFinancialAdjustment(
  row: Omit<AuditRow, 'status' | 'completedAt' | 'creditChange' | 'balanceAfter'> & { requestedCreditChange: number }
): Promise<IFinancialAdjustmentAudit> {
  return (await claimFinancialAdjustment(row)).stored;
}

/**
 * beginFinancialAdjustment that also says whether THIS call inserted the pending row (QA-BL-318: a request that
 * loses a cross-target key race may withdraw only the pending row it wrote itself, never an identical concurrent
 * request's row).
 */
export async function claimFinancialAdjustment(
  row: Omit<AuditRow, 'status' | 'completedAt' | 'creditChange' | 'balanceAfter'> & { requestedCreditChange: number }
): Promise<{ stored: IFinancialAdjustmentAudit; inserted: boolean }> {
  const insert = { ...row, creditChange: 0, status: 'pending' as const };
  try {
    const result = await FinancialAdjustmentAudit.findOneAndUpdate(
      { action: row.action, auditKey: row.auditKey },
      { $setOnInsert: insert },
      { upsert: true, new: true, includeResultMetadata: true }
    );
    return { stored: result.value!, inserted: result.lastErrorObject?.updatedExisting === false };
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    const stored = await FinancialAdjustmentAudit.findOne({ action: row.action, auditKey: row.auditKey });
    if (!stored) throw error;
    return { stored, inserted: false };
  }
}

/**
 * QA-BL-134 step 2: finalizes the row with the change the ledger actually
 * applied. An upsert, so the completed row exists even if the pending row was
 * removed by a concurrent failed attempt. A completed row is never changed.
 */
export async function completeFinancialAdjustment(
  row: Omit<AuditRow, 'status' | 'completedAt'> & { requestedCreditChange?: number }
): Promise<void> {
  const { action, auditKey, creditChange, balanceAfter, ...rest } = row;
  const completedAt = new Date();
  // QA-BL-295: the balance before the change is derived from what the ledger applied.
  const balanceBefore = typeof balanceAfter === 'number' ? balanceAfter - creditChange : undefined;
  await FinancialAdjustmentAudit.updateOne(
    { action, auditKey, status: 'pending' },
    { $set: { status: 'completed', creditChange, balanceAfter, balanceBefore, completedAt } }
  );
  await FinancialAdjustmentAudit.updateOne(
    { action, auditKey },
    { $setOnInsert: { ...rest, action, auditKey, creditChange, balanceAfter, balanceBefore, status: 'completed', completedAt, requestedCreditChange: rest.requestedCreditChange ?? creditChange } },
    { upsert: true }
  ).catch((error: unknown) => {
    if ((error as { code?: number })?.code !== 11000) throw error;
  });
}

/** QA-BL-134: removes a pending row whose ledger change provably never happened (the request failed before any credit moved). */
export async function abandonFinancialAdjustment(action: FinancialAdjustmentAction, auditKey: string): Promise<void> {
  await FinancialAdjustmentAudit.deleteOne({ action, auditKey, status: 'pending' });
}
