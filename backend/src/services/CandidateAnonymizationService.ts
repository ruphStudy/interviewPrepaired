import crypto from 'crypto';
import { Model, Types } from 'mongoose';
import { IEmployerCandidate } from '../models/EmployerCandidate.model';
import EmployerApplicationSkillIntelligence from '../models/EmployerApplicationSkillIntelligence.model';
import EmployerCandidateCommunication from '../models/EmployerCandidateCommunication.model';
import EmployerCandidateResumeAnalysis from '../models/EmployerCandidateResumeAnalysis.model';
import EmployerCandidateScreening from '../models/EmployerCandidateScreening.model';
import EmployerCandidateScreeningGap from '../models/EmployerCandidateScreeningGap.model';
import EmployerCandidateScreeningScore from '../models/EmployerCandidateScreeningScore.model';
import EmployerCandidateShortlistDecision from '../models/EmployerCandidateShortlistDecision.model';
import EmployerCandidateSkillEdge from '../models/EmployerCandidateSkillEdge.model';
import EmployerCandidateSkillEvolution from '../models/EmployerCandidateSkillEvolution.model';
import EmployerCandidateSkillMemory from '../models/EmployerCandidateSkillMemory.model';
import EmployerCandidateSourceAttribution from '../models/EmployerCandidateSourceAttribution.model';
import EmployerCollaborationNotification from '../models/EmployerCollaborationNotification.model';
import EmployerCrossAssessmentTalentIntelligence from '../models/EmployerCrossAssessmentTalentIntelligence.model';
import EmployerHiringAssessmentFinalization from '../models/EmployerHiringAssessmentFinalization.model';
import EmployerHiringAssessmentReport from '../models/EmployerHiringAssessmentReport.model';
import EmployerHiringAssessmentResult from '../models/EmployerHiringAssessmentResult.model';
import EmployerHiringEvidenceMatrix from '../models/EmployerHiringEvidenceMatrix.model';
import EmployerHiringFollowUpPlan from '../models/EmployerHiringFollowUpPlan.model';
import EmployerHiringOutcome from '../models/EmployerHiringOutcome.model';
import EmployerInterviewBlueprint from '../models/EmployerInterviewBlueprint.model';
import EmployerInterviewCompetencyRubric from '../models/EmployerInterviewCompetencyRubric.model';
import EmployerInterviewInvitation from '../models/EmployerInterviewInvitation.model';
import EmployerJobApplication from '../models/EmployerJobApplication.model';
import EmployerJobApplicationActivity from '../models/EmployerJobApplicationActivity.model';
import EmployerJobApplicationCollaborator from '../models/EmployerJobApplicationCollaborator.model';
import EmployerJobApplicationDecision from '../models/EmployerJobApplicationDecision.model';
import EmployerJobApplicationNote from '../models/EmployerJobApplicationNote.model';
import EmployerUnifiedTalentProfile from '../models/EmployerUnifiedTalentProfile.model';
import { EmailDelivery } from '../models/EmailDelivery.model';
import { Interview } from '../models/interview.model';
import { EmployerInterviewInvitationStatus } from '../constants/employerInterviewInvitation';
import {
  DELETION_PLACEHOLDER_DOMAIN,
  LEGACY_DELETION_PLACEHOLDER_DOMAIN,
  deletionPlaceholderEmail,
  isDeletionPlaceholderEmail,
  isPlaceholderEmailForId,
} from '../utils/deletionPlaceholder';

/** Placeholder identity written in place of an anonymized candidate's name and email. */
export const ANONYMIZED_FIRST_NAME = 'Deleted';
export const ANONYMIZED_LAST_NAME = 'Candidate';
export const ANONYMIZED_DISPLAY_NAME = `${ANONYMIZED_FIRST_NAME} ${ANONYMIZED_LAST_NAME}`;
export const REDACTED = '[redacted]';
/**
 * QA-BL-019 / QA-BL-129: the placeholder address uses the reserved `.invalid` top-level domain (RFC 2606 / RFC 6761),
 * which is guaranteed never to resolve. The format is shared with account deletion (src/utils/deletionPlaceholder.ts).
 */
export const ANONYMIZED_EMAIL_DOMAIN = `@${DELETION_PLACEHOLDER_DOMAIN}`;
/** Placeholder domain written before QA-BL-019. Rows anonymized then still carry it and are still recognised. */
export const LEGACY_ANONYMIZED_EMAIL_DOMAIN = `@${LEGACY_DELETION_PLACEHOLDER_DOMAIN}`;

export function anonymizedCandidateEmail(candidateId: Types.ObjectId | string): string {
  return deletionPlaceholderEmail(candidateId);
}

/**
 * True for an address SHAPED like an anonymization placeholder, current or legacy (`deleted.<id>@deleted.inv`).
 * Shape only — never use this to decide whether a candidate IS anonymized (QA-BL-128); use isAnonymizedCandidate.
 */
export function isAnonymizedPlaceholderEmail(email: unknown): boolean {
  return isDeletionPlaceholderEmail(email);
}

/**
 * The candidate fields isAnonymizedCandidate reads. Structural, so a hydrated document and a `.lean()` row both fit.
 */
export interface CandidateAnonymizationStateFields {
  _id?: unknown;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  notes?: string | null;
  linkedinUrl?: string | null;
  portfolioUrl?: string | null;
  githubUrl?: string | null;
  tags?: string[] | null;
  anonymizedAt?: Date | null;
}

/**
 * Personal fields that EVERY version of candidate anonymization has cleared (PR-PRIVACY-3 onwards). Later versions
 * also clear headline, company, title, location, notice period and salary, but legacy rows may still hold those, so
 * they are not part of the legacy evidence.
 */
export const ALWAYS_CLEARED_CANDIDATE_FIELDS = ['phone', 'notes', 'linkedinUrl', 'portfolioUrl', 'githubUrl', 'tags'] as const;

/** QA-BL-139 (7): the EmployerCandidate fields isAnonymizedCandidate reads, for callers that load a projection. */
export const CANDIDATE_ANONYMIZATION_STATE_SELECT = ['_id', 'anonymizedAt', 'firstName', 'lastName', 'email', ...ALWAYS_CLEARED_CANDIDATE_FIELDS].join(' ');

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * QA-BL-128 — legacy evidence that a row WITHOUT `anonymizedAt` was anonymized before the explicit state existed: the
 * email is exactly the placeholder anonymization writes for THIS row's own id (current or legacy domain), the name is
 * the placeholder name, and every always-cleared personal field is empty. An email pattern alone is never enough.
 * Returns the reasons it is NOT legacy evidence (empty array = evidence present).
 */
export function legacyAnonymizationEvidenceGaps(candidate: CandidateAnonymizationStateFields): string[] {
  const gaps: string[] = [];
  const id = candidate._id === undefined || candidate._id === null ? null : String(candidate._id);
  if (!id || !isPlaceholderEmailForId(candidate.email, id)) gaps.push('email_not_own_placeholder');
  if (candidate.firstName !== ANONYMIZED_FIRST_NAME || candidate.lastName !== ANONYMIZED_LAST_NAME) gaps.push('name_not_placeholder');
  for (const field of ALWAYS_CLEARED_CANDIDATE_FIELDS) {
    if (!isEmptyValue(candidate[field])) gaps.push(`${field}_present`);
  }
  return gaps;
}

/**
 * QA-BL-128 — whether a candidate is anonymized. The explicit `anonymizedAt` state decides. Compatibility for rows
 * anonymized before that field existed (until the backfill migration has run): a row is also treated as anonymized
 * when it carries the full legacy evidence (see legacyAnonymizationEvidenceGaps). A row with a placeholder-looking
 * email but real personal data is NOT anonymized.
 */
export function isAnonymizedCandidate(candidate: CandidateAnonymizationStateFields): boolean {
  if (candidate.anonymizedAt) return true;
  return legacyAnonymizationEvidenceGaps(candidate).length === 0;
}

/**
 * Every collection that holds rows about one employer candidate, keyed by
 * { organizationId, candidateId }. Each is swept for the candidate's own
 * identifiers (name, email, phone, profile links) inside ANY string value,
 * including free text written by recruiters or generated by AI (notes,
 * communication summaries, report narratives). Rows are kept: they are the
 * organization's hiring records, and only the personal identifiers go.
 */
const CANDIDATE_LINKED_MODELS: ReadonlyArray<Model<any>> = [
  EmployerApplicationSkillIntelligence,
  EmployerCandidateCommunication,
  EmployerCandidateResumeAnalysis,
  EmployerCandidateScreening,
  EmployerCandidateScreeningGap,
  EmployerCandidateScreeningScore,
  EmployerCandidateShortlistDecision,
  EmployerCandidateSkillEdge,
  EmployerCandidateSkillEvolution,
  EmployerCandidateSkillMemory,
  EmployerCandidateSourceAttribution,
  EmployerCollaborationNotification,
  EmployerCrossAssessmentTalentIntelligence,
  EmployerHiringAssessmentFinalization,
  EmployerHiringAssessmentReport,
  EmployerHiringAssessmentResult,
  EmployerHiringEvidenceMatrix,
  EmployerHiringFollowUpPlan,
  EmployerHiringOutcome,
  EmployerInterviewBlueprint,
  EmployerInterviewCompetencyRubric,
  EmployerInterviewInvitation,
  EmployerJobApplication,
  EmployerJobApplicationActivity,
  EmployerJobApplicationCollaborator,
  EmployerJobApplicationDecision,
  EmployerJobApplicationNote,
  EmployerUnifiedTalentProfile,
];

/** Keys never rewritten by the sweep: identifiers and audit timestamps. */
const PRESERVED_KEYS = new Set(['_id', '__v', 'organizationId', 'candidateId', 'employerCandidateId', 'createdAt', 'updatedAt']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a redactor for a candidate's identifiers. Full names, emails, phone
 * numbers and URLs match case-insensitively anywhere; a single first or last
 * name (3+ characters) matches only as a whole word with its exact case, so
 * ordinary lowercase words are not destroyed.
 */
export function buildIdentifierRedactor(identifiers: Iterable<string | undefined | null>): (value: string) => string {
  const literal: string[] = [];
  const words: string[] = [];
  for (const raw of identifiers) {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value || value === REDACTED) continue;
    if (/\s|@|\/|\d/.test(value)) {
      if (value.length >= 5) literal.push(value);
      const digits = value.replace(/\D/g, '');
      if (!/@|\//.test(value) && digits.length >= 7) {
        if (digits !== value) literal.push(digits);
        // The same number written without its country code.
        if (digits.length > 10) literal.push(digits.slice(-10));
      }
    } else if (value.length >= 3) {
      words.push(value);
    }
  }
  const patterns: RegExp[] = [];
  const uniqueLiteral = [...new Set(literal)].sort((a, b) => b.length - a.length);
  if (uniqueLiteral.length > 0) patterns.push(new RegExp(uniqueLiteral.map(escapeRegExp).join('|'), 'gi'));
  const uniqueWords = [...new Set(words)];
  if (uniqueWords.length > 0) {
    patterns.push(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${uniqueWords.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'gu'));
  }
  if (patterns.length === 0) return (value) => value;
  return (value) => patterns.reduce((text, pattern) => text.replace(pattern, REDACTED), value);
}

function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Returns a redacted deep copy, or the same reference when nothing changed. */
function redactDeep(value: unknown, redact: (s: string) => string): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const out = redactDeep(item, redact);
      if (out !== item) changed = true;
      return out;
    });
    return changed ? next : value;
  }
  if (isPlainContainer(value)) {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const out = redactDeep(item, redact);
      if (out !== item) changed = true;
      next[key] = out;
    }
    return changed ? next : value;
  }
  return value;
}

export interface CandidateAnonymizationSummary {
  redactedDocuments: number;
  resumeAnalysesMinimized: number;
  talentProfilesUpdated: number;
  invitationsAnonymized: number;
  invitationsRevoked: number;
  emailDeliveriesAnonymized: number;
}

class CandidateAnonymizationService {
  /**
   * Removes the candidate's personal data from every record derived from or
   * linked to them, inside one organization (QA-BL-053). Must run BEFORE the
   * candidate row itself is anonymized, so the original identifiers are still
   * known; safe to run again (a repeat finds nothing left to change).
   */
  async anonymizeRelatedRecords(candidate: IEmployerCandidate): Promise<CandidateAnonymizationSummary> {
    const organizationId = candidate.organizationId;
    const candidateId = candidate._id as Types.ObjectId;
    const scope = { organizationId, candidateId };
    const placeholderEmail = anonymizedCandidateEmail(candidateId);

    const [analyses, invitations] = await Promise.all([
      EmployerCandidateResumeAnalysis.find(scope).select('profile').lean(),
      EmployerInterviewInvitation.find(scope).select('invitedEmail invitedName').lean(),
    ]);

    // Identifiers known for this candidate: the candidate row's CURRENT values,
    // everything parsed from their resumes, and the addresses their interview
    // invitations were sent to.
    //
    // QA-BL-137: the row's current identifiers are ALWAYS included, even when
    // the row is already flagged anonymized (`anonymizedAt`): personal data
    // written back onto the row after an earlier anonymization must still be
    // swept from related records on a repeat. Only the anonymization
    // placeholders themselves are skipped (they identify no one, and a
    // placeholder first/last name as a word pattern would redact ordinary text).
    const identifiers: Array<string | undefined> = [];
    const firstName = candidate.firstName === ANONYMIZED_FIRST_NAME ? undefined : candidate.firstName;
    const lastName = candidate.lastName === ANONYMIZED_LAST_NAME ? undefined : candidate.lastName;
    identifiers.push(
      firstName || lastName ? `${candidate.firstName ?? ''} ${candidate.lastName ?? ''}`.trim() : undefined,
      firstName,
      lastName,
      candidate.email,
      candidate.phone,
      candidate.linkedinUrl,
      candidate.portfolioUrl,
      candidate.githubUrl
    );
    for (const analysis of analyses) {
      const profile = (analysis as { profile?: Record<string, any> }).profile;
      const name = profile?.name ?? {};
      const contact = profile?.contact ?? {};
      identifiers.push(name.fullName, name.firstName, name.lastName, contact.email, contact.phone, contact.linkedinUrl, contact.githubUrl, contact.portfolioUrl);
    }
    for (const invitation of invitations) {
      if (invitation.invitedEmail !== placeholderEmail && !isAnonymizedPlaceholderEmail(invitation.invitedEmail)) identifiers.push(invitation.invitedEmail);
      identifiers.push(invitation.invitedName);
    }
    const redact = buildIdentifierRedactor(identifiers.filter((v) => v !== ANONYMIZED_DISPLAY_NAME && v !== placeholderEmail && !isAnonymizedPlaceholderEmail(v)));

    const summary: CandidateAnonymizationSummary = {
      redactedDocuments: 0,
      resumeAnalysesMinimized: 0,
      talentProfilesUpdated: 0,
      invitationsAnonymized: 0,
      invitationsRevoked: 0,
      emailDeliveriesAnonymized: 0,
    };

    // 1. Structural clean-up of the records that exist to hold identity.
    summary.resumeAnalysesMinimized = await this.minimizeResumeAnalyses(scope);
    summary.talentProfilesUpdated = (
      await EmployerUnifiedTalentProfile.collection.updateMany(scope, {
        $set: { 'identity.displayName': ANONYMIZED_DISPLAY_NAME, 'identity.primaryEmail': placeholderEmail },
      })
    ).modifiedCount;

    const invitationIds = invitations.map((i) => i._id as Types.ObjectId);
    const now = new Date();
    summary.invitationsRevoked = (
      await EmployerInterviewInvitation.collection.updateMany(
        { ...scope, status: { $in: [EmployerInterviewInvitationStatus.DRAFT, EmployerInterviewInvitationStatus.ACTIVE] } },
        { $set: { status: EmployerInterviewInvitationStatus.REVOKED, revokedAt: now, updatedAt: now } }
      )
    ).modifiedCount;
    summary.invitationsAnonymized = (
      await EmployerInterviewInvitation.collection.updateMany(
        { ...scope, $or: [{ invitedEmail: { $ne: placeholderEmail } }, { invitedName: { $exists: true } }, { message: { $exists: true } }] },
        { $set: { invitedEmail: placeholderEmail }, $unset: { invitedName: '', message: '' } }
      )
    ).modifiedCount;

    // Delivery log rows for this candidate's invitation emails: the address is
    // replaced, held content dropped, and a not-yet-sent retry cancelled. The
    // row itself (template, status, timestamps) is the retained send audit.
    if (invitationIds.length > 0) {
      summary.emailDeliveriesAnonymized = (
        await EmailDelivery.collection.updateMany(
          {
            relatedEntityType: 'EmployerInterviewInvitation',
            relatedEntityId: { $in: invitationIds.map((id) => id.toString()) },
            recipient: { $ne: placeholderEmail },
          },
          [
            {
              $set: {
                recipient: placeholderEmail,
                recipientHash: crypto.createHash('sha256').update(placeholderEmail).digest('hex'),
                status: { $cond: [{ $in: ['$status', ['queued', 'failed']] }, 'cancelled', '$status'] },
              },
            },
            { $unset: ['pendingContent'] },
          ]
        )
      ).modifiedCount;
    }

    // 2. Identifier sweep over every string in every linked record (free
    //    text included), plus the organization's interview rows for them.
    for (const model of CANDIDATE_LINKED_MODELS) {
      // eslint-disable-next-line no-await-in-loop
      summary.redactedDocuments += await this.redactCollection(model, scope, redact);
    }
    summary.redactedDocuments += await this.redactCollection(Interview, { organizationId, employerCandidateId: candidateId }, redact);

    return summary;
  }

  /**
   * A parsed resume keeps only what candidate-intelligence features score
   * against (skills, tools, certifications, languages, experience length,
   * role titles and degree fields). Name, contact details, free-text summary,
   * employers, schools, dates, project names and descriptions are removed.
   */
  private async minimizeResumeAnalyses(scope: { organizationId: Types.ObjectId; candidateId: Types.ObjectId }): Promise<number> {
    const analyses = await EmployerCandidateResumeAnalysis.find({ ...scope, profile: { $exists: true } }).select('profile').lean();
    let minimized = 0;
    for (const analysis of analyses) {
      const p = (analysis as { profile?: Record<string, any> }).profile;
      if (!p) continue;
      const next = {
        totalExperienceYears: p.totalExperienceYears,
        experience: (p.experience ?? []).map((e: Record<string, any>) => ({
          title: e.title,
          isCurrent: e.isCurrent,
          durationMonths: e.durationMonths,
          responsibilities: [],
          achievements: [],
          technologies: e.technologies ?? [],
        })),
        education: (p.education ?? []).map((e: Record<string, any>) => ({ degree: e.degree, field: e.field })),
        skills: p.skills ?? [],
        toolsTechnologies: p.toolsTechnologies ?? [],
        certifications: p.certifications ?? [],
        projects: (p.projects ?? []).map((pr: Record<string, any>) => ({ technologies: pr.technologies ?? [] })),
        languages: p.languages ?? [],
        confidence: p.confidence ?? { overall: 0, ambiguousSections: [] },
      };
      const stripUndefined = JSON.parse(JSON.stringify(next));
      if (JSON.stringify(stripUndefined) === JSON.stringify(p)) continue;
      // eslint-disable-next-line no-await-in-loop
      await EmployerCandidateResumeAnalysis.collection.updateOne({ _id: analysis._id }, { $set: { profile: stripUndefined } });
      minimized += 1;
    }
    return minimized;
  }

  private async redactCollection(model: Model<any>, filter: Record<string, unknown>, redact: (s: string) => string): Promise<number> {
    const docs = await model.collection.find(filter).toArray();
    let changedDocs = 0;
    for (const doc of docs) {
      const $set: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(doc)) {
        if (PRESERVED_KEYS.has(key)) continue;
        const out = redactDeep(value, redact);
        if (out !== value) $set[key] = out;
      }
      if (Object.keys($set).length > 0) {
        // eslint-disable-next-line no-await-in-loop
        await model.collection.updateOne({ _id: doc._id }, { $set });
        changedDocs += 1;
      }
    }
    return changedDocs;
  }
}

export const candidateAnonymizationService = new CandidateAnonymizationService();
