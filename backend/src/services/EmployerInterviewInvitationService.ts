import crypto from 'crypto';
import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import EmployerJob from '../models/EmployerJob.model';
import { EmployerJobStatus } from '../constants/employerJob';
import EmployerCandidate from '../models/EmployerCandidate.model';
import { EmployerCandidateStatus } from '../constants/employerCandidate';
import EmployerJobApplication from '../models/EmployerJobApplication.model';
import { EmployerJobApplicationStatus } from '../constants/employerJobApplication';
import { employerInterviewBlueprintService } from './EmployerInterviewBlueprintService';
import { EmployerInterviewBlueprintStatus } from '../constants/employerInterviewBlueprint';
import { employerInterviewCompetencyRubricService } from './EmployerInterviewCompetencyRubricService';
import EmployerInterviewInvitation from '../models/EmployerInterviewInvitation.model';
import {
  EmployerInterviewInvitationStatus,
  MIN_EXPIRY_DAYS,
  MAX_EXPIRY_DAYS,
  DEFAULT_EXPIRY_DAYS,
  MAX_INVITATION_MESSAGE_LENGTH,
} from '../constants/employerInterviewInvitation';
import { OrganizationType, OrganizationStatus } from '../constants/organization';
import { OrganizationMemberRole } from '../constants/organizationMember';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { employerIntegrationEventService } from './EmployerIntegrationEventService';
import { organizationProvisioningAuditService } from './OrganizationProvisioningAuditService';
import { transactionalEmailService } from './TransactionalEmailService';
import { renderEmployerInterviewInvitationEmail } from '../emails/templates';
import { EmailTemplateCode } from '../constants/email';
import { EmailDelivery } from '../models/EmailDelivery.model';
import { env } from '../config/environment';
import { ApiError } from '../utils/ApiError';

interface CreateInvitationFields {
  expiresInDays?: number;
  message?: string;
}

interface JobRef {
  _id: Types.ObjectId;
  status: EmployerJobStatus;
}
interface CandidateRef {
  _id: Types.ObjectId;
  status: EmployerCandidateStatus;
}

/**
 * Secure employer interview invitation (20C) — creates and manages a
 * hashed-token invitation for a shortlisted application with a completed
 * 20A blueprint + 20B rubric. Reuses the EXISTING 20A/20B "current
 * applicable" resolution methods rather than re-deriving that logic a
 * third/fourth time. No email is sent, no interview session/answer
 * capture happens here, and there is no public token-consumption endpoint
 * yet (20D). The raw token is generated with `crypto.randomBytes(32)` and
 * hashed with SHA-256 before persistence — mirroring the existing
 * `OrganizationInvitationService` convention exactly, except base64url-
 * encoded (rather than hex) since this token is designed to be embedded
 * directly in a URL path segment.
 */
export class EmployerInterviewInvitationService {
  /** GET .../interview-invitation — the invitation for the CURRENT applicable blueprint, or null if none exists for it. Read-only, so an archived organization/application remains readable. */
  async getCurrentInvitation(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    applicationId: string
  ): Promise<Record<string, unknown> | null> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_VIEW);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const application = await EmployerJobApplication.findOne({ _id: applicationId, organizationId: organization._id }).select('_id');
    if (!application) {
      throw new ApiError(404, 'Application not found');
    }

    const blueprintDetail = await employerInterviewBlueprintService.getCurrentBlueprint(organizationId, actingRole, applicationId);
    if (!blueprintDetail || blueprintDetail.status !== EmployerInterviewBlueprintStatus.COMPLETED) {
      return null;
    }

    const invitation = await EmployerInterviewInvitation.findOne({
      organizationId: organization._id,
      applicationId: application._id,
      blueprintId: new Types.ObjectId(blueprintDetail.id as string),
    });
    if (!invitation) {
      return null;
    }

    await this.lazilyExpire(invitation);
    const detail = this.toDetail(invitation.toObject());
    detail.emailDeliveryStatus = await this.getLatestDeliveryStatus(invitation._id.toString());
    return detail;
  }

  /** Safe, HR-facing delivery state only (never provider internals) — the most recent EmailDelivery for this invitation, if any. */
  private async getLatestDeliveryStatus(invitationId: string): Promise<string | null> {
    const delivery = await EmailDelivery.findOne({ relatedEntityType: 'EmployerInterviewInvitation', relatedEntityId: invitationId })
      .sort({ createdAt: -1 })
      .select('status');
    return delivery?.status ?? null;
  }

  /**
   * POST .../interview-invitation — creates a brand-new ACTIVE invitation
   * for the CURRENT applicable blueprint. If an invitation already exists
   * for that exact {applicationId, blueprintId}: active/accepted are
   * rejected outright; expired/revoked direct the caller to the dedicated
   * regenerate endpoint rather than silently issuing a new token here.
   * `invitedEmail`/`invitedName` are ALWAYS derived from the candidate's
   * own record — never accepted from the request body.
   */
  /** `actorUserId` optional so existing call sites keep compiling; audit is skipped (not failed) if omitted. Also covers `bulkCreateInvitations`, which loops this same method — no separate bulk-summary audit needed, each invitation gets its own row. */
  async createInvitation(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    actorMembershipId: string,
    applicationId: string,
    fields: CreateInvitationFields,
    actorUserId?: string
  ): Promise<{ invitation: Record<string, unknown>; token: string }> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const application = await EmployerJobApplication.findOne({ _id: applicationId, organizationId: organization._id });
    if (!application) {
      throw new ApiError(404, 'Application not found');
    }
    if (application.status !== EmployerJobApplicationStatus.SHORTLISTED) {
      throw new ApiError(409, 'Shortlist this candidate before creating an interview invitation');
    }
    await this.assertReferencedEntitiesMutable(organization._id, application.jobId, application.candidateId);

    const blueprintDetail = await employerInterviewBlueprintService.getCurrentBlueprint(organizationId, actingRole, applicationId);
    if (!blueprintDetail || blueprintDetail.status !== EmployerInterviewBlueprintStatus.COMPLETED) {
      throw new ApiError(409, 'Generate a completed interview blueprint before creating an interview invitation');
    }
    const rubricDetail = await employerInterviewCompetencyRubricService.getCurrentRubric(organizationId, actingRole, applicationId);
    if (!rubricDetail) {
      throw new ApiError(409, 'Generate an evaluation rubric before creating an interview invitation');
    }

    const candidate = await EmployerCandidate.findOne({ _id: application.candidateId, organizationId: organization._id });
    if (!candidate) {
      throw new ApiError(404, 'Candidate not found');
    }

    const blueprintId = new Types.ObjectId(blueprintDetail.id as string);
    const rubricId = new Types.ObjectId(rubricDetail.id as string);

    const existing = await EmployerInterviewInvitation.findOne({ organizationId: organization._id, applicationId: application._id, blueprintId });
    if (existing) {
      await this.lazilyExpire(existing);
      this.assertCanCreateOverExisting(existing.status);
    }

    const expiresAt = this.computeExpiresAt(fields.expiresInDays);
    const { token, tokenHash } = this.generateToken();
    const invitedName = `${candidate.firstName} ${candidate.lastName}`.trim();

    try {
      const created = await EmployerInterviewInvitation.create({
        organizationId: organization._id,
        applicationId: application._id,
        jobId: application.jobId,
        candidateId: candidate._id,
        blueprintId,
        rubricId,
        status: EmployerInterviewInvitationStatus.ACTIVE,
        tokenHash,
        expiresAt,
        invitedEmail: candidate.email,
        invitedName: invitedName || undefined,
        message: this.cleanMessage(fields.message),
        createdByMembershipId: new Types.ObjectId(actorMembershipId),
      });

      // Best-effort (31D) — emitEvent never throws.
      await employerIntegrationEventService.emitEvent({
        organizationId: organization._id,
        eventType: 'interview_invited',
        applicationId: application._id,
        jobId: application.jobId,
        sourceArtifactType: 'EmployerInterviewInvitation',
        sourceArtifactId: created._id.toString(),
      });

      await this.sendInvitationEmail(organization, created, application.jobId, token);

      await organizationProvisioningAuditService.record('bulk_assignment_created', {
        actorUserId,
        organizationId,
        targetUserId: undefined,
        metadata: { applicationId, candidateId: candidate._id.toString(), jobId: application.jobId.toString(), invitationId: created._id.toString() },
      });

      return { invitation: this.toDetail(created.toObject()), token };
    } catch (error: any) {
      if (error?.code !== 11000) {
        throw error;
      }
      // Concurrent duplicate — inspect whatever the racer actually created.
      const winner = await EmployerInterviewInvitation.findOne({ organizationId: organization._id, applicationId: application._id, blueprintId });
      if (!winner) {
        throw new ApiError(409, 'An interview invitation is already being created — please try again shortly');
      }
      await this.lazilyExpire(winner);
      this.assertCanCreateOverExisting(winner.status);
      throw new ApiError(409, 'An interview invitation already exists for this application');
    }
  }

  /**
   * PR-PEOPLE-2 §16 — bulk interview-invitation creation across MULTIPLE
   * applications in one call. Deliberately NOT a new grouping/assignment
   * concept: this loops over the exact same, already-tested
   * `createInvitation` (same permission check, same
   * shortlisted-application + completed-blueprint + completed-rubric
   * preconditions, same tenant-scoping, same duplicate-invitation
   * handling) — it only adds per-application error isolation and result
   * aggregation, mirroring
   * `InstituteStudentInterviewAssignmentService.assignInterview`'s own
   * bulk-loop pattern exactly. `applicationIds` selects candidates
   * indirectly (an invitation is fundamentally per-application, not
   * per-candidate) — "selected candidates" in the UI maps onto "their
   * current applications" here.
   */
  async bulkCreateInvitations(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    actorMembershipId: string,
    applicationIds: string[],
    fields: CreateInvitationFields,
    actorUserId?: string
  ): Promise<{
    total: number;
    invited: number;
    failed: number;
    results: Array<{ applicationId: string; status: 'invited' | 'failed'; invitationId?: string; error?: string }>;
  }> {
    if (!Array.isArray(applicationIds) || applicationIds.length === 0) {
      throw new ApiError(400, 'applicationIds must be a non-empty array');
    }
    const MAX_BULK_INVITATIONS = 200;
    if (applicationIds.length > MAX_BULK_INVITATIONS) {
      throw new ApiError(400, `applicationIds cannot exceed ${MAX_BULK_INVITATIONS} items per request`);
    }

    // Dedupe — the same applicationId listed twice is processed (and reported) once.
    const uniqueApplicationIds = Array.from(new Set(applicationIds));

    const results: Array<{ applicationId: string; status: 'invited' | 'failed'; invitationId?: string; error?: string }> = [];
    let invited = 0;
    let failed = 0;

    for (const applicationId of uniqueApplicationIds) {
      try {
        const { invitation } = await this.createInvitation(organizationId, actingRole, actorMembershipId, applicationId, fields, actorUserId);
        results.push({ applicationId, status: 'invited', invitationId: invitation.id as string });
        invited += 1;
      } catch (error: any) {
        const message = error instanceof ApiError ? error.message : 'Failed to create this invitation';
        results.push({ applicationId, status: 'failed', error: message });
        failed += 1;
      }
    }

    return { total: uniqueApplicationIds.length, invited, failed, results };
  }

  /**
   * POST .../interview-invitation/regenerate — requires the existing
   * invitation for the CURRENT blueprint to be expired or revoked (never
   * active or accepted). Updates that SAME row in place with a brand-new
   * token/expiry (never creates a second row for the same
   * {applicationId, blueprintId} — the unique index wouldn't allow it
   * anyway) and returns the new raw token once.
   */
  async regenerateInvitation(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    applicationId: string
  ): Promise<{ invitation: Record<string, unknown>; token: string }> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const application = await EmployerJobApplication.findOne({ _id: applicationId, organizationId: organization._id });
    if (!application) {
      throw new ApiError(404, 'Application not found');
    }
    if (application.status !== EmployerJobApplicationStatus.SHORTLISTED) {
      throw new ApiError(409, 'Shortlist this candidate before regenerating an interview invitation');
    }
    await this.assertReferencedEntitiesMutable(organization._id, application.jobId, application.candidateId);

    const blueprintDetail = await employerInterviewBlueprintService.getCurrentBlueprint(organizationId, actingRole, applicationId);
    if (!blueprintDetail || blueprintDetail.status !== EmployerInterviewBlueprintStatus.COMPLETED) {
      throw new ApiError(409, 'A completed interview blueprint is required to regenerate an interview invitation');
    }
    const rubricDetail = await employerInterviewCompetencyRubricService.getCurrentRubric(organizationId, actingRole, applicationId);
    if (!rubricDetail) {
      throw new ApiError(409, 'An evaluation rubric is required to regenerate an interview invitation');
    }

    const blueprintId = new Types.ObjectId(blueprintDetail.id as string);
    const invitation = await EmployerInterviewInvitation.findOne({ organizationId: organization._id, applicationId: application._id, blueprintId });
    if (!invitation) {
      throw new ApiError(409, 'No interview invitation exists to regenerate — create one first');
    }

    await this.lazilyExpire(invitation);

    if (invitation.status === EmployerInterviewInvitationStatus.ACTIVE) {
      throw new ApiError(409, 'Invitation is already active');
    }
    if (invitation.status === EmployerInterviewInvitationStatus.ACCEPTED) {
      throw new ApiError(409, 'Cannot regenerate an accepted invitation');
    }

    // QA-BL-470 (QA-6C2): the reissued link goes to the candidate record's CURRENT address and is bound to it, exactly
    // like a new invitation (invitedEmail is always derived from the record). Keeping the address of the original
    // invitation would email an address the employer has since corrected, and the claim (which requires the record's
    // current email) could then never succeed.
    const candidate = await EmployerCandidate.findOne({ _id: application.candidateId, organizationId: organization._id });
    if (!candidate) {
      throw new ApiError(404, 'Candidate not found');
    }
    const invitedName = `${candidate.firstName} ${candidate.lastName}`.trim();
    invitation.invitedEmail = candidate.email;
    invitation.invitedName = invitedName || undefined;

    const { token, tokenHash } = this.generateToken();
    invitation.tokenHash = tokenHash;
    invitation.expiresAt = this.computeExpiresAt(undefined);
    invitation.status = EmployerInterviewInvitationStatus.ACTIVE;
    invitation.acceptedAt = undefined;
    invitation.revokedAt = undefined;
    invitation.sentAt = undefined;
    await invitation.save();

    await this.sendInvitationEmail(organization, invitation, application.jobId, token);

    return { invitation: this.toDetail(invitation.toObject()), token };
  }

  /**
   * POST .../interview-invitation/retry-email — re-attempts sending the
   * CURRENT active invitation's most recent delivery immediately, without
   * rotating the token or creating a new invitation row. Only meaningful
   * while that delivery is still retryable (queued, or recently failed
   * with attempts remaining); the raw token itself is never persisted, so
   * a delivery that already succeeded or was permanently exhausted cannot
   * be resent this way — the caller should use regenerate instead.
   */
  async retryInvitationEmail(organizationId: string, actingRole: OrganizationMemberRole, applicationId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const application = await EmployerJobApplication.findOne({ _id: applicationId, organizationId: organization._id });
    if (!application) {
      throw new ApiError(404, 'Application not found');
    }

    const blueprintDetail = await employerInterviewBlueprintService.getCurrentBlueprint(organizationId, actingRole, applicationId);
    if (!blueprintDetail) {
      throw new ApiError(404, 'Interview invitation not found');
    }
    const blueprintId = new Types.ObjectId(blueprintDetail.id as string);

    const invitation = await EmployerInterviewInvitation.findOne({ organizationId: organization._id, applicationId: application._id, blueprintId });
    if (!invitation) {
      throw new ApiError(404, 'Interview invitation not found');
    }
    if (invitation.status !== EmployerInterviewInvitationStatus.ACTIVE) {
      throw new ApiError(409, `Cannot retry email for an invitation with status "${invitation.status}"`);
    }

    const delivery = await EmailDelivery.findOne({
      relatedEntityType: 'EmployerInterviewInvitation',
      relatedEntityId: invitation._id.toString(),
    })
      .sort({ createdAt: -1 })
      .select('+pendingContent');

    if (!delivery || (delivery.status !== 'queued' && delivery.status !== 'failed') || !delivery.pendingContent) {
      throw new ApiError(
        409,
        'There is no pending email to retry for this invitation — use "Regenerate" to send a new one'
      );
    }

    await transactionalEmailService.attemptSend(delivery);
    return this.toDetail(invitation.toObject());
  }

  /**
   * Best-effort — a delivery failure never blocks invitation creation. The
   * idempotency key is derived from the invitation id + its CURRENT
   * tokenHash, so a rotation (create-over-expired/revoked, or regenerate)
   * always sends a fresh email while a retried HTTP request for the exact
   * same rotation never double-sends. `sentAt` is set on the invitation
   * itself only after the provider genuinely accepts the message.
   */
  private async sendInvitationEmail(
    organization: IOrganization,
    invitation: InstanceType<typeof EmployerInterviewInvitation>,
    jobId: Types.ObjectId,
    rawToken: string
  ): Promise<void> {
    try {
      const job = await EmployerJob.findOne({ _id: jobId, organizationId: organization._id }).select('title');
      const interviewUrl = `${env.frontendUrl.replace(/\/$/, '')}/candidate/interview-invite/${rawToken}`;
      const candidateFirstName = invitation.invitedName ? invitation.invitedName.split(' ')[0] : undefined;

      const { subject, html, text } = renderEmployerInterviewInvitationEmail({
        candidateFirstName,
        organizationName: organization.name,
        jobTitle: job?.title,
        invitationMessage: invitation.message,
        interviewUrl,
        expiresAt: invitation.expiresAt,
      });

      const delivery = await transactionalEmailService.sendTransactionalEmail({
        to: invitation.invitedEmail,
        templateCode: EmailTemplateCode.EMPLOYER_INTERVIEW_INVITATION,
        subject,
        html,
        text,
        idempotencyKey: `candidate-interview-invite:${invitation._id.toString()}:${invitation.tokenHash}`,
        relatedEntityType: 'EmployerInterviewInvitation',
        relatedEntityId: invitation._id.toString(),
      });

      if (delivery.status === 'sent' || delivery.status === 'delivered') {
        invitation.sentAt = new Date();
        await invitation.save();
      }
    } catch (error) {
      console.error('[EmployerInterviewInvitationService] Failed to enqueue interview invitation email', {
        invitationId: invitation._id.toString(),
      });
    }
  }

  /** POST .../interview-invitation/revoke — allowed only from ACTIVE. No hard delete, ever. */
  async revokeInvitation(organizationId: string, actingRole: OrganizationMemberRole, applicationId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const application = await EmployerJobApplication.findOne({ _id: applicationId, organizationId: organization._id });
    if (!application) {
      throw new ApiError(404, 'Application not found');
    }
    await this.assertReferencedEntitiesMutable(organization._id, application.jobId, application.candidateId);

    const blueprintDetail = await employerInterviewBlueprintService.getCurrentBlueprint(organizationId, actingRole, applicationId);
    if (!blueprintDetail) {
      throw new ApiError(404, 'Interview invitation not found');
    }
    const blueprintId = new Types.ObjectId(blueprintDetail.id as string);

    const invitation = await EmployerInterviewInvitation.findOne({ organizationId: organization._id, applicationId: application._id, blueprintId });
    if (!invitation) {
      throw new ApiError(404, 'Interview invitation not found');
    }

    await this.lazilyExpire(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACTIVE) {
      throw new ApiError(409, `Cannot revoke an invitation with status "${invitation.status}"`);
    }

    invitation.status = EmployerInterviewInvitationStatus.REVOKED;
    invitation.revokedAt = new Date();
    await invitation.save();

    return this.toDetail(invitation.toObject());
  }

  /** ACTIVE and past its own expiry is treated/persisted as EXPIRED on every read/mutate access path — never relies on the frontend's clock, and centralized here exactly once. */
  private async lazilyExpire(invitation: InstanceType<typeof EmployerInterviewInvitation>): Promise<void> {
    if (invitation.status === EmployerInterviewInvitationStatus.ACTIVE && invitation.expiresAt < new Date()) {
      invitation.status = EmployerInterviewInvitationStatus.EXPIRED;
      await invitation.save();
    }
  }

  private assertCanCreateOverExisting(status: EmployerInterviewInvitationStatus): void {
    if (status === EmployerInterviewInvitationStatus.ACTIVE) {
      throw new ApiError(409, 'Invitation already active');
    }
    if (status === EmployerInterviewInvitationStatus.ACCEPTED) {
      throw new ApiError(409, 'Invitation already accepted');
    }
    if (status === EmployerInterviewInvitationStatus.EXPIRED || status === EmployerInterviewInvitationStatus.REVOKED) {
      throw new ApiError(409, 'This invitation has expired or been revoked — use the regenerate endpoint to create a new one');
    }
  }

  /** `crypto.randomBytes(32)` base64url-encoded raw token (URL-path-safe) + SHA-256 hex digest — same primitives as the existing OrganizationInvitationService, only the raw-token encoding differs since this one is designed to sit directly in a URL path segment. */
  private generateToken(): { token: string; tokenHash: string } {
    const token = crypto.randomBytes(32).toString('base64url');
    return { token, tokenHash: this.hashToken(token) };
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private computeExpiresAt(expiresInDays?: number): Date {
    let days = DEFAULT_EXPIRY_DAYS;
    if (expiresInDays !== undefined) {
      if (typeof expiresInDays !== 'number' || !Number.isFinite(expiresInDays) || expiresInDays < MIN_EXPIRY_DAYS || expiresInDays > MAX_EXPIRY_DAYS) {
        throw new ApiError(400, `expiresInDays must be between ${MIN_EXPIRY_DAYS} and ${MAX_EXPIRY_DAYS}`);
      }
      days = Math.floor(expiresInDays);
    }
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  }

  private cleanMessage(message?: string): string | undefined {
    if (typeof message !== 'string') return undefined;
    const trimmed = message.trim();
    return trimmed ? trimmed.slice(0, MAX_INVITATION_MESSAGE_LENGTH) : undefined;
  }

  /** Mirrors EmployerJobApplicationService's own `assertReferencedEntitiesMutable` exactly — only an ARCHIVED job/candidate blocks a mutation; a merely CLOSED job does not. */
  private async assertReferencedEntitiesMutable(organizationId: Types.ObjectId, jobId: Types.ObjectId, candidateId: Types.ObjectId): Promise<void> {
    const [job, candidate] = await Promise.all([
      EmployerJob.findOne({ _id: jobId, organizationId }).select('status').lean<JobRef>(),
      EmployerCandidate.findOne({ _id: candidateId, organizationId }).select('status').lean<CandidateRef>(),
    ]);
    if (job?.status === EmployerJobStatus.ARCHIVED) {
      throw new ApiError(409, 'This job is archived — mutation is disabled');
    }
    if (candidate?.status === EmployerCandidateStatus.ARCHIVED) {
      throw new ApiError(409, 'This candidate is archived — mutation is disabled');
    }
  }

  private async getOrganizationById(organizationId: string): Promise<IOrganization> {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new ApiError(404, 'Organization not found');
    }
    return organization;
  }

  private assertHasPermission(role: OrganizationMemberRole, permission: OrganizationPermission): void {
    if (!hasOrganizationPermission(role, permission)) {
      throw new ApiError(403, 'You do not have permission to perform this action');
    }
  }

  /**
   * ARCHIVED and SUSPENDED both block invitation create/regenerate/revoke (D6). QA-BL-016: a suspended organization
   * cannot start new assessments — the route guard already refuses `interviews:manage` for a suspended organization;
   * this is the service-level defense in depth for any other caller (e.g. bulkCreateInvitations loops createInvitation).
   */
  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(409, 'Organization is archived');
    }
    if (organization.status === OrganizationStatus.SUSPENDED) {
      throw new ApiError(409, 'Organization is suspended');
    }
  }

  /** Type guard — interview invitations don't apply to an institute org. */
  private assertIsCompany(organization: IOrganization): void {
    if (organization.type !== OrganizationType.COMPANY) {
      throw new ApiError(400, 'This organization is not a company');
    }
  }

  /** Never exposes tokenHash or any storage/internal secret — the raw token is returned ONLY from create/regenerate, never persisted, never re-derivable from this shape. */
  private toDetail(doc: any): Record<string, unknown> {
    return {
      id: doc._id.toString(),
      applicationId: doc.applicationId.toString(),
      jobId: doc.jobId.toString(),
      candidateId: doc.candidateId.toString(),
      blueprintId: doc.blueprintId.toString(),
      rubricId: doc.rubricId.toString(),
      status: doc.status,
      invitedEmail: doc.invitedEmail,
      invitedName: doc.invitedName,
      message: doc.message,
      expiresAt: doc.expiresAt,
      sentAt: doc.sentAt,
      acceptedAt: doc.acceptedAt,
      revokedAt: doc.revokedAt,
      createdByMembershipId: doc.createdByMembershipId.toString(),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }
}

export const employerInterviewInvitationService = new EmployerInterviewInvitationService();
