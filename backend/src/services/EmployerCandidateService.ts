import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import EmployerCandidate, { IEmployerCandidate } from '../models/EmployerCandidate.model';
import EmployerCandidateResumeSource from '../models/EmployerCandidateResumeSource.model';
import { PrivacyActionAudit } from '../models/PrivacyActionAudit.model';
import { EmployerCandidateSource, EmployerCandidateStatus, EMPLOYER_CANDIDATE_STATUS_TRANSITIONS } from '../constants/employerCandidate';
import { OrganizationType, OrganizationStatus } from '../constants/organization';
import { OrganizationMemberRole } from '../constants/organizationMember';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { ApiError } from '../utils/ApiError';
import { fileStorageService } from './FileStorageService';
import { organizationProvisioningAuditService } from './OrganizationProvisioningAuditService';
import { candidateIdentityLinkService } from './CandidateIdentityLinkService';
import {
  candidateAnonymizationService,
  anonymizedCandidateEmail,
  ANONYMIZED_FIRST_NAME,
  ANONYMIZED_LAST_NAME,
  isAnonymizedCandidate,
} from './CandidateAnonymizationService';
import { isReservedPlaceholderEmail } from '../utils/deletionPlaceholder';

/** QA-BL-137: stable code for an edit refused because the candidate has been anonymized. */
export const CANDIDATE_ANONYMIZED_ERROR_CODE = 'CANDIDATE_ANONYMIZED';

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 50;
const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ListCandidatesParams {
  page: number;
  limit: number;
  status?: EmployerCandidateStatus;
  source?: EmployerCandidateSource;
  search?: string;
}

interface CandidateFields {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  headline?: string;
  currentCompany?: string;
  currentTitle?: string;
  location?: string;
  // QA-5: `null` (update only; the create validators refuse it) clears an optional numeric field.
  totalExperienceYears?: number | null;
  linkedinUrl?: string;
  portfolioUrl?: string;
  githubUrl?: string;
  noticePeriodDays?: number | null;
  currentSalary?: number | null;
  expectedSalary?: number | null;
  salaryCurrency?: string;
  source?: EmployerCandidateSource;
  notes?: string;
  tags?: string[];
}

/**
 * Employer candidate profiles (18A). Authorization mirrors EmployerJobService
 * exactly: the `requireOrganizationPermission` middleware (8D) resolves the
 * caller's trusted role onto the request, and these methods take that
 * already-trusted `organizationId`/`actingRole`. Company-only: an INSTITUTE
 * organization gets 400 from every method here. Reads use CANDIDATES_VIEW (QA-BL-006);
 * mutations use INTERVIEWS_MANAGE. No resume upload/parsing, job/application
 * linkage, screening/ranking, or AI happens here — this is manually-entered
 * candidate metadata only.
 */
export class EmployerCandidateService {
  async getCandidates(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    params: ListCandidatesParams
  ): Promise<{
    candidates: Array<Record<string, unknown>>;
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    this.assertHasPermission(actingRole, OrganizationPermission.CANDIDATES_VIEW);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const filter: Record<string, unknown> = { organizationId: organization._id };
    if (params.status) filter.status = params.status;
    if (params.source) filter.source = params.source;

    const search = params.search?.trim();
    if (search) {
      // Escape regex metacharacters — this is a plain substring search, not a pattern language exposed to the caller.
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(escaped, 'i');
      filter.$or = [
        { firstName: pattern },
        { lastName: pattern },
        { email: pattern },
        { phone: pattern },
        { currentCompany: pattern },
        { currentTitle: pattern },
        { location: pattern },
      ];
    }

    const skip = (params.page - 1) * params.limit;
    const [candidates, total] = await Promise.all([
      EmployerCandidate.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(params.limit).lean(),
      EmployerCandidate.countDocuments(filter),
    ]);

    return {
      candidates: candidates.map((c) => this.toDetail(c)),
      pagination: { page: params.page, limit: params.limit, total, pages: Math.ceil(total / params.limit) },
    };
  }

  async getCandidateById(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    candidateId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.CANDIDATES_VIEW);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    // Tenant-scoped: never findById(candidateId) alone.
    const candidate = await EmployerCandidate.findOne({ _id: candidateId, organizationId: organization._id }).lean();
    if (!candidate) {
      throw new ApiError(404, 'Candidate not found');
    }
    return this.toDetail(candidate);
  }

  /** `actorUserId` optional so existing call sites keep compiling; audit is skipped (not failed) if omitted. */
  async createCandidate(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    creatorMembershipId: string,
    fields: CandidateFields,
    actorUserId?: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    const firstName = fields.firstName?.trim();
    const lastName = fields.lastName?.trim();
    if (!firstName) {
      throw new ApiError(400, 'firstName is required');
    }
    if (!lastName) {
      throw new ApiError(400, 'lastName is required');
    }
    const email = this.normalizeAndValidateEmail(fields.email);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);
    this.assertSalaryIntegrity(fields.currentSalary, fields.expectedSalary);

    try {
      const candidate = await EmployerCandidate.create({
        organizationId: organization._id,
        firstName,
        lastName,
        email,
        phone: fields.phone?.trim() || undefined,
        headline: fields.headline?.trim() || undefined,
        currentCompany: fields.currentCompany?.trim() || undefined,
        currentTitle: fields.currentTitle?.trim() || undefined,
        location: fields.location?.trim() || undefined,
        totalExperienceYears: fields.totalExperienceYears,
        linkedinUrl: fields.linkedinUrl?.trim() || undefined,
        portfolioUrl: fields.portfolioUrl?.trim() || undefined,
        githubUrl: fields.githubUrl?.trim() || undefined,
        noticePeriodDays: fields.noticePeriodDays,
        currentSalary: fields.currentSalary,
        expectedSalary: fields.expectedSalary,
        salaryCurrency: fields.salaryCurrency?.trim().toUpperCase() || undefined,
        source: fields.source ?? EmployerCandidateSource.MANUAL,
        // Always ACTIVE server-side — never accepted from the request body at all.
        status: EmployerCandidateStatus.ACTIVE,
        notes: fields.notes?.trim() || undefined,
        tags: this.cleanTags(fields.tags),
        createdByMembershipId: new Types.ObjectId(creatorMembershipId),
      } as Partial<IEmployerCandidate>);

      await organizationProvisioningAuditService.record('candidate_added', {
        actorUserId,
        organizationId,
        metadata: { candidateId: candidate._id.toString() },
      });

      return this.toDetail(candidate.toObject());
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ApiError(409, 'A candidate with this email already exists in this organization');
      }
      throw error;
    }
  }

  /**
   * PATCH-like merge despite the PUT route — status/organizationId/
   * createdByMembershipId/timestamps are never accepted here (rejected at
   * the route validator). The dedicated status endpoint is the only status
   * transition path. An archived candidate is read-only — restore it to
   * active first. An anonymized candidate is permanently read-only here
   * (409 CANDIDATE_ANONYMIZED, QA-BL-137).
   */
  async updateCandidate(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    candidateId: string,
    fields: CandidateFields
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new ApiError(400, 'At least one field is required');
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const candidate = await EmployerCandidate.findOne({ _id: candidateId, organizationId: organization._id });
    if (!candidate) {
      throw new ApiError(404, 'Candidate not found');
    }
    this.assertCandidateEditable(candidate.status);
    // QA-BL-137: an anonymized candidate is terminal for personal data — editing it would re-add personal data while
    // the row still reports anonymized: true. Decided by the shared explicit-state check (QA-BL-128), never by email.
    if (isAnonymizedCandidate(candidate)) {
      throw new ApiError(409, 'This candidate has been anonymized and can no longer be edited', undefined, CANDIDATE_ANONYMIZED_ERROR_CODE);
    }

    if (fields.firstName !== undefined) {
      const trimmed = fields.firstName.trim();
      if (!trimmed) throw new ApiError(400, 'firstName cannot be empty');
      candidate.firstName = trimmed;
    }
    if (fields.lastName !== undefined) {
      const trimmed = fields.lastName.trim();
      if (!trimmed) throw new ApiError(400, 'lastName cannot be empty');
      candidate.lastName = trimmed;
    }
    // Re-submitting the stored address unchanged (e.g. a full-form save of an anonymized candidate) is not a change.
    // QA-BL-046/047 (QA-6B): an email change moves the record away from the person who proved the old address, so
    // the durable link is removed in the same save; the new address must claim again with a new invitation.
    let unlinkedUserId: Types.ObjectId | undefined;
    if (fields.email !== undefined && fields.email.trim().toLowerCase() !== candidate.email) {
      candidate.email = this.normalizeAndValidateEmail(fields.email);
      if (candidate.linkedUserId) {
        unlinkedUserId = candidate.linkedUserId;
        candidate.linkedUserId = undefined;
        candidate.linkedAt = undefined;
        candidate.linkMethod = undefined;
      }
    }
    if (fields.phone !== undefined) candidate.phone = fields.phone.trim() || undefined;
    if (fields.headline !== undefined) candidate.headline = fields.headline.trim() || undefined;
    if (fields.currentCompany !== undefined) candidate.currentCompany = fields.currentCompany.trim() || undefined;
    if (fields.currentTitle !== undefined) candidate.currentTitle = fields.currentTitle.trim() || undefined;
    if (fields.location !== undefined) candidate.location = fields.location.trim() || undefined;
    // QA-5: null clears the optional numeric field (stored as unset, like a cleared text field).
    if (fields.totalExperienceYears !== undefined) candidate.totalExperienceYears = fields.totalExperienceYears ?? undefined;
    if (fields.linkedinUrl !== undefined) candidate.linkedinUrl = fields.linkedinUrl.trim() || undefined;
    if (fields.portfolioUrl !== undefined) candidate.portfolioUrl = fields.portfolioUrl.trim() || undefined;
    if (fields.githubUrl !== undefined) candidate.githubUrl = fields.githubUrl.trim() || undefined;
    if (fields.noticePeriodDays !== undefined) candidate.noticePeriodDays = fields.noticePeriodDays ?? undefined;
    if (fields.currentSalary !== undefined) candidate.currentSalary = fields.currentSalary ?? undefined;
    if (fields.expectedSalary !== undefined) candidate.expectedSalary = fields.expectedSalary ?? undefined;
    if (fields.salaryCurrency !== undefined) candidate.salaryCurrency = fields.salaryCurrency.trim().toUpperCase() || undefined;
    if (fields.source !== undefined) candidate.source = fields.source;
    if (fields.notes !== undefined) candidate.notes = fields.notes.trim() || undefined;
    if (fields.tags !== undefined) candidate.tags = this.cleanTags(fields.tags);

    this.assertSalaryIntegrity(candidate.currentSalary, candidate.expectedSalary);

    try {
      await candidate.save();
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ApiError(409, 'A candidate with this email already exists in this organization');
      }
      throw error;
    }
    await candidateIdentityLinkService.recordUnlink(unlinkedUserId, { candidateId: candidate._id as Types.ObjectId, organizationId: organization._id as Types.ObjectId }, 'candidate_email_changed');

    return this.toDetail(candidate.toObject());
  }

  /**
   * The ONLY way a candidate's status changes. Explicit transition map
   * (EMPLOYER_CANDIDATE_STATUS_TRANSITIONS); an unlisted or same-status
   * "transition" is rejected with a clear 409, never silently accepted.
   */
  /** `actorUserId` optional so existing call sites keep compiling; audit is skipped (not failed) if omitted. */
  async updateCandidateStatus(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    candidateId: string,
    targetStatus: EmployerCandidateStatus,
    actorUserId?: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    if (!targetStatus || !Object.values(EmployerCandidateStatus).includes(targetStatus)) {
      throw new ApiError(400, 'A valid status is required');
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const candidate = await EmployerCandidate.findOne({ _id: candidateId, organizationId: organization._id });
    if (!candidate) {
      throw new ApiError(404, 'Candidate not found');
    }

    if (candidate.status === targetStatus) {
      throw new ApiError(409, `Candidate is already "${targetStatus}"`);
    }

    const allowedNextStatuses = EMPLOYER_CANDIDATE_STATUS_TRANSITIONS[candidate.status] ?? [];
    if (!allowedNextStatuses.includes(targetStatus)) {
      throw new ApiError(409, `Cannot transition candidate from "${candidate.status}" to "${targetStatus}"`);
    }

    const previousStatus = candidate.status;
    candidate.status = targetStatus;
    await candidate.save();

    // Only the disable/reactivate transitions this prompt cares about —
    // ARCHIVED is a distinct, pre-existing lifecycle concept (closer to
    // soft-delete) and not audited here as a membership-style event.
    if (targetStatus === EmployerCandidateStatus.INACTIVE) {
      await organizationProvisioningAuditService.record('people_relationship_disabled', {
        actorUserId,
        organizationId,
        metadata: { candidateId, previousStatus },
      });
    } else if (targetStatus === EmployerCandidateStatus.ACTIVE && previousStatus === EmployerCandidateStatus.INACTIVE) {
      await organizationProvisioningAuditService.record('people_relationship_reactivated', {
        actorUserId,
        organizationId,
        metadata: { candidateId, previousStatus },
      });
    }

    return this.toDetail(candidate.toObject());
  }

  /**
   * DELETE .../candidates/:candidateId/privacy — candidate privacy deletion
   * (PR-PRIVACY-3). Cross-org access is a 404 (candidate is always looked
   * up scoped to `organizationId`), never a 403 that would confirm the
   * candidate exists in a different organization. Deletes every resume
   * file version (best-effort, its own retry) and anonymizes identifying
   * fields IN PLACE — the candidate row itself is never deleted. Every
   * record derived from or linked to the candidate (parsed resumes, talent
   * profile, invitations and their email delivery log, notes,
   * communications, reports, and the organization's `Interview` rows for
   * them) keeps its business content but loses the candidate's personal
   * identifiers (QA-BL-053, see CandidateAnonymizationService). The related
   * records are cleaned BEFORE the candidate row, so an interrupted run can
   * be retried with the original identifiers still known; a repeat run is
   * harmless.
   * Synchronous (not routed through the async job system) — this is a
   * small, single-candidate, bounded operation, and the one genuinely
   * retryable step (resume file delete) already gets its own retry via
   * `deleteFileBestEffort`.
   */
  async deleteCandidatePrivacy(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    actorUserId: string,
    candidateId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.INTERVIEWS_MANAGE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    // Tenant-scoped — never findById(candidateId) alone. A cross-org id is
    // indistinguishable from a nonexistent one (404).
    const candidate = await EmployerCandidate.findOne({ _id: candidateId, organizationId: organization._id });
    if (!candidate) {
      throw new ApiError(404, 'Candidate not found');
    }

    const requestedAt = new Date();
    await PrivacyActionAudit.create({
      action: 'candidate_anonymized',
      actorUserId,
      organizationId: organization._id,
      candidateId: candidate._id,
      status: 'processing',
      requestedAt,
    });

    const resumeSources = await EmployerCandidateResumeSource.find({
      organizationId: organization._id,
      candidateId: candidate._id,
    }).select('_id storedFileName storageProvider');

    // Storage cleanup outcome is tracked, never assumed (Phase 2B): a file that
    // could not be deleted is retried by STORAGE_DELETE_RETRY, but until then
    // the anonymization is reported as partial, not as complete.
    let storageDeletionsPending = 0;
    let storageDeletionsFailed = 0;
    for (const source of resumeSources) {
      if (source.storageProvider) {
        // eslint-disable-next-line no-await-in-loop
        const outcome = await fileStorageService.deleteFileOrScheduleRetry(
          source.storedFileName,
          `candidate privacy deletion (${candidate._id.toString()})`
        );
        if (outcome === 'retry_scheduled') storageDeletionsPending += 1;
        if (outcome === 'failed') storageDeletionsFailed += 1;
      }
      // A legacy pre-PR-STORAGE row (no storageProvider) points at local
      // disk — left as-is here, mirroring the same legacy-compatibility
      // boundary EmployerCandidateResumeService already draws elsewhere.
    }
    if (resumeSources.length > 0) {
      await EmployerCandidateResumeSource.deleteMany({ organizationId: organization._id, candidateId: candidate._id });
    }

    const auditFilter = { organizationId: organization._id, candidateId: candidate._id, action: 'candidate_anonymized' as const, requestedAt };
    let related: Awaited<ReturnType<typeof candidateAnonymizationService.anonymizeRelatedRecords>>;
    let anonymizedLinkUserId: Types.ObjectId | undefined;
    try {
      related = await candidateAnonymizationService.anonymizeRelatedRecords(candidate);

      candidate.firstName = ANONYMIZED_FIRST_NAME;
      candidate.lastName = ANONYMIZED_LAST_NAME;
      // Org-scoped irreversible placeholder — still satisfies the
      // {organizationId, email} unique index since candidateId is unique.
      candidate.email = anonymizedCandidateEmail(candidate._id as Types.ObjectId);
      candidate.phone = undefined;
      candidate.headline = undefined;
      candidate.currentCompany = undefined;
      candidate.currentTitle = undefined;
      candidate.location = undefined;
      candidate.noticePeriodDays = undefined;
      candidate.currentSalary = undefined;
      candidate.expectedSalary = undefined;
      candidate.salaryCurrency = undefined;
      candidate.notes = undefined;
      candidate.linkedinUrl = undefined;
      candidate.portfolioUrl = undefined;
      candidate.githubUrl = undefined;
      candidate.tags = undefined;
      // QA-BL-128: the explicit anonymization state, written in the same save as the placeholders. A repeat keeps the
      // first timestamp (idempotent).
      if (!candidate.anonymizedAt) candidate.anonymizedAt = new Date();
      // QA-BL-046/047 (QA-6B): the portal link is removed in the same save that removes the personal data.
      anonymizedLinkUserId = candidate.linkedUserId;
      candidate.linkedUserId = undefined;
      candidate.linkedAt = undefined;
      candidate.linkMethod = undefined;
      await candidate.save();
    } catch (error) {
      // Never left "processing" forever and never reported as success: the
      // audit records the failure and the request fails, so it can be retried.
      await PrivacyActionAudit.updateOne(auditFilter, {
        $set: { status: 'failed', completedAt: new Date(), metadata: { stage: 'related_records', resumeFilesDeleted: resumeSources.length } },
      });
      throw error;
    }

    await candidateIdentityLinkService.recordUnlink(anonymizedLinkUserId, { candidateId: candidate._id as Types.ObjectId, organizationId: organization._id as Types.ObjectId }, 'candidate_anonymized', actorUserId);

    const cleanupComplete = storageDeletionsPending === 0 && storageDeletionsFailed === 0;
    await PrivacyActionAudit.updateOne(auditFilter, {
      // Counts only — never any of the removed values.
      $set: {
        status: cleanupComplete ? 'completed' : 'partial',
        completedAt: new Date(),
        metadata: { ...related, resumeFilesDeleted: resumeSources.length - storageDeletionsPending - storageDeletionsFailed, storageDeletionsPending, storageDeletionsFailed },
      },
    });

    return {
      ...this.toDetail(candidate.toObject()),
      privacyCleanup: { status: cleanupComplete ? 'completed' : 'pending', storageDeletionsPending, storageDeletionsFailed },
    };
  }

  /** An archived candidate is read-only through the generic update endpoint — it must be restored to active (via the status endpoint) before it can be edited again. */
  private assertCandidateEditable(status: EmployerCandidateStatus): void {
    if (status === EmployerCandidateStatus.ARCHIVED) {
      throw new ApiError(409, 'Archived candidates are read-only — restore to active before editing');
    }
  }

  private normalizeAndValidateEmail(email?: string): string {
    const normalized = email?.trim().toLowerCase();
    if (!normalized || !SIMPLE_EMAIL_PATTERN.test(normalized)) {
      throw new ApiError(400, 'A valid email is required');
    }
    // QA-BL-128: the deletion-placeholder domains are reserved, so a real candidate can never look anonymized.
    if (isReservedPlaceholderEmail(normalized)) {
      throw new ApiError(400, 'This email address is reserved and cannot be used for a candidate');
    }
    return normalized;
  }

  private assertSalaryIntegrity(currentSalary?: number | null, expectedSalary?: number | null): void {
    if (currentSalary != null && currentSalary < 0) {
      throw new ApiError(400, 'currentSalary cannot be negative');
    }
    if (expectedSalary != null && expectedSalary < 0) {
      throw new ApiError(400, 'expectedSalary cannot be negative');
    }
  }

  /** Trimmed, empty-filtered, de-duplicated (case-insensitive), and capped — same pattern as EmployerJobService's skill/responsibility array cleanup. */
  private cleanTags(tags?: string[]): string[] | undefined {
    if (tags === undefined) return undefined;
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const raw of tags) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim().slice(0, MAX_TAG_LENGTH);
      const key = trimmed.toLowerCase();
      if (!trimmed || seen.has(key)) continue;
      seen.add(key);
      cleaned.push(trimmed);
      if (cleaned.length >= MAX_TAGS) break;
    }
    return cleaned.length > 0 ? cleaned : undefined;
  }

  /** Access is already verified by the RBAC middleware — this just loads by ID (trusted organizationId). */
  private async getOrganizationById(organizationId: string): Promise<IOrganization> {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new ApiError(404, 'Organization not found');
    }
    return organization;
  }

  /** Defense in depth — the middleware already checked this; never duplicates the 8C matrix, just reuses it. */
  private assertHasPermission(role: OrganizationMemberRole, permission: OrganizationPermission): void {
    if (!hasOrganizationPermission(role, permission)) {
      throw new ApiError(403, 'You do not have permission to perform this action');
    }
  }

  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(409, 'Organization is archived');
    }
  }

  /** Type guard — candidates don't apply to an institute org. */
  private assertIsCompany(organization: IOrganization): void {
    if (organization.type !== OrganizationType.COMPANY) {
      throw new ApiError(400, 'This organization is not a company');
    }
  }

  private toDetail(candidate: any): Record<string, unknown> {
    return {
      id: candidate._id.toString(),
      organizationId: candidate.organizationId.toString(),
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      email: candidate.email,
      phone: candidate.phone,
      headline: candidate.headline,
      currentCompany: candidate.currentCompany,
      currentTitle: candidate.currentTitle,
      location: candidate.location,
      totalExperienceYears: candidate.totalExperienceYears,
      linkedinUrl: candidate.linkedinUrl,
      portfolioUrl: candidate.portfolioUrl,
      githubUrl: candidate.githubUrl,
      noticePeriodDays: candidate.noticePeriodDays,
      currentSalary: candidate.currentSalary,
      expectedSalary: candidate.expectedSalary,
      salaryCurrency: candidate.salaryCurrency,
      source: candidate.source,
      status: candidate.status,
      notes: candidate.notes,
      tags: candidate.tags,
      // QA-BL-128: explicit anonymization state for clients — never infer it from the email.
      anonymized: isAnonymizedCandidate(candidate),
      anonymizedAt: candidate.anonymizedAt,
      createdByMembershipId: candidate.createdByMembershipId.toString(),
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
    };
  }
}

export const employerCandidateService = new EmployerCandidateService();
