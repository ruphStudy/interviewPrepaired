import { USER_PRIVATE_FIELDS } from '../constants/userPrivateFields';
import mongoose, { Schema, Document } from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/environment';
import { isPlaceholderEmailForId, isReservedPlaceholderEmail } from '../utils/deletionPlaceholder';

const USER_EMAIL_PATTERN = /^[\w.+-]+@\w+([.-]?\w+)*(\.\w{2,3})+$/;

/** True only when validating a deleted User document whose email is its own deletion placeholder (never in a query update). */
function isOwnDeletionPlaceholder(context: unknown, value: string): boolean {
  if (!(context instanceof mongoose.Document)) return false;
  const doc = context as unknown as { isDeleted?: boolean; _id?: unknown };
  return doc.isDeleted === true && doc._id != null && isPlaceholderEmailForId(value, String(doc._id));
}

export interface IUser extends Document {
  /** String form of _id (mongoose `id` virtual; Mongoose 9 no longer declares it on Document). */
  id: string;
  name: string;
  email: string;
  password: string;
  role: 'user' | 'admin';
  avatar?: string;
  preferences: {
    defaultInterviewType?: string;
    defaultDifficulty?: string;
    notifications: boolean;
    theme: 'light' | 'dark' | 'auto';
  };
  stats: {
    totalInterviews: number;
    completedInterviews: number;
    averageScore: number;
    lastInterviewDate?: Date;
  };
  isActive: boolean;
  /** Email-verified flag (PR-AUTH-1) — pre-existing field, now actually enforced. */
  isVerified: boolean;
  emailVerifiedAt?: Date;
  /** SHA-256 hash only — the raw verification token is never persisted. */
  emailVerificationTokenHash?: string;
  emailVerificationExpire?: Date;
  emailVerificationSentAt?: Date;
  /** Dual verification (PR-EMAILVERIFY-2) — same challenge as the link above, SHA-256 hash only, the raw 6-digit code is never persisted. */
  emailVerificationCodeHash?: string;
  emailVerificationCodeExpire?: Date;
  /** Reset to 0 on every new challenge; incremented only on a wrong-code attempt (never on already_verified/expired/malformed). */
  emailVerificationCodeAttempts: number;
  resetPasswordToken?: string;
  resetPasswordExpire?: Date;
  /**
   * QA-BL-351: SHA-256 of the normalized address the current reset/set-up link was emailed to. Completing a first
   * activation with that link proves ownership of the address only while it is still the account's email.
   */
  resetPasswordEmailHash?: string;
  /**
   * Set true ONLY by Super Admin org-owner provisioning (D2) when this
   * account is created with an unknown, never-disclosed random password —
   * cleared to false the moment the real owner sets their own password via
   * `OrganizationInvitationService.activateOwnerAccount`. This is the
   * security gate for that PUBLIC (no-auth) endpoint: it refuses to touch
   * the password of any account where this isn't true, so a stolen/shared
   * OWNER-invitation link for an EXISTING owner (who already has a real
   * password, D3) can never be used to hijack their password.
   */
  pendingPasswordActivation: boolean;
  /** Login brute-force protection (PR-AUTH-4). */
  failedLoginAttempts: number;
  loginLockedUntil?: Date;
  lastLogin?: Date;
  /** Account deletion (PR-PRIVACY-3). Once true, the account is permanently disabled — login/session-validation both reject it, and `email`/`name` are irreversibly anonymized. Never set back to false. */
  isDeleted: boolean;
  deletedAt?: Date;
  /** Set atomically by the first account-deletion request (QA-BL-104); a stale claim (crashed request) can be re-taken. */
  deletionClaimedAt?: Date;
  /**
   * QA-BL-040: any JWT issued before this instant is rejected by `protect`, including a pre-PR-AUTH-3 token that has no
   * sessionId (and so cannot be revoked through AuthSession). Set on password change, password reset and sign-out-everywhere.
   */
  tokensInvalidBefore?: Date;
  createdAt: Date;
  updatedAt: Date;
  comparePassword(enteredPassword: string): Promise<boolean>;
  generateToken(): string;
}

const userSchema = new Schema<IUser>(
  {
    name: {
      type: String,
      required: [true, 'Please add a name'],
      trim: true,
      maxlength: [50, 'Name cannot be more than 50 characters'],
    },
    email: {
      type: String,
      required: [true, 'Please add an email'],
      unique: true,
      lowercase: true,
      trim: true,
      validate: [
        {
          // Local part allows the standard \w set plus '.', '+' and '-'
          // (e.g. Gmail/Outlook "+" plus-addressing) — kept in sync with the
          // looser express-validator `isEmail()` check already run on
          // /auth/register so a request that passes route validation never
          // then fails here with a confusing 500. QA-BL-129: a deleted
          // account's own placeholder (`deleted.<id>@deleted.invalid`, whose
          // TLD is longer than this pattern allows) is also valid.
          validator(this: unknown, value: string): boolean {
            return USER_EMAIL_PATTERN.test(value) || isOwnDeletionPlaceholder(this, value);
          },
          message: 'Please add a valid email',
        },
        {
          // QA-BL-129: the deletion-placeholder domains are reserved — only the
          // deleted account itself may carry its own placeholder, so no live
          // account can register, be given or change to such an address (and
          // a future deletion can never collide with it on the unique index).
          validator(this: unknown, value: string): boolean {
            return !isReservedPlaceholderEmail(value) || isOwnDeletionPlaceholder(this, value);
          },
          message: 'This email address is reserved',
        },
      ],
      index: true,
    },
    password: {
      type: String,
      required: [true, 'Please add a password'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false,
    },
    role: {
      type: String,
      enum: ['user', 'admin'],
      default: 'user',
    },
    avatar: {
      type: String,
    },
    preferences: {
      defaultInterviewType: {
        type: String,
        enum: [
          'technical',
          'behavioral',
          'leadership',
          'managerial',
          'system-design',
          'coding',
          'product',
          'general',
        ],
      },
      defaultDifficulty: {
        type: String,
        enum: ['beginner', 'intermediate', 'advanced', 'expert'],
      },
      notifications: {
        type: Boolean,
        default: true,
      },
      theme: {
        type: String,
        enum: ['light', 'dark', 'auto'],
        default: 'auto',
      },
    },
    stats: {
      totalInterviews: { type: Number, default: 0 },
      completedInterviews: { type: Number, default: 0 },
      averageScore: { type: Number, default: 0 },
      lastInterviewDate: { type: Date },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    emailVerifiedAt: { type: Date },
    emailVerificationTokenHash: { type: String, select: false },
    emailVerificationExpire: { type: Date },
    emailVerificationSentAt: { type: Date },
    emailVerificationCodeHash: { type: String, select: false },
    emailVerificationCodeExpire: { type: Date },
    emailVerificationCodeAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    resetPasswordToken: { type: String, select: false },
    resetPasswordExpire: Date,
    resetPasswordEmailHash: { type: String, select: false },
    pendingPasswordActivation: {
      type: Boolean,
      default: false,
    },
    failedLoginAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    loginLockedUntil: { type: Date },
    lastLogin: Date,
    isDeleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    deletedAt: { type: Date },
    deletionClaimedAt: { type: Date, select: false },
    tokensInvalidBefore: { type: Date, select: false },
  },
  {
    timestamps: true,
    collection: 'users',
    toJSON: {
      // QA-BL-041: internal security state never leaves the server in an API response, whichever query loaded the
      // document (login selects some of these explicitly). Only serialization is affected; the document keeps them.
      transform: (_doc, ret: Record<string, unknown>) => {
        for (const field of USER_PRIVATE_FIELDS) delete ret[field];
        return ret;
      },
    },
  }
);

// Encrypt password before saving
userSchema.pre('save', async function () {
  if (!this.isModified('password')) {
    return;
  }

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Compare password
userSchema.methods.comparePassword = async function (
  enteredPassword: string
): Promise<boolean> {
  return await bcrypt.compare(enteredPassword, this.password);
};

// Generate JWT token
userSchema.methods.generateToken = function (): string {
  return jwt.sign({ id: this._id, role: this.role }, env.jwtSecret as string, {
    expiresIn: env.jwtExpire,
  } as jwt.SignOptions);
};

export const User = mongoose.model<IUser>('User', userSchema);
