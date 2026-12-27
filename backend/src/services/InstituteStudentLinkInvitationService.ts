import crypto from 'crypto';
import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import InstituteStudent from '../models/InstituteStudent.model';
import InstituteStudentLinkInvitation, {
  IInstituteStudentLinkInvitation,
  PENDING_STUDENT_LINK_INVITATION_INDEX,
} from '../models/InstituteStudentLinkInvitation.model';
import { User } from '../models/user.model';
import { isDuplicateKeyError } from '../middleware/errorHandler';
import { OrganizationStatus, OrganizationType } from '../constants/organization';
import { OrganizationMemberRole } from '../constants/organizationMember';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { InstituteStudentStatus } from '../constants/instituteStudent';
import {
  InstituteStudentLinkInvitationStatus as Status,
  STUDENT_LINK_INVITATION_EXPIRY_MS,
  StudentLinkInvitationErrorCode as Code,
} from '../constants/instituteStudentLinkInvitation';
import { EmailTemplateCode } from '../constants/email';
import { renderStudentLinkInvitationEmail } from '../emails/templates';
import { transactionalEmailService } from './TransactionalEmailService';
import { organizationProvisioningAuditService } from './OrganizationProvisioningAuditService';
import { ApiError } from '../utils/ApiError';
import { env } from '../config/environment';

const EMAIL_MISMATCH_MESSAGE =
  'This invitation was sent to a different email address. Sign in with the invited email address to respond.';
const NOT_USABLE_MESSAGE = 'This invitation can no longer be used. Ask your institute to send a new one.';
const INSTITUTE_UNAVAILABLE_MESSAGE = 'This institute is not available right now, so the invitation cannot be accepted.';

/** The person responding to an invitation, as resolved by `protect` + `requireVerifiedEmail`. */
interface Respondent {
  userId: string;
}

/**
 * QA-6B student consent flow (QA-BL-009 follow-up, approved). An institute (organization:update, the existing
 * student-management permission) invites the owner of an existing EnterSkill account to link it to an UNLINKED
 * student record; the account holder accepts (or declines) while signed in with the invited, verified address.
 *
 * Direct linking (InstituteStudentService.linkUser) is unchanged: it still links only accounts this institute
 * created, and refuses a person's own account with EXISTING_ACCOUNT_CONSENT_REQUIRED — this flow is how that consent
 * is now obtained. Tokens follow OrganizationInvitation: random 32 bytes, only the SHA-256 hash stored, 7-day expiry,
 * single use (a conditional PENDING -> ACCEPTED/DECLINED update), rotated on resend. The email goes through the
 * captured TransactionalEmailService (category transactional_service, so deletion/bounce suppressions apply).
 */
export class InstituteStudentLinkInvitationService {
  // ---------------------------------------------------------------- institute side

  /** Latest invitation of the student record (or null) — status for the student detail page. */
  async getLatestForStudent(organizationId: string, actingRole: OrganizationMemberRole, studentId: string): Promise<Record<string, unknown> | null> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_VIEW);
    this.assertHasPermission(actingRole, OrganizationPermission.CANDIDATES_VIEW); // QA-BL-434
    const organization = await this.loadInstitute(organizationId);
    await this.loadStudent(organization, studentId);
    const latest = await InstituteStudentLinkInvitation.findOne({ organizationId: organization._id, studentId })
      .sort({ createdAt: -1, _id: -1 });
    if (!latest) return null;
    await this.lazilyExpire(latest);
    return this.toInstituteDetail(latest);
  }

  async sendInvitation(organizationId: string, actingRole: OrganizationMemberRole, studentId: string, actorUserId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.loadInstitute(organizationId);
    this.assertOrganizationMutable(organization);
    const student = await this.loadInvitableStudent(organization, studentId);

    const pending = await this.findPending(organization._id, student._id);
    if (pending) {
      throw new ApiError(409, 'An invitation is already pending for this student. Resend or revoke it instead.', undefined, Code.PENDING_EXISTS);
    }

    const { token, tokenHash } = this.generateToken();
    const now = new Date();
    let invitation: IInstituteStudentLinkInvitation;
    try {
      invitation = await InstituteStudentLinkInvitation.create({
        organizationId: organization._id,
        studentId: student._id,
        email: student.email,
        status: Status.PENDING,
        tokenHash,
        expiresAt: new Date(now.getTime() + STUDENT_LINK_INVITATION_EXPIRY_MS),
        invitedByUserId: new Types.ObjectId(actorUserId),
        lastSentAt: now,
        sendCount: 1,
      });
    } catch (error) {
      if (this.isPendingConflict(error)) {
        throw new ApiError(409, 'An invitation is already pending for this student. Resend or revoke it instead.', undefined, Code.PENDING_EXISTS);
      }
      throw error;
    }

    await this.sendEmail(organization, invitation, token);
    await organizationProvisioningAuditService.record('student_link_invited', {
      actorUserId,
      organizationId: organization._id.toString(),
      metadata: { studentId: student._id.toString(), invitationId: invitation._id.toString() },
    });
    return this.toInstituteDetail(invitation);
  }

  /** Rotates the pending invitation's token and expiry (the previous link stops working) and emails it again. */
  async resendInvitation(organizationId: string, actingRole: OrganizationMemberRole, studentId: string, actorUserId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.loadInstitute(organizationId);
    this.assertOrganizationMutable(organization);
    const student = await this.loadInvitableStudent(organization, studentId);

    const { token, tokenHash } = this.generateToken();
    const now = new Date();
    const rotated = await InstituteStudentLinkInvitation.findOneAndUpdate(
      { organizationId: organization._id, studentId: student._id, status: Status.PENDING, expiresAt: { $gt: now } },
      {
        $set: { tokenHash, email: student.email, expiresAt: new Date(now.getTime() + STUDENT_LINK_INVITATION_EXPIRY_MS), lastSentAt: now },
        $inc: { sendCount: 1 },
      },
      { new: true }
    );
    if (!rotated) {
      await this.expireStalePending(organization._id, student._id);
      throw new ApiError(409, 'There is no pending invitation to resend. Send a new invitation instead.', undefined, Code.NOT_PENDING);
    }

    await this.sendEmail(organization, rotated, token);
    await organizationProvisioningAuditService.record('student_link_resent', {
      actorUserId,
      organizationId: organization._id.toString(),
      metadata: { studentId: student._id.toString(), invitationId: rotated._id.toString() },
    });
    return this.toInstituteDetail(rotated);
  }

  async revokeInvitation(organizationId: string, actingRole: OrganizationMemberRole, studentId: string, actorUserId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.loadInstitute(organizationId);
    this.assertOrganizationMutable(organization);
    const student = await this.loadStudent(organization, studentId);

    const revoked = await InstituteStudentLinkInvitation.findOneAndUpdate(
      { organizationId: organization._id, studentId: student._id, status: Status.PENDING },
      { $set: { status: Status.REVOKED, revokedAt: new Date() } },
      { new: true }
    );
    if (!revoked) {
      throw new ApiError(409, 'There is no pending invitation to revoke.', undefined, Code.NOT_PENDING);
    }
    await organizationProvisioningAuditService.record('student_link_revoked', {
      actorUserId,
      organizationId: organization._id.toString(),
      metadata: { studentId: student._id.toString(), invitationId: revoked._id.toString() },
    });
    return this.toInstituteDetail(revoked);
  }

  // ---------------------------------------------------------------- account-holder side

  /** Public preview by token. Never exposes the full email, the student record or any internal ID. */
  async getByToken(rawToken: string): Promise<Record<string, unknown>> {
    const invitation = await this.loadUsableByToken(rawToken);
    const organization = await Organization.findById(invitation.organizationId).select('name type status');
    this.assertInstituteAvailable(organization);
    return {
      institute: { name: organization!.name },
      email: this.maskEmail(invitation.email),
      expiresAt: invitation.expiresAt,
    };
  }

  /**
   * Accept: the respondent is signed in, active and verified (route guards), their CURRENT account email equals the
   * invited email (proof of ownership of that address), the token is pending and unexpired, the institute is active,
   * and the student record is still active, unlinked and still carries the invited email. The token is claimed first
   * (one conditional update: concurrent accepts — first wins), then the student is linked with a conditional update
   * (unlinked only; the partial unique {organizationId,userId} index stops one account holding two records). If the
   * link cannot be written the claim is undone, so the invitation never says "accepted" for a link that does not exist.
   */
  async acceptInvitation(rawToken: string, respondent: Respondent): Promise<Record<string, unknown>> {
    const invitation = await this.loadUsableByToken(rawToken);
    await this.assertRespondentOwnsInvitedEmail(invitation, respondent);
    const organization = await Organization.findById(invitation.organizationId);
    this.assertInstituteAvailable(organization);

    const student = await InstituteStudent.findOne({ _id: invitation.studentId, organizationId: invitation.organizationId });
    if (!student || student.status !== InstituteStudentStatus.ACTIVE || (student.email ?? '').toLowerCase() !== invitation.email) {
      throw new ApiError(409, NOT_USABLE_MESSAGE, undefined, Code.NOT_USABLE);
    }
    if (student.userId) {
      throw new ApiError(409, 'This student record is already linked to an account.', undefined, Code.ALREADY_LINKED);
    }

    const userObjectId = new Types.ObjectId(respondent.userId);
    const now = new Date();
    const claimed = await InstituteStudentLinkInvitation.findOneAndUpdate(
      { _id: invitation._id, status: Status.PENDING, expiresAt: { $gt: now } },
      { $set: { status: Status.ACCEPTED, acceptedByUserId: userObjectId, acceptedAt: now } },
      { new: true }
    );
    if (!claimed) {
      throw new ApiError(409, 'This invitation has already been used.', undefined, Code.NOT_USABLE);
    }

    let linked;
    try {
      linked = await InstituteStudent.findOneAndUpdate(
        { _id: student._id, organizationId: organization!._id, status: InstituteStudentStatus.ACTIVE, $or: [{ userId: null }, { userId: { $exists: false } }] },
        { $set: { userId: userObjectId } },
        { new: true }
      );
    } catch (error) {
      await this.undoAcceptClaim(claimed._id, userObjectId);
      if (isDuplicateKeyError(error)) {
        throw new ApiError(409, 'Your account is already linked to another student record of this institute.', undefined, Code.ALREADY_LINKED);
      }
      throw error;
    }
    if (!linked) {
      await this.undoAcceptClaim(claimed._id, userObjectId);
      throw new ApiError(409, 'This student record is already linked to an account.', undefined, Code.ALREADY_LINKED);
    }

    await organizationProvisioningAuditService.record('student_link_accepted', {
      actorUserId: respondent.userId,
      organizationId: organization!._id.toString(),
      targetUserId: respondent.userId,
      metadata: { studentId: student._id.toString(), invitationId: claimed._id.toString() },
    });
    return { institute: { id: organization!._id.toString(), name: organization!.name }, studentId: student._id.toString(), status: Status.ACCEPTED };
  }

  /** Decline: same identity proof as accept; allowed whatever the institute's status (it grants nothing). */
  async declineInvitation(rawToken: string, respondent: Respondent): Promise<Record<string, unknown>> {
    const invitation = await this.loadUsableByToken(rawToken);
    await this.assertRespondentOwnsInvitedEmail(invitation, respondent);

    const now = new Date();
    const declined = await InstituteStudentLinkInvitation.findOneAndUpdate(
      { _id: invitation._id, status: Status.PENDING, expiresAt: { $gt: now } },
      { $set: { status: Status.DECLINED, declinedByUserId: new Types.ObjectId(respondent.userId), declinedAt: now } },
      { new: true }
    );
    if (!declined) {
      throw new ApiError(409, 'This invitation has already been used.', undefined, Code.NOT_USABLE);
    }
    await organizationProvisioningAuditService.record('student_link_declined', {
      actorUserId: respondent.userId,
      organizationId: invitation.organizationId.toString(),
      targetUserId: respondent.userId,
      metadata: { studentId: invitation.studentId.toString(), invitationId: invitation._id.toString() },
    });
    return { status: Status.DECLINED };
  }

  // ---------------------------------------------------------------- helpers

  private async undoAcceptClaim(invitationId: Types.ObjectId, userId: Types.ObjectId): Promise<void> {
    await InstituteStudentLinkInvitation.updateOne(
      { _id: invitationId, status: Status.ACCEPTED, acceptedByUserId: userId },
      { $set: { status: Status.PENDING }, $unset: { acceptedByUserId: 1, acceptedAt: 1 } }
    );
  }

  private async assertRespondentOwnsInvitedEmail(invitation: IInstituteStudentLinkInvitation, respondent: Respondent): Promise<void> {
    const user = await User.findById(respondent.userId).select('email isVerified isActive isDeleted');
    if (!user || user.isDeleted || !user.isActive) {
      throw new ApiError(401, 'Not authorized to access this route');
    }
    if (!user.isVerified) {
      throw new ApiError(403, 'Please verify your email to continue', undefined, 'EMAIL_NOT_VERIFIED');
    }
    if ((user.email ?? '').trim().toLowerCase() !== invitation.email) {
      throw new ApiError(403, EMAIL_MISMATCH_MESSAGE, undefined, Code.EMAIL_MISMATCH);
    }
  }

  /** Token -> a PENDING, unexpired invitation, or the matching refusal (404 unknown, 410 expired, 409 used). */
  private async loadUsableByToken(rawToken: string): Promise<IInstituteStudentLinkInvitation> {
    const invitation = await InstituteStudentLinkInvitation.findOne({ tokenHash: this.hashToken(rawToken) });
    if (!invitation) {
      throw new ApiError(404, 'Invitation not found');
    }
    await this.lazilyExpire(invitation);
    if (invitation.status === Status.EXPIRED) {
      throw new ApiError(410, 'This invitation has expired. Ask your institute to send a new one.');
    }
    if (invitation.status !== Status.PENDING) {
      throw new ApiError(409, invitation.status === Status.ACCEPTED ? 'This invitation has already been accepted.' : NOT_USABLE_MESSAGE, undefined, Code.NOT_USABLE);
    }
    return invitation;
  }

  private assertInstituteAvailable(organization: IOrganization | null): void {
    if (!organization || organization.type !== OrganizationType.INSTITUTE || organization.status !== OrganizationStatus.ACTIVE) {
      throw new ApiError(409, INSTITUTE_UNAVAILABLE_MESSAGE, undefined, Code.INSTITUTE_UNAVAILABLE);
    }
  }

  private async loadInvitableStudent(organization: IOrganization, studentId: string) {
    const student = await this.loadStudent(organization, studentId);
    if (student.status !== InstituteStudentStatus.ACTIVE) {
      throw new ApiError(409, 'Reactivate this student before sending a link invitation.');
    }
    if (student.userId) {
      throw new ApiError(409, 'This student is already linked to an account.', undefined, Code.ALREADY_LINKED);
    }
    if (!student.email) {
      throw new ApiError(400, 'Add the student\'s email address before sending a link invitation.', undefined, Code.NO_EMAIL);
    }
    return student as typeof student & { email: string };
  }

  /** Tenant-scoped: never a bare findById(studentId). */
  private async loadStudent(organization: IOrganization, studentId: string) {
    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }
    return student;
  }

  private async loadInstitute(organizationId: string): Promise<IOrganization> {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new ApiError(404, 'Organization not found');
    }
    if (organization.type !== OrganizationType.INSTITUTE) {
      throw new ApiError(400, 'This organization is not an institute');
    }
    return organization;
  }

  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(409, 'Organization is archived');
    }
    if (organization.status === OrganizationStatus.SUSPENDED) {
      throw new ApiError(409, 'Organization is suspended');
    }
  }

  private assertHasPermission(role: OrganizationMemberRole, permission: OrganizationPermission): void {
    if (!hasOrganizationPermission(role, permission)) {
      throw new ApiError(403, 'You do not have permission to perform this action');
    }
  }

  private async findPending(organizationId: Types.ObjectId, studentId: Types.ObjectId): Promise<IInstituteStudentLinkInvitation | null> {
    const pending = await InstituteStudentLinkInvitation.findOne({ organizationId, studentId, status: Status.PENDING });
    if (!pending) return null;
    await this.lazilyExpire(pending);
    return pending.status === Status.PENDING ? pending : null;
  }

  private async expireStalePending(organizationId: Types.ObjectId, studentId: Types.ObjectId): Promise<void> {
    await InstituteStudentLinkInvitation.updateMany(
      { organizationId, studentId, status: Status.PENDING, expiresAt: { $lte: new Date() } },
      { $set: { status: Status.EXPIRED } }
    );
  }

  private async lazilyExpire(invitation: IInstituteStudentLinkInvitation): Promise<void> {
    if (invitation.status === Status.PENDING && invitation.expiresAt <= new Date()) {
      await InstituteStudentLinkInvitation.updateOne({ _id: invitation._id, status: Status.PENDING }, { $set: { status: Status.EXPIRED } });
      invitation.status = Status.EXPIRED;
    }
  }

  private isPendingConflict(error: unknown): boolean {
    if (!isDuplicateKeyError(error)) return false;
    const e = error as { keyPattern?: Record<string, unknown>; message?: string };
    if (e.keyPattern) return 'studentId' in e.keyPattern;
    return String(e.message ?? '').includes(PENDING_STUDENT_LINK_INVITATION_INDEX);
  }

  /** Best-effort like every invitation email: the invitation is valid without it; resend issues a new link. */
  private async sendEmail(organization: IOrganization, invitation: IInstituteStudentLinkInvitation, rawToken: string): Promise<void> {
    try {
      const acceptUrl = `${env.frontendUrl.replace(/\/$/, '')}/student-link/${rawToken}`;
      const { subject, html, text } = renderStudentLinkInvitationEmail({ instituteName: organization.name, acceptUrl, expiresAt: invitation.expiresAt });
      await transactionalEmailService.sendTransactionalEmail({
        to: invitation.email,
        templateCode: EmailTemplateCode.STUDENT_LINK_INVITATION,
        subject,
        html,
        text,
        idempotencyKey: `student-link-invite:${invitation._id.toString()}:${invitation.tokenHash}`,
        relatedEntityType: 'InstituteStudentLinkInvitation',
        relatedEntityId: invitation._id.toString(),
      });
    } catch (error) {
      console.error('[InstituteStudentLinkInvitationService] Failed to enqueue link invitation email', { invitationId: invitation._id.toString() });
    }
  }

  private generateToken(): { token: string; tokenHash: string } {
    const token = crypto.randomBytes(32).toString('hex');
    return { token, tokenHash: this.hashToken(token) };
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    if (!domain) return email;
    const visible = local.slice(0, 1) || '*';
    return `${visible}${'*'.repeat(Math.max(local.length - 1, 1))}@${domain}`;
  }

  /** Institute view: never the token or its hash. */
  private toInstituteDetail(invitation: IInstituteStudentLinkInvitation): Record<string, unknown> {
    return {
      id: invitation._id.toString(),
      studentId: invitation.studentId.toString(),
      email: invitation.email,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      lastSentAt: invitation.lastSentAt,
      sendCount: invitation.sendCount,
      acceptedAt: invitation.acceptedAt,
      declinedAt: invitation.declinedAt,
      revokedAt: invitation.revokedAt,
      createdAt: invitation.createdAt,
    };
  }
}

export const instituteStudentLinkInvitationService = new InstituteStudentLinkInvitationService();
