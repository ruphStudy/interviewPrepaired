import mongoose, { Schema, Document, Types } from 'mongoose';
import { EmployerCandidateSource, EmployerCandidateStatus } from '../constants/employerCandidate';

/** How a candidate-to-user link was proven (QA-6B, design section 13.1/13.3). */
export type CandidateLinkMethod = 'invitation_token' | 'backfill';
export const CANDIDATE_LINK_METHODS: CandidateLinkMethod[] = ['invitation_token', 'backfill'];

/**
 * A candidate profile owned by a COMPANY organization (18A). Always scoped
 * to exactly one `organizationId`. Deliberately minimal: no resume upload/
 * parsing (18B/18C), no job/application linkage (18D), no screening/
 * ranking, no AI — this is manually-entered candidate metadata only. Email
 * is the primary candidate identity WITHIN one organization (see the unique
 * index below) — the same email may exist independently in a different
 * organization; candidates are never globally merged across companies.
 */
export interface IEmployerCandidate extends Document {
  organizationId: Types.ObjectId;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  headline?: string;
  currentCompany?: string;
  currentTitle?: string;
  location?: string;
  totalExperienceYears?: number;
  linkedinUrl?: string;
  portfolioUrl?: string;
  githubUrl?: string;
  noticePeriodDays?: number;
  currentSalary?: number;
  expectedSalary?: number;
  salaryCurrency?: string;
  source: EmployerCandidateSource;
  status: EmployerCandidateStatus;
  notes?: string;
  tags?: string[];
  createdByMembershipId: Types.ObjectId;
  /**
   * QA-BL-128 — explicit anonymization state. Set (once, in the same write that replaces the personal fields) by
   * candidate privacy deletion, and never cleared. Every "is this candidate anonymized?" decision reads this field
   * (see isAnonymizedCandidate), never the email pattern alone. Rows anonymized before Phase 2D lack it until the
   * controlled backfill (src/migrations/candidateAnonymizationStateBackfill.ts) runs.
   */
  anonymizedAt?: Date;
  /**
   * QA-BL-046/047 (QA-6B, docs/design/candidate-identity-linking.md section 13.1): durable link to the ONE user account
   * that proved it holds this candidate's invitation (signed in, active, verified, account email == invitedEmail) or
   * that the controlled backfill linked unambiguously. Set only by CandidateIdentityLinkService with an atomic
   * first-claim-wins write; cleared in the same write as candidate anonymization, an employer email edit, and by
   * account deletion. Never exposed in any API response.
   */
  linkedUserId?: Types.ObjectId;
  linkedAt?: Date;
  linkMethod?: CandidateLinkMethod;
  createdAt: Date;
  updatedAt: Date;
}

const employerCandidateSchema = new Schema<IEmployerCandidate>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
    },
    firstName: {
      type: String,
      required: [true, 'firstName is required'],
      trim: true,
      maxlength: [100, 'firstName cannot exceed 100 characters'],
    },
    lastName: {
      type: String,
      required: [true, 'lastName is required'],
      trim: true,
      maxlength: [100, 'lastName cannot exceed 100 characters'],
    },
    // Not globally unique — only unique within an organization (see the
    // compound index below). Same email may exist in a different organization.
    email: {
      type: String,
      required: [true, 'email is required'],
      trim: true,
      lowercase: true,
      maxlength: [254, 'email cannot exceed 254 characters'],
    },
    phone: { type: String, trim: true, maxlength: [30, 'phone cannot exceed 30 characters'] },
    headline: { type: String, trim: true, maxlength: [200, 'headline cannot exceed 200 characters'] },
    currentCompany: { type: String, trim: true, maxlength: [150, 'currentCompany cannot exceed 150 characters'] },
    currentTitle: { type: String, trim: true, maxlength: [150, 'currentTitle cannot exceed 150 characters'] },
    location: { type: String, trim: true, maxlength: [200, 'location cannot exceed 200 characters'] },
    totalExperienceYears: { type: Number, min: [0, 'totalExperienceYears cannot be negative'] },
    linkedinUrl: { type: String, trim: true, maxlength: [300, 'linkedinUrl cannot exceed 300 characters'] },
    portfolioUrl: { type: String, trim: true, maxlength: [300, 'portfolioUrl cannot exceed 300 characters'] },
    githubUrl: { type: String, trim: true, maxlength: [300, 'githubUrl cannot exceed 300 characters'] },
    noticePeriodDays: {
      type: Number,
      min: [0, 'noticePeriodDays cannot be negative'],
      validate: { validator: (value: number) => Number.isInteger(value), message: 'noticePeriodDays must be a whole number' },
    },
    currentSalary: { type: Number, min: [0, 'currentSalary cannot be negative'] },
    expectedSalary: { type: Number, min: [0, 'expectedSalary cannot be negative'] },
    salaryCurrency: { type: String, trim: true, uppercase: true, maxlength: [10, 'salaryCurrency cannot exceed 10 characters'] },
    source: {
      type: String,
      enum: { values: Object.values(EmployerCandidateSource), message: '{VALUE} is not a valid candidate source' },
      default: EmployerCandidateSource.MANUAL,
      required: true,
    },
    status: {
      type: String,
      enum: { values: Object.values(EmployerCandidateStatus), message: '{VALUE} is not a valid candidate status' },
      default: EmployerCandidateStatus.ACTIVE,
      required: true,
    },
    notes: { type: String, trim: true, maxlength: [2000, 'notes cannot exceed 2000 characters'] },
    tags: { type: [String], default: undefined },
    createdByMembershipId: {
      type: Schema.Types.ObjectId,
      ref: 'OrganizationMember',
      required: true,
    },
    anonymizedAt: { type: Date },
    linkedUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    linkedAt: { type: Date },
    linkMethod: { type: String, enum: { values: CANDIDATE_LINK_METHODS, message: '{VALUE} is not a valid link method' } },
  },
  {
    timestamps: true,
    collection: 'employer_candidates',
  }
);

employerCandidateSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
// Email is the primary candidate identity WITHIN one organization — unique
// per organization, never globally. A duplicate create in the same
// organization is rejected (409, mapped from this index's E11000).
employerCandidateSchema.index({ organizationId: 1, email: 1 }, { unique: true });
// QA-BL-047 (QA-6B): one person holds at most one candidate record per organization. Partial, so the many unlinked
// records never collide. The only index this change adds; build it in the background before deploy (design 13.3).
employerCandidateSchema.index(
  { organizationId: 1, linkedUserId: 1 },
  { unique: true, partialFilterExpression: { linkedUserId: { $exists: true } }, name: 'organizationId_1_linkedUserId_1_partial' }
);

export default mongoose.model<IEmployerCandidate>('EmployerCandidate', employerCandidateSchema);
