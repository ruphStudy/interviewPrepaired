import { Types } from 'mongoose';
import QuestionSet, { IQuestionSetQuestion } from '../models/QuestionSet.model';
import { normalizeUploadedQuestions, ParsedQuestion } from './QuestionFileParserService';
import {
  MAX_QUESTION_SET_QUESTION_TEXT_LENGTH,
  MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH,
  MAX_UPLOADED_QUESTIONS,
} from '../constants/interview';
import { ApiError } from '../utils/ApiError';
import { buildTenantOwnerFilter } from '../utils/tenantScope';

interface CreateQuestionSetParams {
  userId: string;
  name: string;
  description?: string;
  questions: ParsedQuestion[];
  source?: 'manual' | 'uploaded';
}

interface UpdateQuestionSetParams {
  userId: string;
  questionSetId: string;
  name?: string;
  description?: string;
  questions?: ParsedQuestion[];
  /** QA-BL-087 follow-up — optional expected `version` (optimistic concurrency); absent = last-write-wins. */
  version?: unknown;
}

interface ListQuestionSetsParams {
  userId: string;
  page: number;
  limit: number;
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

/**
 * Shared trust boundary for both create and update — same normalization used by the uploaded-file parser (5B), so a
 * saved set and a parsed file agree on the same contract. Also used by the organization-scoped
 * InstituteQuestionSetService so both surfaces enforce the same bounds.
 */
export function normalizeAndValidateQuestions(questions: ParsedQuestion[]): IQuestionSetQuestion[] {
  const normalized = normalizeUploadedQuestions(questions);
  if (normalized.length === 0) {
    throw new ApiError(400, 'No valid questions found');
  }
  if (normalized.length > MAX_UPLOADED_QUESTIONS) {
    throw new ApiError(400, `Question set must contain at most ${MAX_UPLOADED_QUESTIONS} questions`);
  }
  // QA-BL-108 — per-question length bounds (checked on the normalized text).
  normalized.forEach((q, i) => {
    if (q.questionText.length > MAX_QUESTION_SET_QUESTION_TEXT_LENGTH) {
      throw new ApiError(400, `Question ${i + 1} exceeds the maximum length of ${MAX_QUESTION_SET_QUESTION_TEXT_LENGTH} characters`);
    }
    if (q.referenceAnswer && q.referenceAnswer.length > MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH) {
      throw new ApiError(
        400,
        `The reference answer of question ${i + 1} exceeds the maximum length of ${MAX_QUESTION_SET_REFERENCE_ANSWER_LENGTH} characters`
      );
    }
  });
  return normalized;
}

/**
 * QA-BL-087 — the atomic update document for a question-set edit. A
 * load-mutate-save() of the `questions` array raced: two concurrent edits
 * both loaded version N and the second save failed with a Mongoose
 * VersionError (500). Edits are full replacements by contract (never a
 * per-index merge), so a single conditional findOneAndUpdate applies each
 * edit atomically; concurrent edits resolve as last-write-wins, each one a
 * complete, consistent snapshot. Returns null when there is nothing to change.
 */
export function buildQuestionSetUpdate(fields: {
  name?: string;
  description?: string;
  questions?: ParsedQuestion[];
}): { $set: Record<string, unknown>; $unset?: Record<string, ''>; $inc: Record<string, number> } | null {
  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ''> = {};
  if (fields.name !== undefined) $set.name = fields.name.trim();
  if (fields.description !== undefined) {
    const description = fields.description.trim();
    if (description) $set.description = description;
    else $unset.description = '';
  }
  // Full replacement only — no per-index merge, so a stale/partial client
  // payload can never silently blend with the previously saved snapshot.
  if (fields.questions !== undefined) $set.questions = normalizeAndValidateQuestions(fields.questions);
  if (Object.keys($set).length === 0 && Object.keys($unset).length === 0) return null;
  return { $set, ...(Object.keys($unset).length ? { $unset } : {}), $inc: { __v: 1 } };
}

export const QUESTION_SET_VERSION_CONFLICT = 'QUESTION_SET_VERSION_CONFLICT';

/**
 * QA-BL-087 follow-up (Phase 2D) — validates the optional expected version of a question-set edit. The client sends
 * the `version` it last read (GET responses expose it) in the PUT body. Absent (undefined) keeps the backward-compatible
 * last-write-wins behaviour; anything other than a non-negative integer is a 400. The route validates the personal
 * endpoint first; this is the service-level check both surfaces share (the organization route has no validator).
 */
export function parseExpectedQuestionSetVersion(version: unknown): number | undefined {
  if (version === undefined) return undefined;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new ApiError(400, 'version must be a non-negative integer', [
      { field: 'version', message: 'version must be a non-negative integer' },
    ]);
  }
  return version;
}

/**
 * QA-BL-087 follow-up (Phase 2D) — the shared, scope-bound update used by the personal and organization services.
 * Without an expected version the edit is the Phase 2C atomic last-write-wins update. With one, the update matches only
 * `{...scopeFilter, __v: expected}`: a stale version changes nothing and is a 409 QUESTION_SET_VERSION_CONFLICT (with
 * the current version), a missing/out-of-scope set stays a 404. Every applied update increments the version.
 */
export async function applyQuestionSetUpdate(
  scopeFilter: Record<string, unknown>,
  fields: { name?: string; description?: string; questions?: ParsedQuestion[]; version?: unknown }
) {
  const expectedVersion = parseExpectedQuestionSetVersion(fields.version);
  const update = buildQuestionSetUpdate(fields);
  const versionFilter = expectedVersion === undefined ? {} : { __v: expectedVersion };

  const questionSet = update
    ? await QuestionSet.findOneAndUpdate({ ...scopeFilter, ...versionFilter }, update, { new: true, runValidators: true }).lean()
    : await QuestionSet.findOne({ ...scopeFilter, ...versionFilter }).lean();
  if (questionSet) return questionSet;

  if (expectedVersion !== undefined) {
    const current = await QuestionSet.findOne(scopeFilter).select('__v').lean();
    if (current) {
      const currentVersion = (current as { __v?: number }).__v ?? 0;
      throw new ApiError(
        409,
        'The question set was changed by someone else. Reload it and apply your changes again.',
        { currentVersion, expectedVersion },
        QUESTION_SET_VERSION_CONFLICT
      );
    }
  }
  throw new ApiError(404, 'Question set not found');
}

export class QuestionSetService {
  async createQuestionSet(params: CreateQuestionSetParams) {
    const questions = normalizeAndValidateQuestions(params.questions);

    const questionSet = new QuestionSet({
      userId: new Types.ObjectId(params.userId),
      name: params.name.trim(),
      description: params.description?.trim() || undefined,
      questions,
      source: params.source || 'manual',
    });

    await questionSet.save();
    return this.toDetail(questionSet.toObject());
  }

  async getQuestionSets(params: ListQuestionSetsParams): Promise<{
    questionSets: Array<{
      id: string;
      name: string;
      description?: string;
      source: 'manual' | 'uploaded';
      totalQuestions: number;
      questionsWithAnswers: number;
      version: number;
      createdAt: Date;
      updatedAt: Date;
    }>;
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    const { userId, page, limit } = params;
    // Personal scope only — explicit, so this can never start returning
    // organization-scoped sets for the same user once those exist.
    const filter = buildTenantOwnerFilter({ userId });
    const skip = (page - 1) * limit;

    const [sets, total] = await Promise.all([
      QuestionSet.find(filter).sort({ updatedAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      QuestionSet.countDocuments(filter),
    ]);

    const questionSets = sets.map((s) => {
      const summary = summarize(s.questions);
      return {
        id: s._id.toString(),
        name: s.name,
        description: s.description,
        source: s.source,
        totalQuestions: summary.totalQuestions,
        questionsWithAnswers: summary.questionsWithAnswers,
        // QA-BL-087 follow-up — additive: the version a PUT may send back.
        version: (s as { __v?: number }).__v ?? 0,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      };
    });

    return { questionSets, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
  }

  async getQuestionSet(userId: string, questionSetId: string) {
    const questionSet = await QuestionSet.findOne({ _id: questionSetId, ...buildTenantOwnerFilter({ userId }) }).lean();
    if (!questionSet) {
      throw new ApiError(404, 'Question set not found');
    }
    return this.toDetail(questionSet);
  }

  async updateQuestionSet(params: UpdateQuestionSetParams) {
    const { userId, questionSetId, name, description, questions, version } = params;

    const filter = { _id: questionSetId, ...buildTenantOwnerFilter({ userId }) };
    // Validated before any write; the write itself is one atomic,
    // ownership-scoped findOneAndUpdate (QA-BL-087), version-checked when the
    // client supplied the version it last read (QA-BL-087 follow-up).
    const questionSet = await applyQuestionSetUpdate(filter, { name, description, questions, version });
    return this.toDetail(questionSet);
  }

  async deleteQuestionSet(userId: string, questionSetId: string): Promise<void> {
    const result = await QuestionSet.deleteOne({ _id: questionSetId, ...buildTenantOwnerFilter({ userId }) });
    if (result.deletedCount === 0) {
      throw new ApiError(404, 'Question set not found');
    }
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
  }) {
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

export const questionSetService = new QuestionSetService();
