/**
 * QA-6B student consent flow (QA-BL-009 follow-up). An institute asks the owner of an existing EnterSkill account to
 * link it to the institute's student record; the link is written only when the account holder accepts.
 */
export enum InstituteStudentLinkInvitationStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  DECLINED = 'declined',
  REVOKED = 'revoked',
  EXPIRED = 'expired',
}

/** Same window as an organization invitation (INVITATION_EXPIRY_MS). */
export const STUDENT_LINK_INVITATION_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/** Stable error codes of the student link invitation flow. */
export const StudentLinkInvitationErrorCode = {
  /** The student record is already linked to an account. */
  ALREADY_LINKED: 'STUDENT_ALREADY_LINKED',
  /** The student record has no email to send the invitation to. */
  NO_EMAIL: 'STUDENT_EMAIL_REQUIRED',
  /** A pending invitation already exists for this student record (use resend). */
  PENDING_EXISTS: 'STUDENT_LINK_INVITATION_PENDING',
  /** No pending invitation exists (resend/revoke). */
  NOT_PENDING: 'STUDENT_LINK_INVITATION_NOT_PENDING',
  /** The signed-in account's verified email is not the invited email. */
  EMAIL_MISMATCH: 'STUDENT_LINK_EMAIL_MISMATCH',
  /** The invitation can no longer be used (accepted, declined, revoked, or the record changed). */
  NOT_USABLE: 'STUDENT_LINK_INVITATION_NOT_USABLE',
  /** The institute is suspended or archived. */
  INSTITUTE_UNAVAILABLE: 'STUDENT_LINK_INSTITUTE_UNAVAILABLE',
} as const;
