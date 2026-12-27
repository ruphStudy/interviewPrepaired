import mongoose, { Schema, Document } from 'mongoose';
import { EmailSuppressionReason } from '../constants/email';

/**
 * A recipient we must NOT send transactional email to again (hard bounce /
 * spam complaint / manual). Checked before every send. `normalizedEmail` is
 * kept (not just a hash) because the suppression check and any future
 * admin-clear workflow both need the literal address — this is the
 * minimum PII genuinely required for the feature to work.
 */
export interface IEmailSuppression extends Document {
  normalizedEmail: string;
  reason: EmailSuppressionReason;
  provider?: string;
  /**
   * QA-BL-058 — what created the suppression. 'account_deletion' marks the suppression added when an account is
   * deleted: it protects the deleted account's former address. While a NEW, live account holds that address it is
   * lifted only for essential account email (ESSENTIAL_ACCOUNT_EMAIL_TEMPLATES, Phase 2D policy); every other
   * template stays suppressed (see TransactionalEmailService). Bounce/complaint suppressions always apply.
   */
  source?: 'account_deletion';
  createdAt: Date;
  updatedAt: Date;
}

const emailSuppressionSchema = new Schema<IEmailSuppression>(
  {
    normalizedEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      unique: true,
      maxlength: [254, 'normalizedEmail cannot exceed 254 characters'],
    },
    reason: {
      type: String,
      enum: Object.values(EmailSuppressionReason),
      required: true,
    },
    provider: {
      type: String,
      trim: true,
    },
    source: {
      type: String,
      enum: ['account_deletion'],
    },
  },
  {
    timestamps: true,
    collection: 'emailsuppressions',
  }
);

export const EmailSuppression = mongoose.model<IEmailSuppression>('EmailSuppression', emailSuppressionSchema);
