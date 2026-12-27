import crypto from 'crypto';
import mongoose, { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import EmployerJob, { IEmployerJob } from '../models/EmployerJob.model';
import { EmployerJobStatus } from '../constants/employerJob';
import EmployerCandidate from '../models/EmployerCandidate.model';
import { EmployerCandidateStatus } from '../constants/employerCandidate';
import EmployerJobApplication from '../models/EmployerJobApplication.model';
import EmployerInterviewBlueprint, { IEmployerInterviewBlueprint } from '../models/EmployerInterviewBlueprint.model';
import { EmployerInterviewBlueprintStatus } from '../constants/employerInterviewBlueprint';
import EmployerInterviewCompetencyRubric from '../models/EmployerInterviewCompetencyRubric.model';
import EmployerInterviewInvitation from '../models/EmployerInterviewInvitation.model';
import { EmployerInterviewInvitationStatus } from '../constants/employerInterviewInvitation';
import Interview, { IInterview } from '../models/interview.model';
import { InterviewPurpose, InterviewStatus } from '../constants/interview';
import EmployerInterviewScenario, { IEmployerInterviewScenario } from '../models/EmployerInterviewScenario.model';
import EmployerInterviewScenarioQuestionSet, { IEmployerInterviewScenarioQuestionSet } from '../models/EmployerInterviewScenarioQuestionSet.model';
import EmployerInterviewScenarioSession, { IEmployerInterviewScenarioSession } from '../models/EmployerInterviewScenarioSession.model';
import EmployerCodingQuestion, { IEmployerCodingQuestion } from '../models/EmployerCodingQuestion.model';
import EmployerCodingTestCase from '../models/EmployerCodingTestCase.model';
import EmployerCodingAssessmentSession, { IEmployerCodingAssessmentSession } from '../models/EmployerCodingAssessmentSession.model';
import EmployerCodingSubmission from '../models/EmployerCodingSubmission.model';
import { employerCodingExecutionService } from './EmployerCodingExecutionService';
import { employerAssessmentProctoringEventService, RecordProctoringEventInput } from './EmployerAssessmentProctoringEventService';
import { employerAssessmentProctoringConfigService } from './EmployerAssessmentProctoringConfigService';
import { employerHiringWorkflowService } from './EmployerHiringWorkflowService';
import { employerIntegrationEventService } from './EmployerIntegrationEventService';
import interviewService from './InterviewService';
import { hiringQuestionMaterializationService } from './HiringQuestionMaterializationService';
import { employerJobApplicationService } from './EmployerJobApplicationService';
import { EmployerJobApplicationStatus } from '../constants/employerJobApplication';
import { OrganizationStatus } from '../constants/organization';
import { CANDIDATE_ASSESSMENT_CONSENT_VERSION } from '../constants/employerInterviewInvitation';
import { env } from '../config/environment';
import { ApiError } from '../utils/ApiError';
import { PrivacyErrorCode } from '../constants/privacy';

const MAX_ANSWER_LENGTH = 5000; // matches the schema's own answerText cap
const SCENARIO_SESSION_VERSION = 'scenario-session-v1';
const MAX_ANSWER_DURATION_SECONDS = 3600; // matches the schema's own duration cap
const CODING_SUBMISSION_VERSION = 'coding-submission-v1';
const MAX_SOURCE_CODE_LENGTH = 50_000; // matches the schema's own sourceCode cap
const MAX_CODING_ATTEMPTS = 3;

interface ResolvedChain {
  organization: IOrganization;
  job: IEmployerJob;
  blueprint: IEmployerInterviewBlueprint;
}

/** QA-BL-016: candidate-safe refusal for a new assessment whose organization cannot run one right now. */
export const ASSESSMENT_UNAVAILABLE_CODE = 'ASSESSMENT_UNAVAILABLE';
export const ASSESSMENT_UNAVAILABLE_MESSAGE = 'This assessment is not available right now. Please contact the hiring team or try again later.';

/** QA-BL-096: bounded retries of an answer save that conflicted with an unrelated concurrent change. */
const MAX_ANSWER_SAVE_ATTEMPTS = 3;

/**
 * PUBLIC, unauthenticated candidate invitation access (20D) + hiring
 * session creation/handoff (20E) — no `protect`, no organization RBAC,
 * reachable by anyone holding a valid raw token. This is the ONLY place a
 * raw invitation token is ever hashed and looked up for a public caller;
 * every organization/application/job/candidate/blueprint/rubric id
 * involved is derived EXCLUSIVELY from the matched invitation row itself —
 * nothing is ever trusted from the request beyond the token. Invalid,
 * unknown, revoked, and reference-broken tokens all collapse to the SAME
 * generic 404 so a caller can never learn whether a given token ever
 * existed. Session creation reuses the existing Interview domain (via
 * `InterviewService.createEmployerHiringInterview`) rather than a parallel
 * engine, creates exactly ONE session per accepted invitation, and never
 * calls AI, never sends email, never changes EmployerJobApplication
 * status, never consumes credits, and never creates a candidate account.
 */
export class PublicEmployerInterviewInvitationService {
  /** GET /public/employer-interview-invitations/:token — read-only. Accepted invitations remain readable through the same token until they'd otherwise expire. */
  async getPublicInvitation(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    const chain = await this.resolveChain(invitation);
    return this.toPublicDetail(invitation, chain);
  }

  /**
   * POST /public/employer-interview-invitations/:token/accept — the ONLY
   * mutation here. ACTIVE -> ACCEPTED via an atomic conditional update
   * (status ACTIVE + tokenHash) so concurrent accept requests safely
   * converge on ACCEPTED rather than racing each other. An already-
   * ACCEPTED invitation is treated as an idempotent success. Never creates
   * an interview session, never changes EmployerJobApplication status,
   * never creates a candidate account, never consumes credits, never
   * calls AI, never sends email.
   */
  async acceptInvitation(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    // Validates the full chain (org/job/candidate/blueprint/rubric) and
    // lazily expires — throws for EXPIRED/REVOKED, lets ACTIVE/ACCEPTED through.
    const chain = await this.resolveChain(invitation);

    if (invitation.status === EmployerInterviewInvitationStatus.ACCEPTED) {
      return this.toPublicDetail(invitation, chain);
    }

    // QA-BL-016: accepting is the start of a NEW assessment — refused while the owning organization is suspended.
    this.assertOrganizationAcceptsNewAssessments(chain.organization);

    const accepted = await EmployerInterviewInvitation.findOneAndUpdate(
      { _id: invitation._id, tokenHash, status: EmployerInterviewInvitationStatus.ACTIVE },
      { $set: { status: EmployerInterviewInvitationStatus.ACCEPTED, acceptedAt: new Date() } },
      { new: true }
    );

    // If we lost the race, another concurrent accept already flipped it —
    // re-fetch the now-settled row rather than erroring; both callers
    // converge on the same accepted state.
    const finalDoc = accepted ?? (await EmployerInterviewInvitation.findOne({ tokenHash }));
    if (!finalDoc) {
      throw this.notFoundError();
    }

    return this.toPublicDetail(finalDoc, chain);
  }

  /**
   * QA-BL-046/047 (QA-6B): resolves a raw token for a SIGNED-IN candidate's identity claim
   * (POST /candidate-portal/links/claim, CandidateIdentityLinkService). The token must be valid, unrevoked and unexpired
   * (an ACCEPTED invitation past its expiry is refused too) and its full reference chain intact, exactly as for every
   * public step. Returns only internal ids and the invited address; never called by an anonymous route. Throws the same
   * generic 404/410 as the public steps; the claim maps every refusal onto one generic answer.
   */
  async resolveInvitationForClaim(
    rawToken: string
  ): Promise<{ organizationId: Types.ObjectId; candidateId: Types.ObjectId; invitedEmail: string }> {
    this.assertTokenFormat(rawToken);
    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash: this.hashToken(rawToken) });
    if (!invitation) {
      throw this.notFoundError();
    }
    await this.resolveChain(invitation);
    if (invitation.expiresAt.getTime() <= Date.now()) {
      throw new ApiError(410, 'This invitation has expired.');
    }
    return { organizationId: invitation.organizationId, candidateId: invitation.candidateId, invitedEmail: invitation.invitedEmail };
  }

  /**
   * GET /public/employer-interview-invitations/:token/consent (PR-PRIVACY-4)
   * — candidate-safe assessment disclosure. NEVER reveals any hidden
   * rubric/scoring criteria — organization identity, purpose, and a
   * neutral AI-processing note only.
   */
  async getConsentDisclosure(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }
    const chain = await this.resolveChain(invitation);

    return {
      organizationName: chain.organization.name,
      jobTitle: chain.job.title,
      disclosure: `${chain.organization.name} is inviting you to complete a hiring assessment for the ${chain.job.title} role. Your responses (including AI-assisted evaluation of your answers) will be used by ${chain.organization.name} to assess your candidacy for this role.`,
      privacyPolicyUrl: env.privacyPolicyUrl || null,
      consentVersion: CANDIDATE_ASSESSMENT_CONSENT_VERSION,
      alreadyConsented: Boolean(invitation.candidateConsentAt),
      consentedAt: invitation.candidateConsentAt,
    };
  }

  /**
   * POST /public/employer-interview-invitations/:token/consent
   * (PR-PRIVACY-4) — idempotent: recording consent again (e.g. a retried
   * request) never overwrites the original `candidateConsentAt`.
   */
  async recordConsent(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }
    await this.resolveChain(invitation);

    if (!invitation.candidateConsentAt) {
      await EmployerInterviewInvitation.updateOne(
        { _id: invitation._id, candidateConsentAt: { $exists: false } },
        { $set: { candidateConsentAt: new Date(), consentVersion: CANDIDATE_ASSESSMENT_CONSENT_VERSION } }
      );
    }

    const finalDoc = await EmployerInterviewInvitation.findOne({ tokenHash });
    return {
      alreadyConsented: true,
      consentedAt: finalDoc?.candidateConsentAt,
      consentVersion: finalDoc?.consentVersion,
    };
  }

  /**
   * POST /public/employer-interview-invitations/:token/session — creates
   * exactly ONE hiring-assessment Interview session for an ACCEPTED
   * invitation (20E). ACTIVE-but-not-yet-accepted is rejected with a
   * clear 409. Idempotent: an already-linked session is returned as-is; a
   * concurrent duplicate create is caught via the Interview model's own
   * unique {employerInvitationId} index (E11000) and resolved by
   * refetching the winner — never a second session, ever. No AI, no
   * email, no EmployerJobApplication status change, no credit
   * consumption, no candidate account.
   */
  async createSession(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    const chain = await this.resolveChain(invitation);

    if (invitation.status === EmployerInterviewInvitationStatus.ACTIVE) {
      throw new ApiError(409, 'Accept the invitation first.');
    }
    // resolveChain only ever lets ACTIVE or ACCEPTED through, and ACTIVE is
    // excluded above, so invitation.status is ACCEPTED from here on.

    // Candidate privacy consent gate (PR-PRIVACY-4) — the assessment may
    // not begin until the candidate has explicitly acknowledged the
    // disclosure (org identity, purpose, AI-processing note).
    if (!invitation.candidateConsentAt) {
      throw new ApiError(400, 'Please acknowledge the assessment disclosure before starting.', undefined, PrivacyErrorCode.CONSENT_REQUIRED);
    }

    // Idempotent fast path — a session already exists for this invitation.
    if (invitation.interviewId) {
      const existing = await Interview.findById(invitation.interviewId);
      if (existing) {
        return this.toSessionDetail(existing, chain);
      }
      // Reverse pointer set but target missing (shouldn't normally happen) — fall through and create/refetch via the authoritative unique index below.
    }

    // QA-BL-016: creating the session starts a NEW assessment — refused while the owning organization is suspended.
    // An already-created session (the fast path above) is an in-progress journey and is deliberately left unchanged.
    this.assertOrganizationAcceptsNewAssessments(chain.organization);

    const blueprintContent = chain.blueprint.blueprint!;
    let interview: IInterview;
    try {
      interview = await interviewService.createEmployerHiringInterview({
        organizationId: chain.organization._id.toString(),
        jobId: invitation.jobId.toString(),
        jobTitle: chain.job.title,
        candidateId: invitation.candidateId.toString(),
        applicationId: invitation.applicationId.toString(),
        invitationId: invitation._id.toString(),
        blueprintId: invitation.blueprintId.toString(),
        rubricId: invitation.rubricId.toString(),
        totalQuestions: blueprintContent.metadata.totalPlannedQuestions,
      });
    } catch (error: any) {
      if (error?.code !== 11000) {
        throw error;
      }
      // Concurrent duplicate create — the Interview's own unique index is
      // the authoritative guard; refetch whoever actually won.
      const winner = await Interview.findOne({ employerInvitationId: invitation._id });
      if (!winner) {
        throw new ApiError(409, 'Interview session is already being prepared — please try again shortly');
      }
      interview = winner;
    }

    // Best-effort reverse-link for fast future lookups — never load-bearing for correctness.
    if (!invitation.interviewId) {
      await EmployerInterviewInvitation.updateOne(
        { _id: invitation._id, interviewId: { $exists: false } },
        { $set: { interviewId: interview._id } }
      );
    }

    // Best-effort (31D) — emitEvent never throws; de-duplicated by (eventType, sourceArtifact) for a retried/concurrent create.
    await employerIntegrationEventService.emitEvent({
      organizationId: chain.organization._id,
      eventType: 'interview_started',
      applicationId: invitation.applicationId,
      jobId: invitation.jobId,
      interviewId: interview._id,
      sourceArtifactType: 'Interview',
      sourceArtifactId: interview._id.toString(),
    });

    return this.toSessionDetail(interview, chain);
  }

  /** GET /public/employer-interview-invitations/:token/session — read-only. Returns the linked session summary, or null if none has been created yet. */
  async getSession(rawToken: string): Promise<Record<string, unknown> | null> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    const chain = await this.resolveChain(invitation);

    if (!invitation.interviewId) {
      return null;
    }
    const interview = await Interview.findById(invitation.interviewId);
    if (!interview) {
      return null;
    }

    return this.toSessionDetail(interview, chain);
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/questions
   * (21A) — materializes the session's final candidate-facing questions
   * from the exact blueprint/rubric it was created against. Requires an
   * ACCEPTED invitation with an existing session; idempotent (an
   * already-materialized session is returned as-is, no new AI call).
   */
  async createSessionQuestions(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    const chain = await this.resolveChain(invitation);

    if (invitation.status === EmployerInterviewInvitationStatus.ACTIVE) {
      throw new ApiError(409, 'Accept the invitation first.');
    }
    if (!invitation.interviewId) {
      throw new ApiError(409, 'Prepare the interview session first.');
    }

    const interview = await hiringQuestionMaterializationService.materialize(
      chain.organization._id.toString(),
      invitation.interviewId.toString()
    );

    return this.toQuestionsDetail(interview);
  }

  /** GET /public/employer-interview-invitations/:token/session/questions — read-only. Returns the candidate-safe question list, or null if no session exists yet. */
  async getSessionQuestions(rawToken: string): Promise<Record<string, unknown> | null> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    await this.resolveChain(invitation);

    if (!invitation.interviewId) {
      return null;
    }
    const interview = await Interview.findById(invitation.interviewId);
    if (!interview) {
      return null;
    }

    return this.toQuestionsDetail(interview);
  }

  /**
   * GET /public/employer-interview-invitations/:token/session/assessment
   * (21B) — candidate-safe progress + question list, with `answerText`
   * populated only for questions the candidate has already saved. Returns
   * null (never throws) when the invitation isn't accepted yet or no
   * materialized session exists — mirrors the existing getSession/
   * getSessionQuestions "not ready" convention.
   */
  async getAssessment(rawToken: string): Promise<Record<string, unknown> | null> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED || !invitation.interviewId) {
      return null;
    }

    const interview = await Interview.findById(invitation.interviewId);
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      return null;
    }

    return this.toAssessmentDetail(interview);
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/answers
   * (21B) — saves exactly one answer via the existing
   * `Interview.submitAnswer` instance method (index bounds + answer
   * persistence, no evaluation/AI side effects). `questionIndex` is only
   * ever resolved against THIS session's own `interview.questions` — no
   * id/metadata is ever trusted from the request body beyond the index,
   * text, and duration. Re-answering an already-answered question is
   * rejected with 409, matching the existing practice-interview behavior
   * of never silently overwriting a saved answer.
   */
  async submitAnswer(rawToken: string, questionIndex: number, answerText: string, duration?: number): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED) {
      throw new ApiError(409, 'Accept the invitation first.');
    }
    if (!invitation.interviewId) {
      throw new ApiError(409, 'Prepare the interview session first.');
    }

    let interview: IInterview | null = await Interview.findById(invitation.interviewId);
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      throw new ApiError(404, 'Interview session not found');
    }
    if (interview.questionMaterializationStatus !== 'completed' || interview.questions.length === 0) {
      throw new ApiError(409, 'Interview questions are not ready yet.');
    }
    if (interview.status === InterviewStatus.COMPLETED || interview.status === InterviewStatus.EVALUATED) {
      throw new ApiError(409, 'This interview has already been completed.');
    }
    if (!Number.isInteger(questionIndex) || questionIndex < 0 || questionIndex >= interview.questions.length) {
      throw new ApiError(400, 'Invalid question index');
    }

    const trimmedAnswer = typeof answerText === 'string' ? answerText.trim() : '';
    if (!trimmedAnswer) {
      throw new ApiError(400, 'answerText is required');
    }
    if (trimmedAnswer.length > MAX_ANSWER_LENGTH) {
      throw new ApiError(400, `answerText cannot exceed ${MAX_ANSWER_LENGTH} characters`);
    }

    let safeDuration: number | undefined;
    if (duration !== undefined) {
      if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0 || duration > MAX_ANSWER_DURATION_SECONDS) {
        throw new ApiError(400, `duration must be a number between 0 and ${MAX_ANSWER_DURATION_SECONDS}`);
      }
      safeDuration = duration;
    }

    const existing = interview.questions[questionIndex];
    if (existing.answerText && existing.answerText.trim().length > 0) {
      throw new ApiError(409, 'This question has already been answered.');
    }

    // QA-BL-096: the check above runs on a loaded copy, so it alone cannot stop two concurrent answers to the same
    // question. The save is made conditional in the database: it only matches while this question is still
    // unanswered and the interview is not completed. A concurrent loser matches nothing (DocumentNotFoundError, or a
    // VersionError when the winner's save bumped the document version) and gets the same 409 a sequential repeat gets
    // — the first saved answer is never overwritten. If the conflict came from something else (e.g. a concurrent
    // answer to ANOTHER question), the answer is retried on a fresh copy, a bounded number of times.
    for (let attempt = 1; ; attempt++) {
      const attempted: IInterview = interview;
      attempted.$where = {
        [`questions.${questionIndex}.answerText`]: { $not: /\S/ },
        status: { $nin: [InterviewStatus.COMPLETED, InterviewStatus.EVALUATED] },
      };
      try {
        await interview.submitAnswer(questionIndex, trimmedAnswer, safeDuration);
        break;
      } catch (error) {
        if (!(error instanceof mongoose.Error.DocumentNotFoundError) && !(error instanceof mongoose.Error.VersionError)) {
          throw error;
        }
        const fresh: IInterview | null = await Interview.findById(attempted._id);
        if (!fresh) {
          throw new ApiError(404, 'Interview session not found');
        }
        if (fresh.status === InterviewStatus.COMPLETED || fresh.status === InterviewStatus.EVALUATED) {
          throw new ApiError(409, 'This interview has already been completed.');
        }
        const stored = fresh.questions[questionIndex]?.answerText;
        if (stored && stored.trim().length > 0) {
          throw new ApiError(409, 'This question has already been answered.');
        }
        if (attempt >= MAX_ANSWER_SAVE_ATTEMPTS) {
          throw new ApiError(409, 'The assessment changed while saving this answer. Please try again.');
        }
        interview = fresh;
      } finally {
        attempted.$where = undefined as unknown as Record<string, unknown>;
      }
    }

    return this.toAssessmentDetail(interview);
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/complete
   * (21C) — explicit, hiring-specific, status-only completion. Deliberately
   * does NOT reuse the practice-interview completion path: no evaluation,
   * no final report, no AI call, no credit consumption. IN_PROGRESS ->
   * COMPLETED is an atomic conditional update (never `.save()`, so no
   * practice-side pre-save side effects run); a lost race safely converges
   * on whatever the winner produced. Already COMPLETED/EVALUATED is treated
   * as an idempotent success.
   */
  async completeSession(rawToken: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }

    const chain = await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED) {
      throw new ApiError(409, 'Accept the invitation first.');
    }
    if (!invitation.interviewId) {
      throw new ApiError(409, 'Prepare the interview session first.');
    }

    const interview = await Interview.findById(invitation.interviewId);
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      throw new ApiError(404, 'Interview session not found');
    }

    // Idempotent — already submitted (evaluation, if ever added, moves
    // COMPLETED -> EVALUATED separately; both are a "already done" success here).
    if (interview.status === InterviewStatus.COMPLETED || interview.status === InterviewStatus.EVALUATED) {
      if (interview.completedAt) {
        return this.toCompletionDetail(interview);
      }
      // QA-BL-050 repair: before the fix the practice-interview save hook could
      // auto-complete a hiring assessment on its last answer, skipping every
      // completion side effect below. The first submit claims completedAt
      // atomically and runs them exactly once.
      const repaired = await Interview.findOneAndUpdate(
        { _id: interview._id, status: { $in: [InterviewStatus.COMPLETED, InterviewStatus.EVALUATED] }, completedAt: { $exists: false } },
        { $set: { completedAt: new Date() } },
        { new: true }
      );
      if (!repaired) {
        return this.toCompletionDetail((await Interview.findById(interview._id)) || interview);
      }
      await this.runCompletionSideEffects(chain.organization._id, invitation, repaired);
      return this.toCompletionDetail(repaired);
    }

    if (interview.status !== InterviewStatus.IN_PROGRESS) {
      // CREATED (no answers yet, so completion is inherently inconsistent) or PAUSED (unsupported here).
      throw new ApiError(409, 'This interview is not ready to be submitted.');
    }

    if (interview.questionMaterializationStatus !== 'completed' || interview.questions.length === 0) {
      throw new ApiError(409, 'Interview questions are not ready yet.');
    }

    const unanswered = interview.questions.filter((q) => !q.answerText || q.answerText.trim().length === 0).length;
    if (unanswered > 0) {
      throw new ApiError(409, `${unanswered} question${unanswered === 1 ? '' : 's'} still need${unanswered === 1 ? 's' : ''} an answer before submitting.`);
    }

    const completed = await Interview.findOneAndUpdate(
      { _id: interview._id, status: InterviewStatus.IN_PROGRESS },
      { $set: { status: InterviewStatus.COMPLETED, completedAt: new Date() } },
      { new: true }
    );

    if (!completed) {
      // Lost the race — someone else already completed it; converge on that state.
      const winner = await Interview.findById(interview._id);
      if (!winner || (winner.status !== InterviewStatus.COMPLETED && winner.status !== InterviewStatus.EVALUATED)) {
        throw new ApiError(409, 'This interview is not ready to be submitted.');
      }
      return this.toCompletionDetail(winner);
    }

    await this.runCompletionSideEffects(chain.organization._id, invitation, completed);
    return this.toCompletionDetail(completed);
  }

  /**
   * The one-time effects of a hiring assessment being submitted. Called only by
   * whichever request won the atomic claim of completion (never twice).
   */
  private async runCompletionSideEffects(
    organizationId: Types.ObjectId,
    invitation: { applicationId: Types.ObjectId; jobId: Types.ObjectId },
    completed: { _id: Types.ObjectId }
  ): Promise<void> {
    // Best-effort application status sync (18D: shortlisted -> interview),
    // via the trusted-internal-caller-only workflow method — this is a
    // system action with no acting organization member, so it must never
    // impersonate a fake RBAC role. Interview completion above is
    // authoritative — no transaction spans both writes, so any failure here
    // (already "interview", archived job/candidate, etc.) is logged and
    // swallowed, never undoing or failing the completion the candidate
    // already accomplished.
    try {
      await employerJobApplicationService.syncApplicationStatusFromHiringWorkflow(
        organizationId.toString(),
        invitation.applicationId.toString(),
        EmployerJobApplicationStatus.INTERVIEW
      );
    } catch (error) {
      console.error('[PublicEmployerInterviewInvitationService] Best-effort application status sync to "interview" failed', error);
    }

    // Best-effort (31D) — emitEvent never throws.
    await employerIntegrationEventService.emitEvent({
      organizationId,
      eventType: 'interview_completed',
      applicationId: invitation.applicationId,
      jobId: invitation.jobId,
      interviewId: completed._id,
      sourceArtifactType: 'Interview',
      sourceArtifactId: `${completed._id.toString()}:completed`,
    });
  }

  /**
   * GET /public/employer-interview-invitations/:token/session/scenarios
   * (28D) — candidate-safe list of READY scenarios for this exact
   * interview only (id/title/category/difficulty). Never exposes context,
   * rubric, or evidence expectations. Returns [] (never throws) when the
   * invitation isn't accepted yet or no session exists — mirrors the
   * existing getSession/getAssessment "not ready" convention.
   */
  async getReadyScenarios(rawToken: string): Promise<Array<Record<string, unknown>>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }
    await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED || !invitation.interviewId) {
      return [];
    }
    const interview = await Interview.findById(invitation.interviewId).select('_id purpose');
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      return [];
    }

    const scenarios = await EmployerInterviewScenario.find({
      organizationId: invitation.organizationId,
      interviewId: interview._id,
      status: 'ready',
    })
      .select('_id title category difficulty')
      .lean();

    return scenarios.map((s) => ({ id: s._id.toString(), title: s.title, category: s.category, difficulty: s.difficulty }));
  }

  /**
   * GET /public/employer-interview-invitations/:token/session/scenarios/:scenarioId
   * (28D) — candidate-safe current scenario STEP. Starts the scenario
   * session idempotently on first access. `scenarioId` is validated
   * against THIS EXACT interview/organization — never resolvable across
   * interviews/applications/orgs, and a non-existent/foreign/not-ready
   * scenario collapses to the SAME generic 404 as any other broken
   * reference (never reveals whether a scenarioId exists elsewhere). Never
   * exposes target-competency rubric details, evidenceExpected,
   * successEvidence, or failureSignals.
   */
  async getCurrentScenarioStep(rawToken: string, scenarioId: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }
    await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED || !invitation.interviewId) {
      throw this.notFoundError();
    }
    const interview = await Interview.findById(invitation.interviewId).select('_id purpose');
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      throw this.notFoundError();
    }

    const { scenario, questionSet } = await this.resolveCandidateScenario(invitation.organizationId.toString(), interview._id.toString(), scenarioId);
    const session = await this.ensureScenarioSession(
      invitation.organizationId,
      invitation.applicationId,
      interview._id,
      scenario._id,
      questionSet._id
    );

    return this.toScenarioStepDetail(scenario, questionSet, session);
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/scenarios/:scenarioId
   * (28D) — submits the candidate's response to the CURRENT step only
   * (server determines current sequence; client never supplies question
   * text/competencies/evidence). No AI runs here — response submission
   * stays fast regardless of 28C evaluation availability.
   */
  async submitScenarioResponse(rawToken: string, scenarioId: string, answerText: string): Promise<Record<string, unknown>> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }
    await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED || !invitation.interviewId) {
      throw this.notFoundError();
    }
    const interview = await Interview.findById(invitation.interviewId).select('_id purpose');
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      throw this.notFoundError();
    }

    const { scenario, questionSet } = await this.resolveCandidateScenario(invitation.organizationId.toString(), interview._id.toString(), scenarioId);
    const session = await this.ensureScenarioSession(
      invitation.organizationId,
      invitation.applicationId,
      interview._id,
      scenario._id,
      questionSet._id
    );

    if (session.status === 'completed') {
      throw new ApiError(409, 'This scenario has already been completed.');
    }

    const trimmedAnswer = typeof answerText === 'string' ? answerText.trim() : '';
    if (!trimmedAnswer) {
      throw new ApiError(400, 'answerText is required');
    }
    if (trimmedAnswer.length > MAX_ANSWER_LENGTH) {
      throw new ApiError(400, `answerText cannot exceed ${MAX_ANSWER_LENGTH} characters`);
    }

    const currentSequence = session.currentSequence;
    const currentQuestion = questionSet.questions!.find((q) => q.sequence === currentSequence);
    if (!currentQuestion) {
      throw new ApiError(409, 'No active scenario step.');
    }
    if (session.responses.some((r) => r.questionSequence === currentSequence)) {
      throw new ApiError(409, 'This step has already been answered.');
    }

    const now = new Date();
    session.responses.push({
      questionSequence: currentSequence,
      questionTextSnapshot: currentQuestion.questionText,
      scenarioUpdateSnapshot: currentQuestion.scenarioUpdate,
      answerText: trimmedAnswer,
      answeredAt: now,
    });

    const totalQuestions = questionSet.questions!.length;
    let justCompleted = false;
    if (currentSequence >= totalQuestions) {
      session.status = 'completed';
      session.completedAt = now;
      justCompleted = true;
    } else {
      session.currentSequence = currentSequence + 1;
    }
    await session.save();

    // Best-effort (31C) — a workflow-automation failure must never affect the primary scenario-response result.
    if (justCompleted) {
      try {
        await employerHiringWorkflowService.evaluateTrigger({
          organizationId: session.organizationId.toString(),
          applicationId: session.applicationId.toString(),
          interviewId: session.interviewId.toString(),
          trigger: 'scenario_completed',
        });
      } catch (workflowError) {
        console.error('[PublicEmployerInterviewInvitationService] Workflow trigger evaluation failed (non-fatal)', workflowError);
      }

      // Best-effort (31D) — emitEvent never throws.
      await employerIntegrationEventService.emitEvent({
        organizationId: session.organizationId,
        eventType: 'scenario_completed',
        applicationId: session.applicationId,
        interviewId: session.interviewId,
        sourceArtifactType: 'EmployerInterviewScenarioSession',
        sourceArtifactId: session._id.toString(),
      });
    }

    return this.toScenarioStepDetail(scenario, questionSet, session);
  }

  /**
   * GET /public/employer-interview-invitations/:token/session/coding
   * (30B) — candidate-safe coding-assessment question list + progress.
   * Initializes (starts) the session idempotently on first access. Never
   * exposes hidden test cases/weights/employer notes/rubric. Returns
   * `{ configured: false }` (never throws) when no coding session has been
   * attached to this interview — mirrors the existing
   * getSession/getAssessment "not ready" convention.
   */
  async getCodingSession(rawToken: string): Promise<Record<string, unknown>> {
    const { interview } = await this.resolveAcceptedHiringInterview(rawToken);

    const session = await EmployerCodingAssessmentSession.findOne({ organizationId: interview.organizationId, interviewId: interview._id });
    if (!session) {
      return { configured: false };
    }

    if (session.status === 'not_started') {
      session.status = 'in_progress';
      session.startedAt = new Date();
      await session.save();
    }

    return this.toCandidateCodingSessionDetail(session);
  }

  /**
   * PUT /public/employer-interview-invitations/:token/session/coding/:codingQuestionId/draft
   * (30B) — saves/upserts the candidate's CURRENT draft attempt. NO
   * execution, NO evaluation, NO AI. `sourceCode` is treated as opaque
   * untrusted text throughout.
   */
  async saveCodingDraft(rawToken: string, codingQuestionId: string, language: string, sourceCode: string): Promise<Record<string, unknown>> {
    const { interview, session, question } = await this.resolveCodingQuestionForSubmission(rawToken, codingQuestionId);
    if (session.status !== 'in_progress') {
      throw new ApiError(409, 'This coding assessment is not currently in progress.');
    }
    const normalized = this.validateLanguageAndSource(question, language, sourceCode);

    await EmployerCodingSubmission.findOneAndUpdate(
      { organizationId: interview.organizationId, codingSessionId: session._id, codingQuestionId: question._id, attemptNumber: 0 },
      {
        $set: {
          applicationId: interview.employerApplicationId,
          interviewId: interview._id,
          language: normalized.language,
          sourceCode: normalized.sourceCode,
          submissionVersion: CODING_SUBMISSION_VERSION,
          status: 'draft',
          savedAt: new Date(),
        },
      },
      { upsert: true, new: true }
    );

    return this.toCandidateCodingSessionDetail(session);
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/coding/:codingQuestionId/submit
   * (30B) — persists an IMMUTABLE submitted attempt and increments
   * `attemptNumber`. NO execution yet (30C). Bounded to
   * `MAX_CODING_ATTEMPTS` attempts per question to prevent spam.
   */
  async submitCodingSubmission(rawToken: string, codingQuestionId: string, language: string, sourceCode: string): Promise<Record<string, unknown>> {
    const { interview, session, question } = await this.resolveCodingQuestionForSubmission(rawToken, codingQuestionId);
    if (session.status !== 'in_progress') {
      throw new ApiError(409, 'This coding assessment is not currently in progress.');
    }
    const normalized = this.validateLanguageAndSource(question, language, sourceCode);

    const submittedCount = await EmployerCodingSubmission.countDocuments({
      organizationId: interview.organizationId,
      codingSessionId: session._id,
      codingQuestionId: question._id,
      status: { $ne: 'draft' },
    });
    if (submittedCount >= MAX_CODING_ATTEMPTS) {
      throw new ApiError(409, `Maximum of ${MAX_CODING_ATTEMPTS} submission attempts reached for this question.`);
    }

    const now = new Date();
    await EmployerCodingSubmission.create({
      organizationId: interview.organizationId,
      applicationId: interview.employerApplicationId,
      interviewId: interview._id,
      codingSessionId: session._id,
      codingQuestionId: question._id,
      language: normalized.language,
      sourceCode: normalized.sourceCode,
      submissionVersion: CODING_SUBMISSION_VERSION,
      status: 'submitted',
      attemptNumber: submittedCount + 1,
      submittedAt: now,
    });

    // Advance to the next unsubmitted question, if any, for a smoother candidate flow — never trusted for authorization.
    const currentIndex = session.questionIds.findIndex((id) => id.toString() === question._id.toString());
    if (currentIndex >= 0 && currentIndex < session.questionIds.length - 1) {
      session.currentQuestionIndex = currentIndex + 1;
    }

    const submittedQuestionIds = new Set(
      (
        await EmployerCodingSubmission.find({
          organizationId: interview.organizationId,
          codingSessionId: session._id,
          status: { $ne: 'draft' },
        }).select('codingQuestionId')
      ).map((s) => s.codingQuestionId.toString())
    );
    const allSubmitted = session.questionIds.every((id) => submittedQuestionIds.has(id.toString()));
    if (allSubmitted) {
      session.status = 'submitted';
      session.submittedAt = now;
    }
    await session.save();

    // Best-effort (31C) — a workflow-automation failure must never affect the primary submission result.
    if (allSubmitted) {
      try {
        await employerHiringWorkflowService.evaluateTrigger({
          organizationId: session.organizationId.toString(),
          applicationId: session.applicationId.toString(),
          interviewId: session.interviewId.toString(),
          trigger: 'coding_completed',
        });
      } catch (workflowError) {
        console.error('[PublicEmployerInterviewInvitationService] Workflow trigger evaluation failed (non-fatal)', workflowError);
      }

      // Best-effort (31D) — emitEvent never throws.
      await employerIntegrationEventService.emitEvent({
        organizationId: session.organizationId,
        eventType: 'coding_completed',
        applicationId: session.applicationId,
        interviewId: session.interviewId,
        sourceArtifactType: 'EmployerCodingAssessmentSession',
        sourceArtifactId: session._id.toString(),
      });
    }

    return this.toCandidateCodingSessionDetail(session);
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/coding/:codingQuestionId/submissions/:submissionId/run
   * (30C) — the candidate may only run THEIR OWN already-submitted attempt;
   * `submissionId` is re-validated against the exact org/interview/session/
   * question chain derived from the token, never trusted alone. NO AI. The
   * candidate-safe projection here NEVER exposes hidden test input/expected/
   * actual output — only a bare `passed/failed/runtime_error/timeout`
   * status per hidden test.
   */
  async runCodingSubmission(rawToken: string, codingQuestionId: string, submissionId: string): Promise<Record<string, unknown>> {
    const { interview, session, question } = await this.resolveCodingQuestionForSubmission(rawToken, codingQuestionId);

    const submission = await EmployerCodingSubmission.findOne({
      _id: submissionId,
      organizationId: interview.organizationId,
      codingSessionId: session._id,
      codingQuestionId: question._id,
    });
    if (!submission || submission.status === 'draft') {
      throw this.notFoundError();
    }

    const execution = await employerCodingExecutionService.runExecutionForSubmission(
      interview.organizationId!,
      interview._id,
      session._id,
      question._id,
      submission._id.toString()
    );

    const sampleTestCases = await EmployerCodingTestCase.find({
      organizationId: interview.organizationId,
      codingQuestionId: question._id,
      type: 'sample',
      status: 'active',
    });
    const testCasesById = new Map(sampleTestCases.map((t) => [t._id.toString(), t]));

    return employerCodingExecutionService.toCandidateDetail(execution, testCasesById);
  }

  /**
   * GET-equivalent used by the candidate UI to decide whether to show the
   * proctoring disclosure banner (31A) — never reveals which specific
   * event types are captured beyond the fixed public disclosure sentence,
   * and never reveals enforcement mode.
   */
  async getProctoringDisclosure(rawToken: string): Promise<Record<string, unknown>> {
    const { interview } = await this.resolveAcceptedHiringInterview(rawToken);
    const config = await employerAssessmentProctoringConfigService.getConfigForInterview(interview.organizationId!.toString(), interview._id.toString());
    if (!config || !config.enabled) {
      return { enabled: false };
    }
    return {
      enabled: true,
      disclosure:
        'This assessment may record browser events such as tab changes, focus changes, fullscreen exits, and copy/paste actions. It does not record your camera, microphone, clipboard content, or screen.',
    };
  }

  /**
   * POST /public/employer-interview-invitations/:token/session/proctoring-events
   * (31A) — records ONE observable browser/session event. Organization/
   * application/interview are always derived from the token, never
   * trusted from the body. A disabled config or capture toggle is a
   * controlled no-op, never an error.
   */
  async recordProctoringEvent(rawToken: string, input: RecordProctoringEventInput): Promise<Record<string, unknown>> {
    const { interview } = await this.resolveAcceptedHiringInterview(rawToken);
    return employerAssessmentProctoringEventService.recordEvent(interview.organizationId!, interview, input);
  }

  /** Shared token -> ACCEPTED-invitation -> hiring-assessment-interview resolution for the 30B coding endpoints. Collapses every invalid/foreign/broken reference to the same generic 404. */
  private async resolveAcceptedHiringInterview(rawToken: string): Promise<{ invitation: InstanceType<typeof EmployerInterviewInvitation>; interview: IInterview }> {
    this.assertTokenFormat(rawToken);
    const tokenHash = this.hashToken(rawToken);

    const invitation = await EmployerInterviewInvitation.findOne({ tokenHash });
    if (!invitation) {
      throw this.notFoundError();
    }
    await this.resolveChain(invitation);

    if (invitation.status !== EmployerInterviewInvitationStatus.ACCEPTED || !invitation.interviewId) {
      throw this.notFoundError();
    }
    const interview = await Interview.findById(invitation.interviewId);
    if (!interview || interview.purpose !== InterviewPurpose.HIRING_ASSESSMENT) {
      throw this.notFoundError();
    }
    return { invitation, interview };
  }

  /** Re-derives + validates the exact tenant/interview-scoped coding session + question — never trusts any id beyond `codingQuestionId` itself. */
  private async resolveCodingQuestionForSubmission(
    rawToken: string,
    codingQuestionId: string
  ): Promise<{ interview: IInterview; session: IEmployerCodingAssessmentSession; question: IEmployerCodingQuestion }> {
    const { interview } = await this.resolveAcceptedHiringInterview(rawToken);

    const session = await EmployerCodingAssessmentSession.findOne({ organizationId: interview.organizationId, interviewId: interview._id });
    if (!session) {
      throw this.notFoundError();
    }
    const belongs = session.questionIds.some((id) => id.toString() === codingQuestionId);
    if (!belongs) {
      throw this.notFoundError();
    }
    const question = await EmployerCodingQuestion.findOne({ _id: codingQuestionId, organizationId: interview.organizationId, status: 'ready' });
    if (!question) {
      throw this.notFoundError();
    }
    return { interview, session, question };
  }

  private validateLanguageAndSource(question: IEmployerCodingQuestion, language: string, sourceCode: string): { language: string; sourceCode: string } {
    if (typeof language !== 'string' || !question.supportedLanguages.includes(language)) {
      throw new ApiError(400, 'This language is not supported for this question.');
    }
    if (typeof sourceCode !== 'string' || sourceCode.trim().length === 0) {
      throw new ApiError(400, 'sourceCode is required');
    }
    if (sourceCode.length > MAX_SOURCE_CODE_LENGTH) {
      throw new ApiError(400, `sourceCode cannot exceed ${MAX_SOURCE_CODE_LENGTH} characters`);
    }
    return { language, sourceCode };
  }

  /**
   * Candidate-safe coding session detail — question content + candidate's
   * own draft/submission history ONLY. NEVER hidden test cases, expected
   * outputs, weights, rubric, or employer notes.
   */
  private async toCandidateCodingSessionDetail(session: IEmployerCodingAssessmentSession): Promise<Record<string, unknown>> {
    const questions = await EmployerCodingQuestion.find({ _id: { $in: session.questionIds } });
    const questionById = new Map(questions.map((q) => [q._id.toString(), q]));

    const sampleTestCases = await EmployerCodingTestCase.find({
      organizationId: session.organizationId,
      codingQuestionId: { $in: session.questionIds },
      type: 'sample',
      status: 'active',
    }).sort({ order: 1 });
    const sampleByQuestion = new Map<string, typeof sampleTestCases>();
    for (const tc of sampleTestCases) {
      const key = tc.codingQuestionId.toString();
      const list = sampleByQuestion.get(key) ?? [];
      list.push(tc);
      sampleByQuestion.set(key, list);
    }

    const submissions = await EmployerCodingSubmission.find({ organizationId: session.organizationId, codingSessionId: session._id }).sort({
      attemptNumber: 1,
    });
    const submissionsByQuestion = new Map<string, typeof submissions>();
    for (const s of submissions) {
      const key = s.codingQuestionId.toString();
      const list = submissionsByQuestion.get(key) ?? [];
      list.push(s);
      submissionsByQuestion.set(key, list);
    }

    const questions_ = session.questionIds.map((id, index) => {
      const key = id.toString();
      const question = questionById.get(key);
      const questionSubmissions = submissionsByQuestion.get(key) ?? [];
      const draft = questionSubmissions.find((s) => s.status === 'draft');
      const submittedAttempts = questionSubmissions.filter((s) => s.status !== 'draft');

      return {
        id: key,
        title: question?.title ?? 'Unknown question',
        description: question?.description ?? '',
        difficulty: question?.difficulty,
        supportedLanguages: question?.supportedLanguages ?? [],
        constraints: question?.constraints ?? [],
        examples: (sampleByQuestion.get(key) ?? []).map((tc) => ({ input: tc.input, output: tc.expectedOutput, explanation: tc.explanation })),
        starterCode: question?.starterCode,
        functionSignature: question?.functionSignature,
        timeLimitMs: question?.timeLimitMs,
        progress: {
          index,
          submittedAttemptCount: submittedAttempts.length,
          maxAttempts: MAX_CODING_ATTEMPTS,
        },
        draft: draft ? { language: draft.language, sourceCode: draft.sourceCode, savedAt: draft.savedAt } : null,
        submissions: submittedAttempts.map((s) => ({
          id: s._id.toString(),
          attemptNumber: s.attemptNumber,
          language: s.language,
          submittedAt: s.submittedAt,
        })),
      };
    });

    return {
      status: session.status,
      totalQuestions: session.questionIds.length,
      currentQuestionIndex: session.currentQuestionIndex,
      startedAt: session.startedAt,
      submittedAt: session.submittedAt,
      completedAt: session.completedAt,
      questions: questions_,
    };
  }

  /** Re-derives + validates the exact tenant/interview-scoped READY scenario + its completed 28B question set — never trusts any id beyond `scenarioId` itself, and a foreign/missing/not-ready scenario is indistinguishable from "does not exist". */
  private async resolveCandidateScenario(
    organizationId: string,
    interviewId: string,
    scenarioId: string
  ): Promise<{ scenario: IEmployerInterviewScenario; questionSet: IEmployerInterviewScenarioQuestionSet }> {
    const scenario = await EmployerInterviewScenario.findOne({
      _id: scenarioId,
      organizationId,
      interviewId,
      status: 'ready',
    });
    if (!scenario) {
      throw this.notFoundError();
    }
    const questionSet = await EmployerInterviewScenarioQuestionSet.findOne({
      organizationId,
      scenarioId: scenario._id,
      status: 'completed',
    });
    if (!questionSet || !questionSet.questions || questionSet.questions.length === 0) {
      throw new ApiError(409, 'Scenario questions are not ready yet.');
    }
    return { scenario, questionSet };
  }

  /** Idempotent session start — never restarts a completed session, never inserted into `Interview.questions`. */
  private async ensureScenarioSession(
    organizationId: Types.ObjectId,
    applicationId: Types.ObjectId,
    interviewId: Types.ObjectId,
    scenarioId: Types.ObjectId,
    questionSetId: Types.ObjectId
  ): Promise<IEmployerInterviewScenarioSession> {
    const existing = await EmployerInterviewScenarioSession.findOne({ organizationId, interviewId, scenarioId });
    if (existing) {
      return existing;
    }
    try {
      return await EmployerInterviewScenarioSession.create({
        organizationId,
        applicationId,
        interviewId,
        scenarioId,
        questionSetId,
        sessionVersion: SCENARIO_SESSION_VERSION,
        status: 'in_progress',
        currentSequence: 1,
        startedAt: new Date(),
      });
    } catch (error: any) {
      if (error?.code !== 11000) {
        throw error;
      }
      const winner = await EmployerInterviewScenarioSession.findOne({ organizationId, interviewId, scenarioId });
      if (!winner) {
        throw new ApiError(409, 'Scenario session is already being prepared — please try again shortly');
      }
      return winner;
    }
  }

  /**
   * Candidate-safe scenario step response (28D). NEVER includes target-
   * competency rubric details, evidenceExpected, successEvidence, or
   * failureSignals.
   */
  private toScenarioStepDetail(
    scenario: IEmployerInterviewScenario,
    questionSet: IEmployerInterviewScenarioQuestionSet,
    session: IEmployerInterviewScenarioSession
  ): Record<string, unknown> {
    const totalQuestions = questionSet.questions!.length;
    const scenarioDetail = {
      title: scenario.title,
      description: scenario.description,
      situation: scenario.context.situation,
      candidateRole: scenario.context.candidateRole,
      constraints: scenario.context.constraints,
      availableInformation: scenario.context.availableInformation,
    };

    if (session.status === 'completed') {
      return { scenario: scenarioDetail, progress: { current: totalQuestions, total: totalQuestions }, completed: true };
    }

    const currentQuestion = questionSet.questions!.find((q) => q.sequence === session.currentSequence);
    if (!currentQuestion) {
      return { scenario: scenarioDetail, progress: { current: totalQuestions, total: totalQuestions }, completed: true };
    }

    return {
      scenario: scenarioDetail,
      progress: { current: session.currentSequence, total: totalQuestions },
      completed: false,
      step: {
        sequence: currentQuestion.sequence,
        type: currentQuestion.type,
        questionText: currentQuestion.questionText,
        difficulty: currentQuestion.difficulty,
        scenarioUpdate: currentQuestion.scenarioUpdate,
      },
    };
  }

  /**
   * Validates the invitation's full reference chain and lazily expires it
   * first (never trusts the caller's clock). Throws a generic 404 for any
   * broken/archived reference, and a 410 specifically for an expired
   * invitation (the one case where the spec calls for a distinguishable
   * response). Lets ACTIVE and ACCEPTED through unchanged.
   */
  private async resolveChain(invitation: InstanceType<typeof EmployerInterviewInvitation>): Promise<ResolvedChain> {
    if (invitation.status === EmployerInterviewInvitationStatus.ACTIVE && invitation.expiresAt < new Date()) {
      invitation.status = EmployerInterviewInvitationStatus.EXPIRED;
      await invitation.save();
    }

    if (invitation.status === EmployerInterviewInvitationStatus.EXPIRED) {
      throw new ApiError(410, 'This invitation has expired.');
    }
    if (
      invitation.status === EmployerInterviewInvitationStatus.REVOKED ||
      invitation.status === EmployerInterviewInvitationStatus.DRAFT
    ) {
      // Indistinguishable from "token never existed" — never reveal that a revoked token was once valid.
      throw this.notFoundError();
    }

    const organization = await Organization.findById(invitation.organizationId);
    if (!organization || organization.status === OrganizationStatus.ARCHIVED) {
      throw this.notFoundError();
    }

    const application = await EmployerJobApplication.findOne({
      _id: invitation.applicationId,
      organizationId: invitation.organizationId,
    }).select('_id');
    if (!application) {
      throw this.notFoundError();
    }

    const job = await EmployerJob.findOne({ _id: invitation.jobId, organizationId: invitation.organizationId });
    if (!job || job.status === EmployerJobStatus.ARCHIVED) {
      throw this.notFoundError();
    }

    const candidate = await EmployerCandidate.findOne({ _id: invitation.candidateId, organizationId: invitation.organizationId }).select(
      'status'
    );
    if (!candidate || candidate.status === EmployerCandidateStatus.ARCHIVED) {
      throw this.notFoundError();
    }

    const blueprint = await EmployerInterviewBlueprint.findOne({
      _id: invitation.blueprintId,
      organizationId: invitation.organizationId,
    });
    if (!blueprint || blueprint.status !== EmployerInterviewBlueprintStatus.COMPLETED || !blueprint.blueprint) {
      throw this.notFoundError();
    }

    const rubric = await EmployerInterviewCompetencyRubric.findOne({
      _id: invitation.rubricId,
      organizationId: invitation.organizationId,
    }).select('_id');
    if (!rubric) {
      throw this.notFoundError();
    }

    return { organization, job, blueprint };
  }

  /**
   * QA-BL-016 (Phase 2D policy: "Suspended organizations cannot initiate new assessments"). Only the two steps that
   * START a new assessment call this — accepting an ACTIVE invitation and creating the session. Every step of an
   * assessment that has already started (answers, scenarios, coding, proctoring, completion) is unchanged pending a
   * product decision. Candidate-safe: the response never reveals that, or why, the organization is suspended, and an
   * ARCHIVED organization stays the generic 404 from resolveChain.
   */
  private assertOrganizationAcceptsNewAssessments(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.SUSPENDED) {
      throw new ApiError(409, ASSESSMENT_UNAVAILABLE_MESSAGE, undefined, ASSESSMENT_UNAVAILABLE_CODE);
    }
  }

  private assertTokenFormat(rawToken: string): void {
    // base64url alphabet only — never logged, and a format failure returns
    // the exact same generic response as a well-formed-but-unknown token.
    if (typeof rawToken !== 'string' || rawToken.length < 32 || rawToken.length > 128 || !/^[A-Za-z0-9_-]+$/.test(rawToken)) {
      throw this.notFoundError();
    }
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private notFoundError(): ApiError {
    return new ApiError(404, 'Invitation not found');
  }

  /**
   * Safe, minimal public shape — NEVER candidateId/organizationId/
   * applicationId/blueprintId/rubricId/screening ids/tokenHash/recruiter
   * membership ids/JD/resume/screening/score/gap content, and never the
   * candidate's email.
   */
  private toPublicDetail(invitation: InstanceType<typeof EmployerInterviewInvitation>, chain: ResolvedChain): Record<string, unknown> {
    const blueprintContent = chain.blueprint.blueprint!;
    return {
      status: invitation.status,
      invitedName: invitation.invitedName,
      organization: { name: chain.organization.name },
      job: { title: chain.job.title, jobCode: chain.job.jobCode },
      interview: {
        blueprintTitle: blueprintContent.title,
        estimatedDurationMinutes: blueprintContent.estimatedDurationMinutes,
        totalSections: blueprintContent.metadata.totalSections,
        totalPlannedQuestions: blueprintContent.metadata.totalPlannedQuestions,
      },
      expiresAt: invitation.expiresAt,
      message: invitation.message,
      acceptedAt: invitation.acceptedAt,
    };
  }

  /**
   * Safe, minimal public session shape — NEVER internal candidate/user
   * ids, organizationId, applicationId, invitationId, blueprint/rubric
   * ids, tokenHash, screening/score/gap details, or recruiter ids.
   * `sessionId` is the Interview's own id — the one internal id this
   * response is explicitly required to expose.
   */
  private toSessionDetail(interview: IInterview, chain: ResolvedChain): Record<string, unknown> {
    const blueprintContent = chain.blueprint.blueprint!;
    return {
      sessionId: interview._id.toString(),
      status: interview.status,
      interviewPurpose: interview.purpose,
      organizationName: chain.organization.name,
      jobTitle: chain.job.title,
      blueprintTitle: blueprintContent.title,
      estimatedDurationMinutes: blueprintContent.estimatedDurationMinutes,
      createdAt: interview.createdAt,
    };
  }

  /**
   * Candidate-safe question list (21A) — NEVER competencies, skills,
   * rubric content, evaluationIntent, evidenceExpected, followUpFocus,
   * model answers, or any screening/ranking data. Only what a candidate
   * needs to see the question itself.
   */
  private toQuestionsDetail(interview: IInterview): Record<string, unknown> {
    return {
      sessionId: interview._id.toString(),
      status: interview.status,
      totalQuestions: interview.questions.length,
      questions: interview.questions.map((q, index) => ({
        id: String(index),
        question: q.questionText,
        category: q.questionType,
        difficulty: q.difficulty,
      })),
    };
  }

  /**
   * Candidate-safe progress + assessment detail (21B) — same exclusions as
   * `toQuestionsDetail`, plus: `answerText` is included per-question ONLY
   * when that question already has a saved answer (so a reloading
   * candidate sees their own prior answers, never anyone else's, and
   * never any evaluation/score).
   */
  private toAssessmentDetail(interview: IInterview): Record<string, unknown> {
    const totalQuestions = interview.questions.length;
    const answeredQuestions = interview.questions.filter((q) => q.answerText && q.answerText.trim().length > 0).length;
    const firstUnansweredIndex = interview.questions.findIndex((q) => !q.answerText || q.answerText.trim().length === 0);
    const currentIndex = firstUnansweredIndex === -1 ? Math.max(0, totalQuestions - 1) : firstUnansweredIndex;
    const currentQ = interview.questions[currentIndex];

    return {
      sessionId: interview._id.toString(),
      status: interview.status,
      currentQuestion: currentIndex,
      totalQuestions,
      answeredQuestions,
      completed: answeredQuestions === totalQuestions && totalQuestions > 0,
      question: currentQ
        ? {
            index: currentIndex,
            id: String(currentIndex),
            question: currentQ.questionText,
            category: currentQ.questionType,
            difficulty: currentQ.difficulty,
            answerText: currentQ.answerText || undefined,
          }
        : undefined,
      questions: interview.questions.map((q, index) => ({
        index,
        id: String(index),
        question: q.questionText,
        category: q.questionType,
        difficulty: q.difficulty,
        answerText: q.answerText && q.answerText.trim().length > 0 ? q.answerText : undefined,
      })),
    };
  }

  /** Candidate-safe completion result (21C) — no question text/metadata. */
  private toCompletionDetail(interview: IInterview): Record<string, unknown> {
    const totalQuestions = interview.questions.length;
    const answeredQuestions = interview.questions.filter((q) => q.answerText && q.answerText.trim().length > 0).length;
    return {
      sessionId: interview._id.toString(),
      status: interview.status,
      totalQuestions,
      answeredQuestions,
      completedAt: interview.completedAt,
    };
  }
}

export const publicEmployerInterviewInvitationService = new PublicEmployerInterviewInvitationService();
