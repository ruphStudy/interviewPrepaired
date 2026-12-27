import { Types } from 'mongoose';
import QuestionSet, { IQuestionSetQuestion } from '../models/QuestionSet.model';
import InstituteInterviewTemplate from '../models/InstituteInterviewTemplate.model';
import Organization, { IOrganization } from '../models/Organization.model';
import { ParsedQuestion } from './QuestionFileParserService';
import { applyQuestionSetUpdate, normalizeAndValidateQuestions } from './QuestionSetService';
import { OrganizationStatus } from '../constants/organization';
import { OrganizationMemberRole } from '../constants/organizationMember';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { ApiError } from '../utils/ApiError';

interface ListParams {
  page: number;
  limit: number;
}

interface CreateFields {
  name: string;
  description?: string;
  questions: ParsedQuestion[];
}

interface UpdateFields {
  name?: string;
  description?: string;
  questions?: ParsedQuestion[];
  /** QA-BL-087 follow-up — optional expected version; validated here (the organization route has no validator for it). */
  version?: unknown;
}

interface QuestionSetSummary {
  totalQuestions: number;
  questionsWithAnswers: number;
  questionsWithoutAnswers: number;
}

function summarize(questions: IQuestionSetQuestion[]): QuestionSetSummary {
  const questionsWithAnswers = questions.filter((q) => !!q.referenceAnswer).length;
  return {
    totalQuestions: questions.length,
    questionsWithAnswers,
    questionsWithoutAnswers: questions.length - questionsWithAnswers,
  };
}

// Same trust boundary as the personal QuestionSetService — both surfaces agree on the same content contract
// (normalization, question-count and QA-BL-108 per-question length bounds), imported rather than duplicated.

/**
 * Organization-scoped QuestionSet CRUD (UI-05 unblock). A SEPARATE surface
 * from the personal/B2C QuestionSetService: every read/write here is
 * scoped by organizationId, never userId — it can never return/touch a
 * personal set (organizationId absent) or another organization's set, and
 * the personal QuestionSetService itself is completely untouched. Reuses
 * the exact same question normalization/validation and response shape
 * (id/name/description/source/questions/summary/timestamps) as the
 * personal service so both surfaces agree on one content contract.
 *
 * Available to any organization type (institute or company) — nothing
 * here asserts institute-only, since interview templates/question sets
 * are not an institute-exclusive concept in the existing permission model
 * (QUESTION_SETS_VIEW/MANAGE apply the same way to both org types).
 */
export class InstituteQuestionSetService {
  async createQuestionSet(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    creatorUserId: string,
    fields: CreateFields
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_MANAGE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertOrganizationMutable(organization);

    if (!fields.name?.trim()) {
      throw new ApiError(400, 'name is required');
    }

    const questions = normalizeAndValidateQuestions(fields.questions);

    const questionSet = new QuestionSet({
      userId: new Types.ObjectId(creatorUserId),
      // The only thing that makes this an organization-scoped set instead
      // of a personal one — always the trusted route param, never accepted
      // from the request body.
      organizationId: organization._id,
      name: fields.name.trim(),
      description: fields.description?.trim() || undefined,
      questions,
      source: 'manual',
    });

    await questionSet.save();
    return this.toDetail(questionSet.toObject());
  }

  async getQuestionSets(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    params: ListParams
  ): Promise<{
    questionSets: Array<Record<string, unknown>>;
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_VIEW);
    const organization = await this.getOrganizationById(organizationId);

    // Exact organizationId match only — never falls back to a bare
    // {organizationId: {$exists: false}} personal-set filter like the
    // personal service does for its own scope.
    const filter = { organizationId: organization._id };
    const skip = (params.page - 1) * params.limit;

    const [sets, total] = await Promise.all([
      QuestionSet.find(filter).sort({ updatedAt: -1, _id: -1 }).skip(skip).limit(params.limit).lean(),
      QuestionSet.countDocuments(filter),
    ]);

    return {
      questionSets: sets.map((s) => this.toSummary(s)),
      pagination: { page: params.page, limit: params.limit, total, pages: Math.ceil(total / params.limit) },
    };
  }

  async getQuestionSet(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    questionSetId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_VIEW);
    const organization = await this.getOrganizationById(organizationId);

    const questionSet = await QuestionSet.findOne({ _id: questionSetId, organizationId: organization._id }).lean();
    if (!questionSet) {
      throw new ApiError(404, 'Question set not found');
    }
    return this.toDetail(questionSet);
  }

  async updateQuestionSet(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    questionSetId: string,
    fields: UpdateFields
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_MANAGE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertOrganizationMutable(organization);

    const filter = { _id: questionSetId, organizationId: organization._id };
    // Full replacement only — no per-index merge, matching the personal service exactly. Applied as one atomic,
    // organization-scoped findOneAndUpdate so concurrent edits never fail with a VersionError (QA-BL-087); when the
    // caller supplies the version it last read, a stale edit is a 409 that changes nothing (QA-BL-087 follow-up).
    const questionSet = await applyQuestionSetUpdate(filter, fields);
    return this.toDetail(questionSet);
  }

  /**
   * Physical delete — matches the personal QuestionSetService's own delete
   * behavior exactly; the model has no status/soft-delete concept. Unlike
   * the personal service, this checks for referencing interview templates
   * first: a template only ever stores a `questionSetId` reference (never
   * copies question content), so deleting a still-referenced set would
   * either orphan the template or silently break its future institute
   * assignment starts. Rejected outright rather than cascade-deleting the
   * template or silently detaching the reference — both templates and this
   * set remain exactly as they were.
   */
  async deleteQuestionSet(organizationId: string, actingRole: OrganizationMemberRole, questionSetId: string): Promise<void> {
    this.assertHasPermission(actingRole, OrganizationPermission.QUESTION_SETS_MANAGE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertOrganizationMutable(organization);

    const questionSet = await QuestionSet.findOne({ _id: questionSetId, organizationId: organization._id }).select('_id');
    if (!questionSet) {
      throw new ApiError(404, 'Question set not found');
    }

    // Active AND inactive templates both count — a deactivated template's
    // reference is not stale/discardable, it could still be reactivated
    // conceptually or simply remains a historical record of what it used.
    const referencingTemplate = await InstituteInterviewTemplate.findOne({
      organizationId: organization._id,
      questionSetId: questionSet._id,
    }).select('_id');
    if (referencingTemplate) {
      throw new ApiError(409, 'Question set is used by an interview template and cannot be deleted');
    }

    const result = await QuestionSet.deleteOne({ _id: questionSetId, organizationId: organization._id });
    if (result.deletedCount === 0) {
      throw new ApiError(404, 'Question set not found');
    }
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

  private toSummary(questionSet: {
    _id: Types.ObjectId;
    name: string;
    description?: string;
    source: 'manual' | 'uploaded';
    questions: IQuestionSetQuestion[];
    createdAt: Date;
    updatedAt: Date;
    __v?: number;
  }): Record<string, unknown> {
    const summary = summarize(questionSet.questions);
    return {
      id: questionSet._id.toString(),
      name: questionSet.name,
      description: questionSet.description,
      source: questionSet.source,
      ...summary,
      // QA-BL-087 follow-up — additive: send this back as `version` on PUT for conflict detection.
      version: questionSet.__v ?? 0,
      createdAt: questionSet.createdAt,
      updatedAt: questionSet.updatedAt,
    };
  }

  private toDetail(questionSet: {
    _id: Types.ObjectId;
    name: string;
    description?: string;
    source: 'manual' | 'uploaded';
    questions: IQuestionSetQuestion[];
    createdAt: Date;
    updatedAt: Date;
    __v?: number;
  }): Record<string, unknown> {
    const summary = summarize(questionSet.questions);
    return {
      id: questionSet._id.toString(),
      name: questionSet.name,
      description: questionSet.description,
      source: questionSet.source,
      questions: questionSet.questions,
      ...summary,
      // QA-BL-087 follow-up — additive: send this back as `version` on PUT for conflict detection.
      version: questionSet.__v ?? 0,
      createdAt: questionSet.createdAt,
      updatedAt: questionSet.updatedAt,
    };
  }
}

export const instituteQuestionSetService = new InstituteQuestionSetService();
