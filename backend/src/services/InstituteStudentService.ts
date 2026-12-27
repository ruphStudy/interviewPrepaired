import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import InstituteBranch from '../models/InstituteBranch.model';
import InstituteCourse from '../models/InstituteCourse.model';
import InstituteBatch from '../models/InstituteBatch.model';
import InstituteStudent from '../models/InstituteStudent.model';
import { User } from '../models/user.model';
import { userIdentityService } from './UserIdentityService';
import { accountActivationService } from './AccountActivationService';
import { organizationProvisioningAuditService } from './OrganizationProvisioningAuditService';
import { InstituteStudentStatus } from '../constants/instituteStudent';
import { InstituteBatchStatus } from '../constants/instituteBatch';
import { InstituteCourseStatus } from '../constants/instituteCourse';
import { InstituteBranchStatus } from '../constants/instituteBranch';
import { OrganizationType, OrganizationStatus } from '../constants/organization';
import { OrganizationMemberRole, OrganizationMembershipErrorCode } from '../constants/organizationMember';
import { OrganizationProvisioningAudit } from '../models/OrganizationProvisioningAudit.model';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { ApiError } from '../utils/ApiError';

/** QA-BL-009: shown when a student record would be linked to a person's own existing account. */
const EXISTING_ACCOUNT_LINK_MESSAGE =
  'This email belongs to an existing EnterSkill account that this institute did not create. It cannot be linked without the account holder\'s consent, so the student record stays unlinked. Send a link invitation from the student\'s page to ask for it.';

interface BatchRef {
  _id: Types.ObjectId;
  courseId: Types.ObjectId;
  branchId?: Types.ObjectId;
  status?: InstituteBatchStatus;
}

interface CourseRef {
  _id: Types.ObjectId;
  branchId?: Types.ObjectId;
  status?: InstituteCourseStatus;
}

interface BranchRef {
  _id: Types.ObjectId;
  status?: InstituteBranchStatus;
}

/** The student's CURRENT references — a reference equal to the current one is "kept", anything else is "newly assigned". */
interface CurrentRelationships {
  batchId?: Types.ObjectId;
  courseId?: Types.ObjectId;
  branchId?: Types.ObjectId;
}

interface ResolvedRelationships {
  batchId?: Types.ObjectId;
  courseId?: Types.ObjectId;
  branchId?: Types.ObjectId;
}

interface RelationshipInput {
  batchId?: string;
  courseId?: string;
  branchId?: string;
}

interface ListStudentsParams {
  page: number;
  limit: number;
  status?: InstituteStudentStatus;
  batchId?: string;
  courseId?: string;
  branchId?: string;
  search?: string;
}

interface StudentFields {
  firstName?: string;
  // QA-BL-069: the institute forms send a blank optional field as null. null = "not provided" on create and
  // "clear" on update; undefined = leave unchanged.
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  enrollmentNumber?: string | null;
  graduationYear?: number | null;
  // undefined = leave unchanged, null = clear, a string = set/change
  // (revalidated for same-org membership and mutual consistency).
  batchId?: string | null;
  courseId?: string | null;
  branchId?: string | null;
}

/** Per-request memoization for bulkCreateStudents (11D) — many rows commonly share the same batch/course/branch, so this avoids re-fetching the same referenced document on every row. Unused (undefined) by the single-row create/update paths, which are unaffected. */
interface RelationshipCache {
  batches: Map<string, BatchRef>;
  courses: Map<string, CourseRef>;
  branches: Map<string, BranchRef>;
}

const MAX_BULK_STUDENTS = 200;

interface BulkCreateResultRow {
  index: number;
  status: 'created' | 'failed';
  studentId?: string;
  error?: string;
}

interface BulkCreateStudentsResult {
  total: number;
  created: number;
  failed: number;
  results: BulkCreateResultRow[];
}

interface BulkAssignResultRow {
  studentId: string;
  status: 'assigned' | 'failed';
  error?: string;
}

interface BulkAssignStudentsResult {
  total: number;
  assigned: number;
  failed: number;
  results: BulkAssignResultRow[];
}

/**
 * Institute student management (11B). Authorization mirrors
 * InstituteBatchService: the `requireOrganizationPermission` middleware
 * (8D) resolves the caller's trusted role onto the request, and these
 * methods take that already-trusted `organizationId`/`actingRole` — never an
 * `actingUserId` + re-deriving ownership. Every method re-asserts the
 * relevant permission via the centralized 8C matrix as defense in depth.
 * Institute-only: a COMPANY organization gets 400 from every method here.
 * Roster/profile data only — no registration/auth (11C), bulk import (11D),
 * or assignment logic (11E).
 */
export class InstituteStudentService {
  async getStudents(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    params: ListStudentsParams
  ): Promise<{
    students: Array<Record<string, unknown>>;
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_VIEW);
    this.assertHasPermission(actingRole, OrganizationPermission.CANDIDATES_VIEW); // QA-BL-434
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);

    const filter: Record<string, unknown> = { organizationId: organization._id };
    if (params.status) filter.status = params.status;
    if (params.batchId) filter.batchId = new Types.ObjectId(params.batchId);
    if (params.courseId) filter.courseId = new Types.ObjectId(params.courseId);
    if (params.branchId) filter.branchId = new Types.ObjectId(params.branchId);

    const search = params.search?.trim();
    if (search) {
      // Escape regex metacharacters — this is a plain substring search, not a pattern language exposed to the caller.
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(escaped, 'i');
      filter.$or = [{ firstName: pattern }, { lastName: pattern }, { email: pattern }, { enrollmentNumber: pattern }];
    }

    const skip = (params.page - 1) * params.limit;

    const [students, total] = await Promise.all([
      InstituteStudent.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(params.limit).lean(),
      InstituteStudent.countDocuments(filter),
    ]);

    return {
      students: students.map((s) => this.toDetail(s)),
      pagination: { page: params.page, limit: params.limit, total, pages: Math.ceil(total / params.limit) },
    };
  }

  async getStudentById(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    studentId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_VIEW);
    this.assertHasPermission(actingRole, OrganizationPermission.CANDIDATES_VIEW); // QA-BL-434
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);

    // Tenant-scoped: never findById(studentId) alone.
    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id }).lean();
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }
    return this.toDetail(student);
  }

  /** `actorUserId` optional so existing call sites keep compiling; audit (inside createStudentRow) is skipped, not failed, if omitted. */
  async createStudent(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    fields: StudentFields,
    actorUserId?: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);

    const firstName = fields.firstName?.trim();
    if (!firstName) {
      throw new ApiError(400, 'firstName is required');
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    return this.createStudentRow(organization, fields, undefined, actorUserId);
  }

  /**
   * PR-PEOPLE-1 §3 — composes THREE already-tested primitives (createStudent,
   * UserIdentityService's resolve-or-create, linkUser) rather than
   * intertwining account-linking into `createStudentRow` itself, so every
   * OTHER existing caller of createStudent/bulkCreateStudents/createStudentRow
   * is completely unaffected. The roster row is created first and always
   * succeeds/fails on its own terms; account resolution/creation/linking is
   * then attempted as a second, independent step — a linking failure (e.g.
   * this email's User is already linked to a different student in this
   * org — 9C/D) never rolls back or fails the roster row itself, matching
   * this file's own "partial success, never lose data" convention.
   */
  async createStudentWithAccountLink(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    fields: StudentFields,
    actorUserId?: string
  ): Promise<{
    student: Record<string, unknown>;
    accountLinkStatus: 'linked_new_user' | 'linked_existing_user' | 'not_linked' | 'link_failed' | 'consent_required';
    linkError?: string;
  }> {
    const student = await this.createStudent(organizationId, actingRole, fields, actorUserId);

    const email = fields.email?.trim();
    if (!email) {
      return { student, accountLinkStatus: 'not_linked' };
    }

    try {
      let user = await userIdentityService.findUserByEmail(email);
      const isNewUser = !user;
      if (!user) {
        const name = `${fields.firstName ?? ''} ${fields.lastName ?? ''}`.trim();
        user = await userIdentityService.createUserAwaitingActivation(email, name);
        // QA-BL-009: provenance — this institute created the account, so it may link it directly (now and later).
        await OrganizationProvisioningAudit.create({
          action: 'student_account_provisioned',
          status: 'success',
          actorUserId,
          organizationId,
          targetUserId: user._id,
          metadata: { studentId: student.id },
        });
      } else if (!(await this.isAccountProvisionedByOrganization(organizationId, user._id as Types.ObjectId))) {
        // QA-BL-009 (QA-5C, approved): a person's own existing account is never linked without their consent. The
        // roster row is kept, unlinked.
        return { student, accountLinkStatus: 'consent_required', linkError: EXISTING_ACCOUNT_LINK_MESSAGE };
      }

      const linked = await this.linkUser(organizationId, actingRole, student.id as string, (user._id as Types.ObjectId).toString());

      if (isNewUser) {
        const organization = await this.getOrganizationById(organizationId);
        await accountActivationService.issuePasswordSetupToken(user, organization.name);
      }

      return { student: linked, accountLinkStatus: isNewUser ? 'linked_new_user' : 'linked_existing_user' };
    } catch (error: any) {
      const message = error instanceof ApiError ? error.message : 'Failed to link an account to this student';
      console.error('[InstituteStudentService] Account link failed for new student (roster row still created)', {
        studentId: student.id,
        error,
      });
      return { student, accountLinkStatus: 'link_failed', linkError: message };
    }
  }

  /** Symmetric with `removeStudent` — reverses an Institute-scoped disable, never touches the linked User's global account. Idempotent if already active. `actorUserId` optional so existing call sites keep compiling; audit is skipped (not failed) if omitted. */
  async reactivateStudent(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    studentId: string,
    actorUserId?: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }

    if (student.status !== InstituteStudentStatus.ACTIVE) {
      student.status = InstituteStudentStatus.ACTIVE;
      await student.save();

      await organizationProvisioningAuditService.record('people_relationship_reactivated', {
        actorUserId,
        organizationId,
        targetUserId: student.userId?.toString(),
        metadata: { studentId },
      });
    }

    return this.toDetail(student.toObject());
  }

  /**
   * Bulk import (11D) — reuses createStudentRow (single-row validation,
   * relationship resolution, normalization, and 11000 handling) for every
   * row, so this adds no parallel logic. The organization is loaded and
   * validated exactly once; batch/course/branch lookups are memoized across
   * rows via a per-request cache. Rows are processed strictly sequentially:
   * this makes "first occurrence wins, later duplicates in the same request
   * conflict" well-defined, and keeps each row's failure fully isolated from
   * every other row (one bad row never aborts the batch).
   */
  async bulkCreateStudents(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    rows: StudentFields[],
    actorUserId?: string
  ): Promise<BulkCreateStudentsResult> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);

    if (!Array.isArray(rows) || rows.length === 0) {
      throw new ApiError(400, 'students must be a non-empty array');
    }
    if (rows.length > MAX_BULK_STUDENTS) {
      throw new ApiError(400, `students cannot exceed ${MAX_BULK_STUDENTS} rows per request`);
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    const cache: RelationshipCache = { batches: new Map(), courses: new Map(), branches: new Map() };
    // Tracks enrollment numbers that have ALREADY been successfully created
    // in this request — populated only after a row succeeds, so a row that
    // fails for an unrelated reason never blocks a later row from reusing
    // the same enrollment number.
    const seenEnrollmentNumbers = new Set<string>();

    const results: BulkCreateResultRow[] = [];
    let created = 0;
    let failed = 0;

    for (let index = 0; index < rows.length; index++) {
      const row = rows[index] || {};
      const enrollmentNumber = row.enrollmentNumber?.trim();

      try {
        if (enrollmentNumber && seenEnrollmentNumbers.has(enrollmentNumber)) {
          throw new ApiError(409, 'Duplicate enrollmentNumber within this request');
        }

        const student = await this.createStudentRow(organization, row, cache, actorUserId);
        if (enrollmentNumber) seenEnrollmentNumbers.add(enrollmentNumber);
        results.push({ index, status: 'created', studentId: student.id as string });
        created += 1;
      } catch (error: any) {
        const message = error instanceof ApiError ? error.message : 'Failed to create this row';
        results.push({ index, status: 'failed', error: message });
        failed += 1;
      }
    }

    return { total: rows.length, created, failed, results };
  }

  /** Single-row creation shared by createStudent and bulkCreateStudents — caller has already loaded/validated the organization (institute type, not archived). */
  private async createStudentRow(
    organization: IOrganization,
    fields: StudentFields,
    cache?: RelationshipCache,
    actorUserId?: string
  ): Promise<Record<string, unknown>> {
    const firstName = fields.firstName?.trim();
    if (!firstName) {
      throw new ApiError(400, 'firstName is required');
    }

    const resolved = await this.resolveRelationships(
      organization._id,
      {
        batchId: fields.batchId ?? undefined,
        courseId: fields.courseId ?? undefined,
        branchId: fields.branchId ?? undefined,
      },
      cache
    );

    try {
      const student = await InstituteStudent.create({
        organizationId: organization._id,
        batchId: resolved.batchId,
        courseId: resolved.courseId,
        branchId: resolved.branchId,
        firstName,
        lastName: fields.lastName?.trim() || undefined,
        email: fields.email?.trim().toLowerCase() || undefined,
        phone: fields.phone?.trim() || undefined,
        enrollmentNumber: fields.enrollmentNumber?.trim() || undefined,
        graduationYear: fields.graduationYear ?? undefined,
        status: InstituteStudentStatus.ACTIVE,
      });

      await organizationProvisioningAuditService.record('student_added', {
        actorUserId,
        organizationId: organization._id.toString(),
        metadata: { studentId: student._id.toString() },
      });

      return this.toDetail(student.toObject());
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ApiError(409, 'A student with this enrollment number already exists in this organization');
      }
      throw error;
    }
  }

  /** PATCH-like merge despite the PUT route — status is never accepted here; DELETE is the only status transition. */
  async updateStudent(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    studentId: string,
    fields: StudentFields
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    if (Object.values(fields).every((value) => value === undefined)) {
      throw new ApiError(400, 'At least one field is required');
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }

    if (fields.firstName !== undefined) {
      const trimmed = fields.firstName.trim();
      if (!trimmed) {
        throw new ApiError(400, 'firstName cannot be empty');
      }
      student.firstName = trimmed;
    }
    if (fields.lastName !== undefined) student.lastName = fields.lastName?.trim() || undefined;
    if (fields.email !== undefined) {
      const nextEmail = fields.email?.trim().toLowerCase() || undefined;
      if (nextEmail !== student.email) await this.assertEmailChangeKeepsLink(student, nextEmail);
      student.email = nextEmail;
    }
    if (fields.phone !== undefined) student.phone = fields.phone?.trim() || undefined;
    if (fields.enrollmentNumber !== undefined) student.enrollmentNumber = fields.enrollmentNumber?.trim() || undefined;
    if (fields.graduationYear !== undefined) student.graduationYear = fields.graduationYear ?? undefined;

    const relationshipChanged = fields.batchId !== undefined || fields.courseId !== undefined || fields.branchId !== undefined;
    if (relationshipChanged) {
      const resolved = await this.resolveEffectiveRelationships(organization._id, student, fields);
      student.batchId = resolved.batchId;
      student.courseId = resolved.courseId;
      student.branchId = resolved.branchId;
    }

    try {
      await student.save();
    } catch (error: any) {
      if (error?.code === 11000) {
        throw new ApiError(409, 'A student with this enrollment number already exists in this organization');
      }
      throw error;
    }

    return this.toDetail(student.toObject());
  }

  /** Soft deactivate only — never a physical delete. Idempotent if already inactive. `actorUserId` optional so existing call sites keep compiling; audit is skipped (not failed) if omitted. */
  async removeStudent(organizationId: string, actingRole: OrganizationMemberRole, studentId: string, actorUserId?: string): Promise<void> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }

    if (student.status !== InstituteStudentStatus.INACTIVE) {
      student.status = InstituteStudentStatus.INACTIVE;
      await student.save();

      await organizationProvisioningAuditService.record('people_relationship_disabled', {
        actorUserId,
        organizationId,
        targetUserId: student.userId?.toString(),
        metadata: { studentId },
      });
    }
  }

  /**
   * Links this student record to an EXISTING, active User account (11C) —
   * never creates a User, never touches User.role, never creates an
   * OrganizationMember row. Resolution: an explicit `userId` is looked up
   * directly; otherwise the student's own email is matched against
   * User.email (normalized lowercase). Idempotent if already linked to the
   * same user; a mismatch with an existing different link, an email
   * mismatch, or a user already linked to another student in this
   * organization all fail with 409 rather than silently reassigning.
   */
  async linkUser(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    studentId: string,
    userId?: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }

    const targetUser = userId
      ? await this.loadActiveUserById(userId)
      : await this.loadActiveUserByEmail(student.email);

    // Email safety: if the student has an email on file, the linked user's
    // email must match it exactly (normalized) — never a silent mismatch.
    if (student.email && student.email.trim().toLowerCase() !== targetUser.email.trim().toLowerCase()) {
      throw new ApiError(409, "Linked user's email does not match the student's email");
    }

    // Idempotent: already linked to this exact user.
    if (student.userId && student.userId.toString() === targetUser._id.toString()) {
      return this.toDetail(student.toObject());
    }

    // Already linked to a DIFFERENT user — no silent reassignment.
    if (student.userId) {
      throw new ApiError(409, 'This student is already linked to a different user account');
    }

    // QA-BL-009 (QA-5C, approved): only an account this institute created for a student may be linked directly. A
    // person's own existing account needs their consent, and no consent flow for student links exists yet.
    if (!(await this.isAccountProvisionedByOrganization(organizationId, targetUser._id))) {
      throw new ApiError(409, EXISTING_ACCOUNT_LINK_MESSAGE, undefined, OrganizationMembershipErrorCode.EXISTING_ACCOUNT_CONSENT_REQUIRED);
    }

    // Same org + user cannot be linked to two student records.
    const existingLinkForUser = await InstituteStudent.findOne({
      organizationId: organization._id,
      userId: targetUser._id,
      _id: { $ne: student._id },
    }).select('_id');
    if (existingLinkForUser) {
      throw new ApiError(409, 'This user account is already linked to a different student in this organization');
    }

    student.userId = targetUser._id;
    try {
      await student.save();
    } catch (error: any) {
      // The findOne check above is a race: two concurrent linkUser calls for
      // the same target user can both pass it before either saves. The
      // unique {organizationId,userId} index (partial, only when userId is
      // set) is the actual source of truth — a duplicate-key error here
      // means someone else linked this user first.
      if (error?.code === 11000) {
        throw new ApiError(409, 'This user account is already linked to a different student in this organization');
      }
      throw error;
    }

    return this.toDetail(student.toObject());
  }

  /** Unlinks only — never deletes/deactivates the User account. Idempotent if already unlinked. */
  async unlinkUser(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    studentId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
    if (!student) {
      throw new ApiError(404, 'Student not found');
    }

    if (student.userId !== undefined) {
      student.userId = undefined;
      await student.save();
    }

    return this.toDetail(student.toObject());
  }

  /** QA-BL-009: true when this institute created the account for a student (provenance recorded at creation). */
  private async isAccountProvisionedByOrganization(organizationId: string, userId: Types.ObjectId): Promise<boolean> {
    const provenance = await OrganizationProvisioningAudit.exists({
      organizationId,
      targetUserId: userId,
      action: 'student_account_provisioned',
    });
    return !!provenance;
  }

  private async loadActiveUserById(userId: string): Promise<{ _id: Types.ObjectId; email: string }> {
    const user = await userIdentityService.findActiveUserById(userId);
    if (!user) {
      throw new ApiError(404, 'User not found');
    }
    return { _id: user._id as Types.ObjectId, email: user.email };
  }

  private async loadActiveUserByEmail(email?: string): Promise<{ _id: Types.ObjectId; email: string }> {
    if (!email) {
      throw new ApiError(400, 'Provide userId — this student has no email to match against');
    }
    const user = await userIdentityService.findActiveUserByEmail(email);
    if (!user) {
      throw new ApiError(404, 'User not found');
    }
    return { _id: user._id as Types.ObjectId, email: user.email };
  }

  /**
   * QA-BL-101: the email-match invariant that linkUser enforces must also hold afterwards. While the roster row is
   * linked to an account, its email may only change to that account's own email (e.g. to correct a mismatch) —
   * never to another address or to blank, which would show one person on the roster while another account holds
   * the student's access. Unlinking is a separate, explicit operation. Refused with 409; nothing is saved.
   */
  private async assertEmailChangeKeepsLink(student: { userId?: Types.ObjectId }, nextEmail: string | undefined): Promise<void> {
    if (!student.userId) return;
    const linkedUser = await User.findById(student.userId).select('email').lean();
    const linkedEmail = linkedUser?.email?.trim().toLowerCase();
    if (!linkedEmail || nextEmail !== linkedEmail) {
      throw new ApiError(
        409,
        "This student is linked to an account; the email can only match the linked account's email",
        undefined,
        'STUDENT_LINKED_EMAIL_MISMATCH'
      );
    }
  }

  /**
   * Shared by updateStudent and bulkAssignStudents: merges a partial
   * batch/course/branch assignment onto a student's CURRENT values —
   * explicitly supplied fields win (including `null` to clear), omitted
   * fields fall back to whatever the student already has — then resolves
   * and validates the merged result via resolveRelationships. This is the
   * one place "supplied replaces, omitted retains, null clears" is defined,
   * so update and bulk assignment can never drift apart on that semantic.
   */
  private async resolveEffectiveRelationships(
    organizationId: Types.ObjectId,
    student: { batchId?: Types.ObjectId; courseId?: Types.ObjectId; branchId?: Types.ObjectId },
    assignment: { batchId?: string | null; courseId?: string | null; branchId?: string | null },
    cache?: RelationshipCache
  ): Promise<ResolvedRelationships> {
    const effectiveBatchId =
      assignment.batchId !== undefined ? assignment.batchId ?? undefined : student.batchId?.toString();
    const effectiveCourseId =
      assignment.courseId !== undefined ? assignment.courseId ?? undefined : student.courseId?.toString();
    const effectiveBranchId =
      assignment.branchId !== undefined ? assignment.branchId ?? undefined : student.branchId?.toString();

    return this.resolveRelationships(
      organizationId,
      { batchId: effectiveBatchId, courseId: effectiveCourseId, branchId: effectiveBranchId },
      cache,
      student
    );
  }

  private sameObjectId(a?: Types.ObjectId, b?: Types.ObjectId): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.toString() === b.toString();
  }

  /**
   * Bulk assign existing students to a batch/course/branch (11E). Reuses
   * resolveEffectiveRelationships (same merge/clear/retain semantics as
   * updateStudent) and the same organization-scoped lookups; processes each
   * studentId independently so one missing/cross-org student or one
   * relationship-consistency failure never affects the others. Assigning
   * the exact relationship a student already has is a no-op save, reported
   * as a success (idempotent). Never touches userId/profile fields/status.
   */
  async bulkAssignStudents(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    input: { studentIds: string[]; batchId?: string | null; courseId?: string | null; branchId?: string | null }
  ): Promise<BulkAssignStudentsResult> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);

    if (!Array.isArray(input.studentIds) || input.studentIds.length === 0) {
      throw new ApiError(400, 'studentIds must be a non-empty array');
    }
    if (input.studentIds.length > MAX_BULK_STUDENTS) {
      throw new ApiError(400, `studentIds cannot exceed ${MAX_BULK_STUDENTS} items per request`);
    }
    if (input.batchId === undefined && input.courseId === undefined && input.branchId === undefined) {
      throw new ApiError(400, 'At least one of batchId, courseId, or branchId is required');
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertIsInstitute(organization);
    this.assertOrganizationMutable(organization);

    // Dedupe — the same studentId listed twice is processed (and reported) once.
    const uniqueStudentIds = Array.from(new Set(input.studentIds));
    const cache: RelationshipCache = { batches: new Map(), courses: new Map(), branches: new Map() };
    const results: BulkAssignResultRow[] = [];
    let assigned = 0;
    let failed = 0;

    for (const studentId of uniqueStudentIds) {
      try {
        // Tenant-scoped: never findById(studentId) alone. A cross-org or
        // nonexistent student is never modified — it just fails this row.
        const student = await InstituteStudent.findOne({ _id: studentId, organizationId: organization._id });
        if (!student) {
          throw new ApiError(404, 'Student not found');
        }

        const resolved = await this.resolveEffectiveRelationships(organization._id, student, input, cache);

        const unchanged =
          this.sameObjectId(student.batchId, resolved.batchId) &&
          this.sameObjectId(student.courseId, resolved.courseId) &&
          this.sameObjectId(student.branchId, resolved.branchId);

        if (!unchanged) {
          student.batchId = resolved.batchId;
          student.courseId = resolved.courseId;
          student.branchId = resolved.branchId;
          await student.save();
        }

        results.push({ studentId, status: 'assigned' });
        assigned += 1;
      } catch (error: any) {
        const message = error instanceof ApiError ? error.message : 'Failed to assign this student';
        results.push({ studentId, status: 'failed', error: message });
        failed += 1;
      }
    }

    return { total: uniqueStudentIds.length, assigned, failed, results };
  }

  /**
   * Single source of truth for batch/course/branch consistency. When a
   * batchId is supplied, its own courseId/branchId are authoritative —
   * derived onto the result — and an independently supplied courseId/
   * branchId is only accepted if it matches the batch's values (400
   * otherwise). Without a batchId, courseId/branchId are independent,
   * individually organization-scoped references.
   */
  private async resolveRelationships(
    organizationId: Types.ObjectId,
    input: RelationshipInput,
    cache?: RelationshipCache,
    current: CurrentRelationships = {}
  ): Promise<ResolvedRelationships> {
    // QA-BL-100: a NEWLY assigned batch/course/branch must be active (a deactivated one accepts no new enrolments).
    // A reference the student already has is kept even if its parent was deactivated later, so unrelated edits of
    // that student keep working.
    const isNew = (id: string | undefined, currentId?: Types.ObjectId): boolean => !!id && currentId?.toString() !== id;

    if (!input.batchId) {
      const [course, branch] = await Promise.all([
        input.courseId ? this.loadCourseCached(organizationId, input.courseId, cache) : undefined,
        input.branchId ? this.loadBranchCached(organizationId, input.branchId, cache) : undefined,
      ]);
      const courseIsNew = isNew(input.courseId, current.courseId);
      const branchIsNew = isNew(input.branchId, current.branchId);
      if (course && courseIsNew && course.status !== undefined && course.status !== InstituteCourseStatus.ACTIVE) {
        throw new ApiError(400, 'Course is not active');
      }
      if (branch && branchIsNew && branch.status !== undefined && branch.status !== InstituteBranchStatus.ACTIVE) {
        throw new ApiError(400, 'Branch is not active');
      }
      // QA-BL-112: same rule the batch API applies (InstituteBatchService.assertBranchMatchesCourse) — a
      // branch-scoped course can only be combined with its own branch. Checked when either side is being assigned.
      if (
        course?.branchId &&
        branch &&
        (courseIsNew || branchIsNew) &&
        course.branchId.toString() !== (branch._id as Types.ObjectId).toString()
      ) {
        throw new ApiError(400, "branchId does not match the selected course's branch");
      }
      return {
        courseId: course?._id as Types.ObjectId | undefined,
        branchId: branch?._id as Types.ObjectId | undefined,
      };
    }

    const batch = await this.loadBatchCached(organizationId, input.batchId, cache);
    if (isNew(input.batchId, current.batchId) && batch.status !== undefined && batch.status !== InstituteBatchStatus.ACTIVE) {
      throw new ApiError(400, 'Batch is not active');
    }

    if (input.courseId && input.courseId !== batch.courseId.toString()) {
      throw new ApiError(400, "courseId does not match the selected batch's course");
    }
    if (batch.branchId && input.branchId && input.branchId !== batch.branchId.toString()) {
      throw new ApiError(400, "branchId does not match the selected batch's branch");
    }

    let branchId = batch.branchId;
    if (!batch.branchId && input.branchId) {
      // The batch itself isn't branch-scoped — an independently supplied
      // branch is allowed, still validated against the same organization.
      const branch = await this.loadBranchCached(organizationId, input.branchId, cache);
      if (isNew(input.branchId, current.branchId) && branch.status !== undefined && branch.status !== InstituteBranchStatus.ACTIVE) {
        throw new ApiError(400, 'Branch is not active');
      }
      branchId = branch._id as Types.ObjectId;
    }

    return { batchId: batch._id, courseId: batch.courseId, branchId };
  }

  private async loadBatchCached(organizationId: Types.ObjectId, batchId: string, cache?: RelationshipCache): Promise<BatchRef> {
    const cached = cache?.batches.get(batchId);
    if (cached) return cached;
    const batch = await this.loadBatchInOrganization(organizationId, batchId);
    cache?.batches.set(batchId, batch);
    return batch;
  }

  private async loadCourseCached(organizationId: Types.ObjectId, courseId: string, cache?: RelationshipCache): Promise<CourseRef> {
    const cached = cache?.courses.get(courseId);
    if (cached) return cached;
    const course = await this.loadCourseInOrganization(organizationId, courseId);
    cache?.courses.set(courseId, course);
    return course;
  }

  private async loadBranchCached(organizationId: Types.ObjectId, branchId: string, cache?: RelationshipCache): Promise<BranchRef> {
    const cached = cache?.branches.get(branchId);
    if (cached) return cached;
    const branch = await this.loadBranchInOrganization(organizationId, branchId);
    cache?.branches.set(branchId, branch);
    return branch;
  }

  /** A supplied batchId must belong to the SAME organization — a cross-org or nonexistent batch both return 404, never a distinguishable leak. */
  private async loadBatchInOrganization(organizationId: Types.ObjectId, batchId: string): Promise<BatchRef> {
    const batch = await InstituteBatch.findOne({ _id: batchId, organizationId }).select('_id courseId branchId status');
    if (!batch) {
      throw new ApiError(404, 'Batch not found');
    }
    return {
      _id: batch._id as Types.ObjectId,
      courseId: batch.courseId as Types.ObjectId,
      branchId: batch.branchId as Types.ObjectId | undefined,
      status: batch.status,
    };
  }

  /** A supplied courseId must belong to the SAME organization — a cross-org or nonexistent course both return 404, never a distinguishable leak. */
  private async loadCourseInOrganization(organizationId: Types.ObjectId, courseId: string): Promise<CourseRef> {
    const course = await InstituteCourse.findOne({ _id: courseId, organizationId }).select('_id branchId status');
    if (!course) {
      throw new ApiError(404, 'Course not found');
    }
    return { _id: course._id as Types.ObjectId, branchId: course.branchId as Types.ObjectId | undefined, status: course.status };
  }

  /** A supplied branchId must belong to the SAME organization — a cross-org or nonexistent branch both return 404, never a distinguishable leak. */
  private async loadBranchInOrganization(organizationId: Types.ObjectId, branchId: string): Promise<BranchRef> {
    const branch = await InstituteBranch.findOne({ _id: branchId, organizationId }).select('_id status');
    if (!branch) {
      throw new ApiError(404, 'Branch not found');
    }
    return { _id: branch._id as Types.ObjectId, status: branch.status };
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

  /** ARCHIVED (soft-deleted) and SUSPENDED both block mutation identically — same D6 treatment as OrganizationService/OrganizationMemberService/OrganizationInvitationService. */
  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(409, 'Organization is archived');
    }
    if (organization.status === OrganizationStatus.SUSPENDED) {
      throw new ApiError(409, 'Organization is suspended');
    }
  }

  /** Type guard — never a silent empty student list/detail for a company org. */
  private assertIsInstitute(organization: IOrganization): void {
    if (organization.type !== OrganizationType.INSTITUTE) {
      throw new ApiError(400, 'This organization is not an institute');
    }
  }

  private toDetail(student: any): Record<string, unknown> {
    return {
      id: student._id.toString(),
      organizationId: student.organizationId.toString(),
      batchId: student.batchId ? student.batchId.toString() : undefined,
      courseId: student.courseId ? student.courseId.toString() : undefined,
      branchId: student.branchId ? student.branchId.toString() : undefined,
      userId: student.userId ? student.userId.toString() : undefined,
      accountLinked: !!student.userId,
      firstName: student.firstName,
      lastName: student.lastName,
      email: student.email,
      phone: student.phone,
      enrollmentNumber: student.enrollmentNumber,
      graduationYear: student.graduationYear,
      status: student.status,
      createdAt: student.createdAt,
      updatedAt: student.updatedAt,
    };
  }
}

export const instituteStudentService = new InstituteStudentService();
