import mongoose, { Schema, Document, Types } from 'mongoose';
import { InstituteStudentLinkInvitationStatus } from '../constants/instituteStudentLinkInvitation';

/**
 * QA-6B student consent flow: an institute's invitation to the owner of an existing EnterSkill account to link it to
 * one student record. Mirrors OrganizationInvitation: only the SHA-256 `tokenHash` of the random raw token is stored
 * (the raw token exists only in the emailed link), the token is single-use (PENDING -> ACCEPTED/DECLINED is a
 * conditional update) and expires. At most one PENDING invitation per student record (partial unique index). Rows are
 * kept as the audit trail (no TTL).
 */
export interface IInstituteStudentLinkInvitation extends Document {
  organizationId: Types.ObjectId;
  studentId: Types.ObjectId;
  /** The student record's email when the invitation was (re)sent — the address whose owner must accept. */
  email: string;
  status: InstituteStudentLinkInvitationStatus;
  tokenHash: string;
  expiresAt: Date;
  invitedByUserId?: Types.ObjectId;
  lastSentAt: Date;
  sendCount: number;
  acceptedByUserId?: Types.ObjectId;
  acceptedAt?: Date;
  declinedByUserId?: Types.ObjectId;
  declinedAt?: Date;
  revokedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const instituteStudentLinkInvitationSchema = new Schema<IInstituteStudentLinkInvitation>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'InstituteStudent', required: true },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    status: {
      type: String,
      enum: Object.values(InstituteStudentLinkInvitationStatus),
      default: InstituteStudentLinkInvitationStatus.PENDING,
      required: true,
    },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    invitedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    lastSentAt: { type: Date, required: true },
    sendCount: { type: Number, default: 1, min: 1 },
    acceptedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    acceptedAt: { type: Date },
    declinedByUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    declinedAt: { type: Date },
    revokedAt: { type: Date },
  },
  { timestamps: true, collection: 'institute_student_link_invitations' }
);

export const PENDING_STUDENT_LINK_INVITATION_INDEX = 'organization_student_pending_unique';
instituteStudentLinkInvitationSchema.index(
  { organizationId: 1, studentId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: InstituteStudentLinkInvitationStatus.PENDING },
    name: PENDING_STUDENT_LINK_INVITATION_INDEX,
  }
);
instituteStudentLinkInvitationSchema.index({ organizationId: 1, studentId: 1, createdAt: -1 });

export default mongoose.model<IInstituteStudentLinkInvitation>('InstituteStudentLinkInvitation', instituteStudentLinkInvitationSchema);
