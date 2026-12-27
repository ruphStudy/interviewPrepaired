import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { IInterviewMemory, interviewMemorySchema, createEmptyMemory } from './InterviewMemory.model';
import { ICompetencyCoverage, competencyCoverageSchema } from './CompetencyCoverage.model';
import { IDifficultyTracking, difficultyTrackingSchema } from './DifficultyTracking.model';
import { IClaimVerificationTracking, claimVerificationTrackingSchema, initializeClaimTracking } from './ClaimVerification.model';
import { IContradictionTracking, contradictionTrackingSchema, initializeContradictionTracking } from './ContradictionTracking.model';
import { ISTARAnalysis } from './STARAnalysis.model';
import { SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE_CODE, SupportedLanguageCode } from '../config/languages';
import { InterviewStatus, InterviewPurpose, QuestionSource, QUESTION_SOURCE_VALUES, InterviewPhase } from '../constants/interview';
import {
  IAnswerSignal,
  ANSWER_QUALITY_VALUES,
  ANSWER_DEPTH_VALUES,
  CONVERSATION_SIGNAL_VALUES,
  FOLLOW_UP_OPPORTUNITY_TYPE_VALUES,
  PROBE_WORTHINESS_VALUES,
} from '../constants/answerSignal';
import {
  NextInterviewMoveType,
  DecisionReasonCode,
  DifficultyIntent,
  ClaimProbeType,
  NEXT_INTERVIEW_MOVE_TYPE_VALUES,
  DECISION_REASON_CODE_VALUES,
  DIFFICULTY_INTENT_VALUES,
  CLAIM_PROBE_TYPE_VALUES,
} from '../constants/nextQuestionDecision';
import { ConversationPresentationPlan, PRESENTATION_TYPE_VALUES } from '../constants/conversationHumanizer';
import { INTERVIEW_PERSONALITY_VALUES, InterviewPersonality } from '../constants/interviewModePolicy';

// ============================================================================
// TypeScript Interfaces
// ============================================================================

export interface IEvaluationDimension {
  name: string;
  label: string;
  score: number;
  description: string;
  evidence?: string[]; // NEW: Specific evidence supporting this score
  missingEvidence?: string[]; // NEW: What evidence is missing for a higher score
}

export interface IPointComparison {
  expectedPoint: string;
  status: 'covered' | 'partial' | 'missing' | 'incorrect';
  candidateEvidence: string;
  evaluatorReason: string;
  improvementPoint: string;
}

/** Employer hiring-assessment competency score (21D) — 1-5 rubric scale, never conflated with the 0-10 practice `dimensions` scale above. */
export interface IHiringCompetencyScore {
  competencyName: string;
  score: number; // 1-5
  evidence: string[];
  missingEvidence: string[];
}

export interface IEvaluation {
  // New dynamic format
  dimensions?: IEvaluationDimension[];

  // Old fixed format (for backward compatibility)
  technicalScore?: number;
  communicationScore?: number;
  leadershipScore?: number;
  problemSolvingScore?: number;
  confidenceScore?: number;

  overallScore: number;
  strengths: string[];
  weaknesses: string[];
  suggestions: string[];
  missingPoints?: string[];
  pointComparison?: IPointComparison[];

  // STAR Framework Analysis (for behavioral interviews)
  starAnalysis?: ISTARAnalysis;

  // Employer hiring-assessment evaluation (21D) — absent on every practice
  // evaluation. `hiringRubricScore` duplicates the same value into
  // `overallScore` above (compatible range, no info loss) so nothing that
  // reads `overallScore` breaks, but this field is the unambiguous,
  // explicitly-labeled 1-5 rubric score. `strengths`/`weaknesses` above are
  // reused directly for hiring strengths/concerns — never duplicated.
  hiringRubricScore?: number; // 1-5
  hiringCompetencyScores?: IHiringCompetencyScore[];
  hiringEvidenceSummary?: string;
}

export interface IQuestion {
  _id?: any;
  questionText: string;
  questionType?: string; // Type of question: fundamentals, coding, system-design, etc. Also reused as the "category" for hiring-assessment questions (21A) — never a separate/duplicate field.
  expectedPoints?: string[]; // Key points that should be covered in the answer
  modelAnswer?: string; // Complete ideal answer for reference (generated after evaluation)
  questionSource?: QuestionSource; // Where the question came from — see QUESTION_SOURCE_VALUES for the full taxonomy
  // Phase 1 (answer-aware-interviewer effort) question-path metadata —
  // additive, all optional, absent on every question generated before this
  // field existed and on every uploaded-mode question (uploaded questions
  // don't target a blueprint competency). Set by
  // InterviewService.buildQuestionTagging, the single place that decides
  // this tagging for the first question (startInterview), the next
  // question (submitAnswer) and the retry-recovery question
  // (InterviewAnswerOrchestratorService.generateRecoveryQuestion).
  competencyName?: string; // Which blueprint competency (ICompetency.name / ICompetencyCoverageItem.competencyName) this question was generated to target
  sourceReasonCode?: string; // Short machine-readable reason, e.g. 'least_covered_competency' | 'sequential_blueprint_coverage'
  difficultyAtGeneration?: string; // Difficulty level ('beginner'|'intermediate'|'advanced'|'expert') snapshotted at the moment this question was generated
  referenceAnswer?: string; // Reference answer supplied in an uploaded question set
  answerSource?: 'uploaded' | 'ai-generated'; // Where the expected answer came from
  answerText?: string;
  answeredAt?: Date;
  duration?: number;
  evaluation?: IEvaluation;
  // Employer hiring-assessment question metadata (21A) — absent on every
  // non-hiring question. `blueprintSectionId` is assigned deterministically
  // by the server (never trusted from AI output); the rest are validated/
  // capped AI output, never exposed to the candidate-facing public API.
  difficulty?: 'easy' | 'medium' | 'hard';
  blueprintSectionId?: string;
  competencyNames?: string[];
  skillNames?: string[];
  evaluationIntent?: string;
  evidenceExpected?: string[];
  followUpFocus?: string[];
  // Employer hiring-assessment dynamic follow-up routing (27B) — absent on
  // every non-follow-up question (no schema default). Set ONLY by
  // `EmployerInterviewFollowUpRouteService` when it appends a validated
  // generated question; never set by question materialization (21A).
  // `followUpSourceQuestionIndex` is the SAME question-index identifier
  // `Interview.evaluateQuestion` already uses — never a separate id.
  dynamicFollowUp?: boolean;
  followUpSourceQuestionIndex?: number;
  // Phase 2 (fast answer signal) — additive, optional, no default, absent
  // on every question that predates this feature (no migration needed).
  // Set by AnswerSignalService.buildFastSignal, called from
  // InterviewService.submitAnswer and
  // InterviewAnswerOrchestratorService.evaluatePersistedAnswer's recovery
  // path — computed deterministically from data already produced earlier
  // in the same flow (the OpenAI evaluation, this turn's claims/
  // contradictions), never a new AI call. Never surfaced to a
  // candidate-facing (hiring-assessment) API response — only the user's
  // own practice-mode report DTO may include it.
  answerSignal?: IAnswerSignal;
  // Phase 3 (next-question decision engine) — additive, optional, no
  // default, absent on every question that predates this feature and on
  // every uploaded-mode question (uploaded mode never computes a real
  // decision). Compact audit/debug/recovery metadata riding along on the
  // question that RESULTED from the decision — `targetCompetency` is
  // deliberately NOT duplicated here since it's already `competencyName`
  // above (Phase 1). Set by NextQuestionDecisionEngine.decideNextMove via
  // buildQuestionTaggingFromMove, called from InterviewService.submitAnswer
  // and InterviewAnswerOrchestratorService.generateRecoveryQuestion — never
  // surfaced to a candidate-facing (hiring-assessment) API response.
  decision?: {
    moveType: NextInterviewMoveType;
    reasonCode: DecisionReasonCode;
    priority: number;
    difficultyIntent: DifficultyIntent;
    targetConcept?: string;
    sourceQuestionIndex?: number;
    // Phase 5 (5B) — additive, set only for CLAIM_PROBE moves.
    claimProbeType?: ClaimProbeType;
  };
  // Phase 8 (Conversation Humanizer) — additive, optional, no default,
  // absent on every question that predates this feature and on any turn
  // where the humanizer didn't run (uploaded-mode text-only rewrite, or a
  // best-effort failure — see ConversationHumanizerService). Runs for
  // en-IN/hi-IN/mr-IN alike (multilingual hardening — phraseLibrary.ts
  // carries Hindi/Marathi translations with a safe English-text fallback).
  // Set by
  // conversationHumanizerService.buildPresentationPlan, called from
  // InterviewService.submitAnswer and
  // InterviewAnswerOrchestratorService.generateRecoveryQuestion right after
  // the decision engine picks `move` and the question is generated. Riding
  // along on the question it describes (like `decision` above) also makes
  // it available as REPETITION-AVOIDANCE HISTORY for future turns via
  // ConversationHumanizerService.deriveRecentPhraseHistory — never a new
  // parallel field on Interview. Never surfaced to a candidate-facing
  // (hiring-assessment) API response, same discipline as `decision`/
  // `answerSignal` above (in practice the employer flow never reaches this
  // code path at all — see HiringQuestionMaterializationService).
  presentation?: ConversationPresentationPlan;
}

export interface IAIUsageCall {
  operation: string;
  model: string;
  questionIndex?: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  cachedInputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  pricingStatus: 'calculated' | 'unknown';
  timestamp: Date;
}

export interface IAIUsageTotals {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCostUsd: number;
  cachedInputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  callCount: number;
  // Not user-facing — lets buildAICostReport() derive pricingComplete without rescanning calls[].
  pricingCompleteCallCount: number;
}

export interface IAIUsage {
  calls: IAIUsageCall[];
  totals: IAIUsageTotals;
}

// Lightweight RAG retrieval provenance (29D) — IDs only, NEVER raw chunk
// text/similarity scores/embeddings. `enabled: false` means RAG was not
// configured/opted-in for this operation (no retrieval attempted).
export interface IKnowledgeContextSource {
  knowledgeBaseId: Types.ObjectId;
  documentId: Types.ObjectId;
  chunkId: Types.ObjectId;
}

export interface IKnowledgeContextProvenance {
  enabled: boolean;
  sources: IKnowledgeContextSource[];
}

export interface IFinalReport {
  overallScore: number;
  averageTechnicalScore: number;
  averageCommunicationScore: number;
  averageLeadershipScore: number;
  averageProblemSolvingScore: number;
  averageConfidenceScore: number;
  averageOverallScore: number;
  summary: string;
  recommendations: string[];
  strengthsOverview: string[];
  weaknessesOverview: string[];
  nextSteps: string[];
  generatedAt: Date;
}

/**
 * QA-BL-074 follow-up (Phase 2D) — persisted failure marker and generation
 * claim for the lazily generated final report (see
 * constants/interviewReportGeneration.ts). `claimToken`/`claimedUntil` are the
 * atomic, cross-process guard against parallel provider calls.
 */
export interface IReportGenerationState {
  failedAttempts: number;
  lastFailedAt?: Date;
  nextRetryAt?: Date;
  lastErrorCode?: string;
  claimToken?: string;
  claimedUntil?: Date;
}

/**
 * QA-BL-130 (QA-6B, approved policy) — AI evaluation and report work of an organization-owned interview held while
 * its organization is SUSPENDED (or ARCHIVED). Answers are still saved; nothing is sent to AI and no report is
 * generated while held. `held` -> `releasing` (one worker's time-limited claim) -> `released` after the organization
 * is reactivated (InterviewService.releaseHeldEvaluation, OperationalJob INTERVIEW_HELD_EVALUATION_RELEASE keyed on
 * `holdId`). An ARCHIVED organization is never reactivated, so its held work stays held.
 */
export type InterviewEvaluationHoldStatus = 'held' | 'releasing' | 'released';
export type InterviewEvaluationHoldReason = 'organization_suspended' | 'organization_archived';
export interface IInterviewEvaluationHold {
  status: InterviewEvaluationHoldStatus;
  reason: InterviewEvaluationHoldReason;
  /** Rotated on every new hold so each release is its own idempotent job. */
  holdId: string;
  heldAt: Date;
  releaseClaimedUntil?: Date;
  releasedAt?: Date;
}

export interface IInterview extends Document {
  // Required for every existing (personal/B2C, institute-assigned) interview.
  // Absent ONLY for `purpose: 'hiring_assessment'` sessions (20E) — an
  // employer candidate has no User account, so there is nothing to attach.
  userId?: Types.ObjectId;
  // Absent = personal/B2C interview. Present = organization-scoped. No
  // default, never set from an HTTP payload yet — trusted org context only
  // arrives once Sprint 8 membership/RBAC exists.
  organizationId?: Types.ObjectId;
  // Absent = personal/B2C practice (existing behavior, unchanged). Present
  // only for the employer hiring-assessment flow (20E) — reuses this one
  // field rather than adding a parallel "is this a hiring interview" flag.
  purpose?: InterviewPurpose;
  // Employer hiring-assessment linkage (20E) — all absent for every
  // non-hiring interview. `employerInvitationId` is the sole concurrency
  // guard (unique partial index below): exactly one session per accepted
  // invitation, ever.
  employerApplicationId?: Types.ObjectId;
  employerInvitationId?: Types.ObjectId;
  employerBlueprintId?: Types.ObjectId;
  employerRubricId?: Types.ObjectId;
  employerCandidateId?: Types.ObjectId;
  employerJobId?: Types.ObjectId;
  // Materialization claim state for the hiring-assessment question
  // generation flow (21A) — absent for every non-hiring interview (no
  // schema default; only ever set by `createEmployerHiringInterview`/
  // `HiringQuestionMaterializationService`). This is the authoritative CAS
  // guard against concurrent materialization, independent of `status`
  // above (which stays CREATED throughout — a hiring session is never
  // marked "started" by materializing its questions).
  questionMaterializationStatus?: 'pending' | 'processing' | 'completed' | 'failed';
  // Employer hiring-assessment answer-evaluation claim state (21D) — same
  // pattern/purpose as `questionMaterializationStatus` above, independent
  // of it. No schema default; absent for every non-hiring interview.
  hiringEvaluationStatus?: 'pending' | 'processing' | 'completed' | 'failed';
  // Lightweight RAG provenance (29D) for the hiring question materialization
  // AI call ONLY — IDs only, never duplicates retrieved chunk text. Absent
  // when RAG was disabled/not configured for this interview.
  knowledgeContext?: IKnowledgeContextProvenance;
  topic: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced' | 'expert';
  experienceYears: number;
  experienceLevel?: 'student' | 'entry' | 'professional' | 'senior' | 'expert';
  interviewStyle?: 'technical' | 'behavioral' | 'hr' | 'leadership' | 'situational' | 'general';
  
  // Blueprint Integration
  blueprintId?: Types.ObjectId; // Reference to InterviewBlueprint
  blueprintVersion?: string; // Blueprint version used for this interview
  roleName?: string; // Specific role title (e.g., "Senior Developer")
  industry?: string; // Industry context (e.g., "Healthcare", "Finance")
  
  totalQuestions: number;
  currentQuestion: number;
  status: InterviewStatus;
  // Phase 11 — additive, optional (absent on every interview created before
  // this feature). Server-authoritative, derived label — see InterviewPhase's
  // own doc comment (constants/interview.ts) for what sets/reads this and why
  // it never competes with `status` or the decision engine above.
  interviewPhase?: InterviewPhase;
  // Phase 11 (11A) — set once the optional warm-up exchange's answer has
  // been recorded (InterviewService.submitWarmUpAnswer). Absent for every
  // interview that never got/used a warm-up turn (uploaded/institute-
  // uploaded mode, or a candidate who never answered it). The SOLE
  // idempotency guard for that endpoint — a duplicate/retried call is a
  // safe no-op once this is set, mirroring this phase's other retry-safety
  // discipline.
  warmUpAnsweredAt?: Date;
  interviewMode?: 'ai-generated' | 'uploaded';
  // Phase 12B — additive/optional, no default/migration needed (absent on
  // every interview created before this feature, exactly like
  // `interviewPhase`/`warmUpAnsweredAt` above). Read exclusively via
  // `resolveInterviewPersonality` (constants/interviewModePolicy.ts), which
  // resolves an absent value to `'PROFESSIONAL'` — never read as a raw
  // field anywhere else. PRESENTATION-ONLY: never accepted as a parameter
  // by NextQuestionDecisionEngine.decideNextMove/DifficultyManagerService/
  // AnswerSignalService/ClaimVerificationService/ContradictionDetectorService/
  // CoverageTrackerService — see this phase's report for the structural proof.
  personality?: InterviewPersonality;
  // Absent on interviews created before this feature — schema `default` below
  // makes those hydrate as 'en-IN', so no migration/backfill is needed.
  interviewLanguage?: SupportedLanguageCode;
  questions: IQuestion[];
  finalReport?: IFinalReport;
  // QA-BL-074 follow-up (Phase 2D) — bounded final-report retry state. Absent
  // until a generation attempt is claimed; cleared once the report is saved.
  reportGeneration?: IReportGenerationState;
  evaluationHold?: IInterviewEvaluationHold;
  // Absent entirely for interviews that predate this feature — never defaulted, so
  // "not tracked" is distinguishable from "tracked, zero cost".
  aiUsage?: IAIUsage;
  
  // Interview Memory - Accumulated facts from candidate's answers
  interviewMemory?: IInterviewMemory;
  
  // Competency Coverage - Track assessment of blueprint competencies
  competencyCoverage?: ICompetencyCoverage;
  
  // Difficulty Tracking - Adaptive difficulty adjustment
  difficultyTracking?: IDifficultyTracking;
  
  // Claim Verification - Track verifiable claims
  claimVerification?: IClaimVerificationTracking;
  
  // Contradiction Detection - Track logical contradictions
  contradictionTracking?: IContradictionTracking;
  
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date; // When interview was completed

  // Virtual fields
  completedQuestions: number;
  averageScore: number;
  progressPercentage: number;

  // Instance methods
  addQuestion(
    questionText: string,
    expectedPoints?: string[],
    questionType?: string,
    tagging?: {
      competencyName?: string;
      questionSource?: QuestionSource;
      sourceReasonCode?: string;
      difficultyAtGeneration?: string;
      // Phase 3 — additive/optional, absent for every pre-existing caller.
      decision?: {
        moveType: NextInterviewMoveType;
        reasonCode: DecisionReasonCode;
        priority: number;
        difficultyIntent: DifficultyIntent;
        targetConcept?: string;
        sourceQuestionIndex?: number;
        claimProbeType?: ClaimProbeType;
      };
      // Phase 8 — additive/optional, absent for every pre-existing caller.
      presentation?: ConversationPresentationPlan;
    }
  ): Promise<IInterview>;
  submitAnswer(questionIndex: number, answerText: string, duration?: number): Promise<IInterview>;
  evaluateQuestion(questionIndex: number, evaluation: IEvaluation): Promise<IInterview>;
  generateFinalReport(reportData: {
    summary: string;
    recommendations: string[];
    overallScore?: number;
    strengthsOverview?: string[];
    weaknessesOverview?: string[];
    nextSteps?: string[];
  }): Promise<IInterview>;
  /** fromStatus optionally overrides the "from" state — used internally by the pre-save hook to validate against the actual original persisted status rather than the already-mutated `this.status`. */
  canTransitionTo(newStatus: string, fromStatus?: string): boolean;
}

export interface IInterviewModel extends Model<IInterview> {
  // Static methods
  findByTopic(topic: string): Promise<IInterview[]>;
  findByDifficulty(difficulty: string): Promise<IInterview[]>;
  findInProgress(): Promise<IInterview[]>;
  getStatistics(): Promise<any>;
}

// ============================================================================
// Mongoose Schemas
// ============================================================================

const evaluationDimensionSchema = new Schema<IEvaluationDimension>(
  {
    name: { type: String, required: true },
    label: { type: String, required: true },
    score: { 
      type: Number, 
      required: true,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    description: { type: String, required: true },
    evidence: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length <= 10;
        },
        message: 'Cannot have more than 10 evidence items',
      },
    },
    missingEvidence: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length <= 10;
        },
        message: 'Cannot have more than 10 missing evidence items',
      },
    },
  },
  { _id: false }
);

const hiringCompetencyScoreSchema = new Schema<IHiringCompetencyScore>(
  {
    competencyName: { type: String, required: true },
    score: { type: Number, required: true, min: 1, max: 5 },
    evidence: { type: [String], default: [] },
    missingEvidence: { type: [String], default: [] },
  },
  { _id: false }
);

const evaluationSchema = new Schema<IEvaluation>(
  {
    // New dynamic format
    dimensions: {
      type: [evaluationDimensionSchema],
    },
    // Old fixed format (backward compatibility)
    technicalScore: {
      type: Number,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    communicationScore: {
      type: Number,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    leadershipScore: {
      type: Number,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    problemSolvingScore: {
      type: Number,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    confidenceScore: {
      type: Number,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    overallScore: {
      type: Number,
      required: [true, 'Overall score is required'],
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    strengths: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length <= 10;
        },
        message: 'Cannot have more than 10 strengths',
      },
    },
    weaknesses: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length <= 10;
        },
        message: 'Cannot have more than 10 weaknesses',
      },
    },
    suggestions: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length <= 10;
        },
        message: 'Cannot have more than 10 suggestions',
      },
    },
    // Employer hiring-assessment evaluation (21D) — no `default`, so these
    // stay genuinely absent on every practice evaluation.
    hiringRubricScore: { type: Number, min: 1, max: 5 },
    hiringCompetencyScores: { type: [hiringCompetencyScoreSchema], default: undefined },
    hiringEvidenceSummary: { type: String, trim: true, maxlength: [1000, 'hiringEvidenceSummary cannot exceed 1000 characters'] },
  },
  { _id: false }
);

// Phase 2 (fast answer signal) sub-schemas — additive, all optional, no
// `default` anywhere so a legacy question document with no answerSignal at
// all continues to load/validate exactly as before (see IQuestion above).
const followUpOpportunitySchema = new Schema(
  {
    topic: { type: String, required: true, trim: true, maxlength: [200, 'topic cannot exceed 200 characters'] },
    type: { type: String, required: true, enum: FOLLOW_UP_OPPORTUNITY_TYPE_VALUES },
    reason: { type: String, required: true, trim: true, maxlength: [300, 'reason cannot exceed 300 characters'] },
    priority: { type: Number, required: true },
    relatedCompetency: { type: String, trim: true, maxlength: [200, 'relatedCompetency cannot exceed 200 characters'] },
    sourcePhrase: { type: String, trim: true, maxlength: [200, 'sourcePhrase cannot exceed 200 characters'] },
  },
  { _id: false }
);

const answerSignalSchema = new Schema(
  {
    quality: { type: String, required: true, enum: ANSWER_QUALITY_VALUES },
    depth: { type: String, required: true, enum: ANSWER_DEPTH_VALUES },
    conversationSignal: { type: String, required: true, enum: CONVERSATION_SIGNAL_VALUES },
    concepts: { type: [String], default: [] },
    unclearPoints: { type: [String], default: [] },
    followUpOpportunities: {
      type: [followUpOpportunitySchema],
      default: [],
      validate: {
        validator: function (v: unknown[]) {
          return v.length <= 5;
        },
        message: 'Cannot have more than 5 follow-up opportunities',
      },
    },
    probableCompetency: { type: String, trim: true, maxlength: [200, 'probableCompetency cannot exceed 200 characters'] },
    probeWorthiness: { type: String, required: true, enum: PROBE_WORTHINESS_VALUES },
    isOffTopic: { type: Boolean, required: true, default: false },
    isNoAnswer: { type: Boolean, required: true, default: false },
    claimHints: { type: [String], default: [] },
    contradictionHints: { type: [String], default: [] },
    confidence: { type: Number, required: true, min: 0, max: 100 },
    generatedAt: { type: Date },
  },
  { _id: false }
);

// Phase 3 (next-question decision engine) sub-schema — additive, all
// optional, no `default` so a question that predates this feature (or any
// uploaded-mode question) continues to load/validate with `decision`
// genuinely absent, exactly like answerSignal above.
const decisionSchema = new Schema(
  {
    moveType: { type: String, required: true, enum: NEXT_INTERVIEW_MOVE_TYPE_VALUES },
    reasonCode: { type: String, required: true, enum: DECISION_REASON_CODE_VALUES },
    priority: { type: Number, required: true },
    difficultyIntent: { type: String, required: true, enum: DIFFICULTY_INTENT_VALUES },
    targetConcept: { type: String, trim: true, maxlength: [200, 'targetConcept cannot exceed 200 characters'] },
    sourceQuestionIndex: { type: Number, min: 0 },
    // Phase 5 (5B) — no `default`, stays genuinely absent on every non-CLAIM_PROBE move and every move that predates this feature.
    claimProbeType: { type: String, enum: CLAIM_PROBE_TYPE_VALUES },
  },
  { _id: false }
);

// Phase 8 (Conversation Humanizer) sub-schema — additive, all optional, no
// `default` so a question that predates this feature (or any turn where the
// humanizer didn't run) continues to load/validate with `presentation`
// genuinely absent, exactly like decision/answerSignal above.
const presentationSchema = new Schema(
  {
    presentationType: { type: String, required: true, enum: PRESENTATION_TYPE_VALUES },
    acknowledgementPhraseId: { type: String, trim: true, maxlength: [100, 'acknowledgementPhraseId cannot exceed 100 characters'] },
    acknowledgementText: { type: String, trim: true, maxlength: [300, 'acknowledgementText cannot exceed 300 characters'] },
    transitionPhraseId: { type: String, trim: true, maxlength: [100, 'transitionPhraseId cannot exceed 100 characters'] },
    transitionText: { type: String, trim: true, maxlength: [300, 'transitionText cannot exceed 300 characters'] },
    spokenQuestionText: { type: String, required: true, trim: true, maxlength: [1000, 'spokenQuestionText cannot exceed 1000 characters'] },
    prePauseMs: { type: Number, required: true, min: 0 },
    betweenPauseMs: { type: Number, required: true, min: 0 },
    avatarStateHint: { type: String, required: true, trim: true, maxlength: [50, 'avatarStateHint cannot exceed 50 characters'] },
    silenceOnly: { type: Boolean, required: true, default: false },
    toneHint: { type: String, trim: true, maxlength: [50, 'toneHint cannot exceed 50 characters'] },
    // Phase 12B — additive/optional, no default. See ConversationPresentationPlan's own doc comment (constants/conversationHumanizer.ts).
    voiceDynamicsHint: { type: String, trim: true, maxlength: [50, 'voiceDynamicsHint cannot exceed 50 characters'] },
  },
  { _id: false }
);

const questionSchema = new Schema<IQuestion>(
  {
    questionText: {
      type: String,
      required: [true, 'Question text is required'],
      trim: true,
      // The 10-character floor guards against malformed AI-generated
      // questions. A user-supplied (uploaded / saved question set) question is
      // authoritative content — the parser and question-set validators accept
      // any non-empty question (e.g. 'Why Go?'), so it must also be startable
      // (QA-BL-063 / TC-QSET-051: such a set could never be started).
      validate: {
        validator: function (v: string) {
          const question = this as unknown as { questionSource?: string } | undefined;
          if (question && question.questionSource === 'uploaded') return typeof v === 'string' && v.length >= 1;
          return typeof v === 'string' && v.length >= 10;
        },
        message: 'Question must be at least 10 characters',
      },
      maxlength: [1000, 'Question cannot exceed 1000 characters'],
    },
    questionType: {
      type: String,
      required: false,
    },
    expectedPoints: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length <= 20;
        },
        message: 'Cannot have more than 20 expected points',
      },
    },
    modelAnswer: {
      type: String,
      trim: true,
    },
    questionSource: {
      type: String,
      enum: QUESTION_SOURCE_VALUES,
      default: 'ai',
    },
    // Phase 1 question-path metadata (see IQuestion above) — no `default`,
    // so these stay genuinely absent on every question that doesn't set
    // them (legacy questions, uploaded-mode questions).
    competencyName: { type: String, trim: true, maxlength: [200, 'competencyName cannot exceed 200 characters'] },
    sourceReasonCode: { type: String, trim: true, maxlength: [100, 'sourceReasonCode cannot exceed 100 characters'] },
    difficultyAtGeneration: { type: String, trim: true, maxlength: [50, 'difficultyAtGeneration cannot exceed 50 characters'] },
    referenceAnswer: {
      type: String,
      trim: true,
    },
    answerSource: {
      type: String,
      enum: ['uploaded', 'ai-generated'],
    },
    answerText: {
      type: String,
      trim: true,
      maxlength: [5000, 'Answer cannot exceed 5000 characters'],
    },
    answeredAt: {
      type: Date,
    },
    duration: {
      type: Number,
      min: [0, 'Duration cannot be negative'],
      max: [3600, 'Duration cannot exceed 1 hour'],
    },
    evaluation: {
      type: evaluationSchema,
    },
    // Employer hiring-assessment metadata (21A) — no `default`, so these
    // stay genuinely absent on every non-hiring question rather than
    // materializing as `[]`/`undefined` on read.
    difficulty: {
      type: String,
      enum: ['easy', 'medium', 'hard'],
    },
    blueprintSectionId: { type: String, trim: true },
    competencyNames: { type: [String], default: undefined },
    skillNames: { type: [String], default: undefined },
    evaluationIntent: { type: String, trim: true, maxlength: [500, 'evaluationIntent cannot exceed 500 characters'] },
    evidenceExpected: { type: [String], default: undefined },
    followUpFocus: { type: [String], default: undefined },
    // Employer hiring-assessment dynamic follow-up routing (27B) — no
    // `default`, so these stay genuinely absent on every non-follow-up question.
    dynamicFollowUp: { type: Boolean },
    followUpSourceQuestionIndex: { type: Number, min: 0 },
    // Phase 2 (fast answer signal) — no `default`, stays genuinely absent
    // on every question that doesn't have one computed yet.
    answerSignal: { type: answerSignalSchema },
    // Phase 3 (next-question decision engine) — no `default`, stays
    // genuinely absent on every question that doesn't have one computed yet.
    decision: { type: decisionSchema },
    // Phase 8 (Conversation Humanizer) — no `default`, stays genuinely
    // absent on every question the humanizer didn't run for.
    presentation: { type: presentationSchema },
  },
  { _id: false, timestamps: false }
);

const aiUsageCallSchema = new Schema<IAIUsageCall>(
  {
    operation: { type: String, required: true },
    model: { type: String, required: true },
    questionIndex: { type: Number },
    inputTokens: { type: Number, required: true, default: 0 },
    cachedInputTokens: { type: Number, required: true, default: 0 },
    outputTokens: { type: Number, required: true, default: 0 },
    totalTokens: { type: Number, required: true, default: 0 },
    inputCostUsd: { type: Number, required: true, default: 0 },
    cachedInputCostUsd: { type: Number, required: true, default: 0 },
    outputCostUsd: { type: Number, required: true, default: 0 },
    totalCostUsd: { type: Number, required: true, default: 0 },
    pricingStatus: { type: String, enum: ['calculated', 'unknown'], required: true },
    timestamp: { type: Date, required: true, default: Date.now },
  },
  { _id: false }
);

const aiUsageTotalsSchema = new Schema<IAIUsageTotals>(
  {
    inputTokens: { type: Number, default: 0 },
    cachedInputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    inputCostUsd: { type: Number, default: 0 },
    cachedInputCostUsd: { type: Number, default: 0 },
    outputCostUsd: { type: Number, default: 0 },
    totalCostUsd: { type: Number, default: 0 },
    callCount: { type: Number, default: 0 },
    pricingCompleteCallCount: { type: Number, default: 0 },
  },
  { _id: false }
);

// No top-level default — an interview document must NOT get this path
// materialized just by being read/saved. It stays genuinely absent until the
// first AI call for that interview persists usage via $push/$inc, which is
// what lets old interviews be told "not tracked" instead of "zero cost".
const aiUsageSchema = new Schema<IAIUsage>(
  {
    calls: { type: [aiUsageCallSchema], default: [] },
    totals: { type: aiUsageTotalsSchema, default: () => ({}) },
  },
  { _id: false }
);

const knowledgeContextSourceSchema = new Schema<IKnowledgeContextSource>(
  {
    knowledgeBaseId: { type: Schema.Types.ObjectId, ref: 'OrganizationKnowledgeBase', required: true },
    documentId: { type: Schema.Types.ObjectId, ref: 'OrganizationKnowledgeDocument', required: true },
    chunkId: { type: Schema.Types.ObjectId, ref: 'OrganizationKnowledgeChunk', required: true },
  },
  { _id: false }
);

const knowledgeContextProvenanceSchema = new Schema<IKnowledgeContextProvenance>(
  {
    enabled: { type: Boolean, required: true, default: false },
    sources: { type: [knowledgeContextSourceSchema], default: [] },
  },
  { _id: false }
);

const reportGenerationSchema = new Schema<IReportGenerationState>(
  {
    failedAttempts: { type: Number, min: 0, default: 0 },
    lastFailedAt: { type: Date },
    nextRetryAt: { type: Date },
    lastErrorCode: { type: String, maxlength: 100 },
    claimToken: { type: String, maxlength: 100 },
    claimedUntil: { type: Date },
  },
  { _id: false }
);

const evaluationHoldSchema = new Schema<IInterviewEvaluationHold>(
  {
    status: { type: String, enum: ['held', 'releasing', 'released'], required: true },
    reason: { type: String, enum: ['organization_suspended', 'organization_archived'], required: true },
    holdId: { type: String, required: true, maxlength: 100 },
    heldAt: { type: Date, required: true },
    releaseClaimedUntil: { type: Date },
    releasedAt: { type: Date },
  },
  { _id: false }
);

const finalReportSchema = new Schema<IFinalReport>(
  {
    overallScore: {
      type: Number,
      required: [true, 'Overall score is required'],
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    averageTechnicalScore: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    averageCommunicationScore: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    averageLeadershipScore: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    averageProblemSolvingScore: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    averageConfidenceScore: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    averageOverallScore: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Score cannot be less than 0'],
      max: [10, 'Score cannot be greater than 10'],
    },
    summary: {
      type: String,
      required: [true, 'Summary is required'],
      trim: true,
      minlength: [50, 'Summary must be at least 50 characters'],
      maxlength: [2000, 'Summary cannot exceed 2000 characters'],
    },
    recommendations: {
      type: [String],
      default: [],
      validate: {
        validator: function (v: string[]) {
          return v.length > 0 && v.length <= 10;
        },
        message: 'Must have between 1 and 10 recommendations',
      },
    },
    strengthsOverview: {
      type: [String],
      default: [],
    },
    weaknessesOverview: {
      type: [String],
      default: [],
    },
    nextSteps: {
      type: [String],
      default: [],
    },
    generatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const interviewSchema = new Schema<IInterview, IInterviewModel>(
  {
    // Required for every ordinary (personal/B2C, institute-assigned)
    // interview; the ONLY exception is a hiring-assessment session (20E),
    // where the candidate has no User account to reference at all.
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [
        function (this: IInterview) {
          return this.purpose !== InterviewPurpose.HIRING_ASSESSMENT;
        },
        'User ID is required',
      ],
      index: true,
    },
    // Optional, no default — absent means personal/B2C.
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: false,
    },
    // Absent = personal/B2C practice (existing behavior, unchanged).
    purpose: {
      type: String,
      enum: { values: Object.values(InterviewPurpose), message: '{VALUE} is not a valid interview purpose' },
      default: InterviewPurpose.PRACTICE,
      required: true,
    },
    // Employer hiring-assessment linkage (20E) — all absent for every
    // non-hiring interview. Never duplicates the existing `organizationId`
    // field above; the employer organization IS `organizationId`.
    employerApplicationId: { type: Schema.Types.ObjectId, ref: 'EmployerJobApplication' },
    employerInvitationId: { type: Schema.Types.ObjectId, ref: 'EmployerInterviewInvitation' },
    employerBlueprintId: { type: Schema.Types.ObjectId, ref: 'EmployerInterviewBlueprint' },
    employerRubricId: { type: Schema.Types.ObjectId, ref: 'EmployerInterviewCompetencyRubric' },
    employerCandidateId: { type: Schema.Types.ObjectId, ref: 'EmployerCandidate' },
    employerJobId: { type: Schema.Types.ObjectId, ref: 'EmployerJob' },
    // No `default` — stays absent for every non-hiring interview.
    questionMaterializationStatus: {
      type: String,
      enum: ['pending', 'processing', 'completed', 'failed'],
    },
    // No `default` — stays absent for every non-hiring interview.
    hiringEvaluationStatus: {
      type: String,
      enum: ['pending', 'processing', 'completed', 'failed'],
    },
    knowledgeContext: { type: knowledgeContextProvenanceSchema },
    topic: {
      type: String,
      required: [true, 'Topic is required'],
      trim: true,
      // QA-BL-086: aligned with the start-route validator (2–100) — short
      // technology names such as 'Go' or 'C#'-style 2-character topics are
      // legitimate practice topics.
      minlength: [2, 'Topic must be at least 2 characters'],
      maxlength: [100, 'Topic cannot exceed 100 characters'],
      index: true,
    },
    difficulty: {
      type: String,
      required: [true, 'Difficulty is required'],
      enum: {
        values: ['beginner', 'intermediate', 'advanced', 'expert'],
        message: '{VALUE} is not a valid difficulty level',
      },
      index: true,
    },
    experienceYears: {
      type: Number,
      required: [true, 'Experience years is required'],
      min: [0, 'Experience years cannot be negative'],
      max: [50, 'Experience years cannot exceed 50'],
    },
    experienceLevel: {
      type: String,
      enum: ['student', 'entry', 'professional', 'senior', 'expert'],
      default: 'entry',
    },
    interviewStyle: {
      type: String,
      enum: ['technical', 'behavioral', 'hr', 'leadership', 'situational', 'general'],
      default: 'general',
    },
    blueprintId: {
      type: Schema.Types.ObjectId,
      ref: 'InterviewBlueprint',
      index: true,
    },
    blueprintVersion: {
      type: String,
      trim: true,
    },
    roleName: {
      type: String,
      trim: true,
      maxlength: [100, 'Role name cannot exceed 100 characters'],
    },
    industry: {
      type: String,
      trim: true,
      maxlength: [100, 'Industry cannot exceed 100 characters'],
    },
    totalQuestions: {
      type: Number,
      required: [true, 'Total questions is required'],
      min: [1, 'Must have at least 1 question'],
      // Schema-level ceiling only; AI-generated interviews stay capped at 10
      // by the route validator and InterviewService.startInterview() checks.
      // Uploaded-mode interviews may use up to this many questions.
      max: [200, 'Cannot have more than 200 questions'],
    },
    currentQuestion: {
      type: Number,
      required: [true, 'Current question number is required'],
      min: [1, 'Current question must be at least 1'],
      default: 1,
    },
    status: {
      type: String,
      required: [true, 'Status is required'],
      enum: {
        values: Object.values(InterviewStatus),
        message: '{VALUE} is not a valid status',
      },
      default: InterviewStatus.CREATED,
      index: true,
    },
    // Phase 11 — additive/optional, no default (a legacy interview simply
    // has this field absent, which every consumer already treats as a safe
    // "unknown/not tracked" case, same discipline as `competencyCoverage`
    // above having no default).
    interviewPhase: {
      type: String,
      enum: { values: Object.values(InterviewPhase), message: '{VALUE} is not a valid interview phase' },
    },
    // Phase 11 (11A) — additive/optional, no default. See IInterview's own
    // doc comment above for why this is the warm-up-answer endpoint's sole
    // idempotency guard.
    warmUpAnsweredAt: {
      type: Date,
    },
    interviewMode: {
      type: String,
      enum: ['ai-generated', 'uploaded'],
      default: 'ai-generated',
    },
    // Phase 12B — additive/optional, no default. See IInterview's own doc
    // comment above for the "presentation-only, never reaches decision/
    // scoring code" contract this field must uphold.
    personality: {
      type: String,
      enum: { values: INTERVIEW_PERSONALITY_VALUES, message: '{VALUE} is not a valid interview personality' },
    },
    interviewLanguage: {
      type: String,
      enum: SUPPORTED_LANGUAGE_CODES,
      default: DEFAULT_LANGUAGE_CODE,
    },
    questions: {
      type: [questionSchema],
      default: [],
      validate: {
        validator: function (v: unknown) {
          return (v as IQuestion[]).length <= (this as unknown as IInterview).totalQuestions;
        },
        message: 'Number of questions cannot exceed totalQuestions',
      },
    },
    finalReport: {
      type: finalReportSchema,
    },
    reportGeneration: {
      type: reportGenerationSchema,
      required: false,
    },
    evaluationHold: {
      type: evaluationHoldSchema,
      required: false,
    },
    aiUsage: {
      type: aiUsageSchema,
      required: false,
    },
    interviewMemory: {
      type: interviewMemorySchema,
      default: createEmptyMemory,
    },
    competencyCoverage: {
      type: competencyCoverageSchema,
    },
    difficultyTracking: {
      type: difficultyTrackingSchema,
    },
    claimVerification: {
      type: claimVerificationTrackingSchema,
      default: initializeClaimTracking,
    },
    contradictionTracking: {
      type: contradictionTrackingSchema,
      default: initializeContradictionTracking,
    },
    completedAt: {
      type: Date,
      required: false,
    },
  },
  {
    timestamps: true,
    collection: 'interviews',
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// ============================================================================
// Indexes for Performance
// ============================================================================

// Compound indexes
interviewSchema.index({ topic: 1, difficulty: 1 });
interviewSchema.index({ status: 1, createdAt: -1 });
interviewSchema.index({ createdAt: -1 });
interviewSchema.index({ 'finalReport.overallScore': -1 });
// Tenant-aware — for future organization-scoped queries only; do not
// duplicate the existing personal `userId`/`status` indexes above.
interviewSchema.index({ organizationId: 1, userId: 1, createdAt: -1 });
interviewSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
// QA-BL-130: finds an organization's held work on reactivation (sparse: only interviews that were ever held).
interviewSchema.index({ organizationId: 1, 'evaluationHold.status': 1 }, { sparse: true, name: 'organization_evaluation_hold' });

// Employer hiring-assessment (20E) — exactly one session per accepted
// invitation, ever. Partial: only documents that actually have this field
// participate in the uniqueness constraint, so every ordinary (non-hiring)
// interview is entirely unaffected. This is ALSO the authoritative
// concurrency guard for session creation — a concurrent duplicate create
// throws E11000, which the caller uses to refetch the winner instead of
// creating a second session.
interviewSchema.index(
  { employerInvitationId: 1 },
  { unique: true, partialFilterExpression: { employerInvitationId: { $exists: true } } }
);

// Text index for searching
interviewSchema.index({ topic: 'text' });

// ============================================================================
// Virtual Fields
// ============================================================================

// BUG FIX (institute/employer journey audit): the `post('init')` hook below
// calls `doc.toObject()` on EVERY Interview document load, unconditionally
// — including loads that used `.select(...)` to exclude `questions` (e.g.
// PublicEmployerInterviewInvitationService.getReadyScenarios does
// `Interview.findById(id).select('_id purpose')`). `this.questions` is then
// `undefined` rather than `[]`, and `.filter()` on it threw a 500
// ("Cannot read properties of undefined (reading 'filter')"), live-
// reproduced during this audit on the public candidate assessment's
// scenario-check endpoint — a crash on a fully public, unauthenticated
// route reachable by any candidate whose job has no scenario configured.
// `(this.questions || [])` keeps every fully-loaded-document caller
// byte-identical while making a partial-projection load return 0 instead
// of throwing.
interviewSchema.virtual('completedQuestions').get(function (this: IInterview) {
  return (this.questions || []).filter((q) => q.answerText && q.answerText.length > 0).length;
});

interviewSchema.virtual('averageScore').get(function (this: IInterview) {
  const evaluatedQuestions = (this.questions || []).filter((q) => q.evaluation);
  if (evaluatedQuestions.length === 0) return 0;

  const totalScore = evaluatedQuestions.reduce(
    (sum, q) => sum + (q.evaluation?.overallScore || 0),
    0
  );
  return parseFloat((totalScore / evaluatedQuestions.length).toFixed(2));
});

interviewSchema.virtual('progressPercentage').get(function (this: IInterview) {
  if (this.totalQuestions === 0) return 0;
  const completed = (this.questions || []).filter((q) => q.answerText).length;
  return parseFloat(((completed / this.totalQuestions) * 100).toFixed(2));
});

// ============================================================================
// Instance Methods
// ============================================================================

interviewSchema.methods.addQuestion = async function (
  this: IInterview,
  questionText: string,
  expectedPoints?: string[],
  questionType?: string,
  tagging?: {
    competencyName?: string;
    questionSource?: QuestionSource;
    sourceReasonCode?: string;
    difficultyAtGeneration?: string;
    decision?: {
      moveType: NextInterviewMoveType;
      reasonCode: DecisionReasonCode;
      priority: number;
      difficultyIntent: DifficultyIntent;
      targetConcept?: string;
      sourceQuestionIndex?: number;
      claimProbeType?: ClaimProbeType;
    };
    presentation?: ConversationPresentationPlan;
  }
): Promise<IInterview> {
  if (this.questions.length >= this.totalQuestions) {
    throw new Error('Maximum number of questions reached');
  }

  this.questions.push({
    questionText,
    questionType,
    expectedPoints: expectedPoints || [],
    ...(tagging || {}),
  } as IQuestion);
  return await this.save();
};

interviewSchema.methods.submitAnswer = async function (
  this: IInterview,
  questionIndex: number,
  answerText: string,
  duration?: number
): Promise<IInterview> {
  if (questionIndex < 0 || questionIndex >= this.questions.length) {
    throw new Error('Invalid question index');
  }

  this.questions[questionIndex].answerText = answerText;
  this.questions[questionIndex].answeredAt = new Date();
  if (duration !== undefined) {
    this.questions[questionIndex].duration = duration;
  }

  if (this.status === InterviewStatus.CREATED) {
    this.status = InterviewStatus.IN_PROGRESS;
  }

  return await this.save();
};

interviewSchema.methods.evaluateQuestion = async function (
  this: IInterview,
  questionIndex: number,
  evaluation: IEvaluation
): Promise<IInterview> {
  if (questionIndex < 0 || questionIndex >= this.questions.length) {
    throw new Error('Invalid question index');
  }

  if (!this.questions[questionIndex].answerText) {
    throw new Error('Cannot evaluate a question without an answer');
  }

  this.questions[questionIndex].evaluation = evaluation;
  return await this.save();
};

interviewSchema.methods.generateFinalReport = async function (
  this: IInterview,
  reportData: {
    summary: string;
    recommendations: string[];
    overallScore?: number;
    strengthsOverview?: string[];
    weaknessesOverview?: string[];
    nextSteps?: string[];
  }
): Promise<IInterview> {
  const evaluatedQuestions = this.questions.filter((q) => q.evaluation);

  if (evaluatedQuestions.length === 0) {
    throw new Error('No evaluated questions to generate report');
  }

  // Check if we have new dynamic format or old fixed format
  const hasDynamicDimensions = evaluatedQuestions.some(q => q.evaluation?.dimensions && q.evaluation.dimensions.length > 0);

  let averageTechnicalScore = 0;
  let averageCommunicationScore = 0;
  let averageLeadershipScore = 0;
  let averageProblemSolvingScore = 0;
  let averageConfidenceScore = 0;
  let averageOverallScore = 0;

  if (hasDynamicDimensions) {
    // New format: Calculate averages from dimensions
    const dimensionSums = new Map<string, { sum: number; count: number }>();
    
    evaluatedQuestions.forEach(q => {
      if (q.evaluation?.dimensions) {
        q.evaluation.dimensions.forEach((dim: IEvaluationDimension) => {
          const existing = dimensionSums.get(dim.name) || { sum: 0, count: 0 };
          existing.sum += dim.score;
          existing.count += 1;
          dimensionSums.set(dim.name, existing);
        });
      }
    });

    // Map common dimension names to legacy fields
    const techDim = dimensionSums.get('technical') || dimensionSums.get('domainKnowledge');
    averageTechnicalScore = techDim ? parseFloat((techDim.sum / techDim.count).toFixed(2)) : 0;

    const commDim = dimensionSums.get('communication');
    averageCommunicationScore = commDim ? parseFloat((commDim.sum / commDim.count).toFixed(2)) : 0;

    const leadDim = dimensionSums.get('leadership');
    averageLeadershipScore = leadDim ? parseFloat((leadDim.sum / leadDim.count).toFixed(2)) : 0;

    const psDim = dimensionSums.get('problemSolving');
    averageProblemSolvingScore = psDim ? parseFloat((psDim.sum / psDim.count).toFixed(2)) : 0;

    const confDim = dimensionSums.get('confidence');
    averageConfidenceScore = confDim ? parseFloat((confDim.sum / confDim.count).toFixed(2)) : 0;

    // Calculate overall average from all evaluations
    const totalOverall = evaluatedQuestions.reduce((sum, q) => sum + (q.evaluation?.overallScore ?? 0), 0);
    averageOverallScore = parseFloat((totalOverall / evaluatedQuestions.length).toFixed(2));
  } else {
    // Old format: Calculate averages from fixed scores
    const totalScores = evaluatedQuestions.reduce(
      (acc, q) => {
        const evaluation = q.evaluation!;
        return {
          technical: acc.technical + (evaluation.technicalScore ?? 0),
          communication: acc.communication + (evaluation.communicationScore ?? 0),
          leadership: acc.leadership + (evaluation.leadershipScore ?? 0),
          problemSolving: acc.problemSolving + (evaluation.problemSolvingScore ?? 0),
          confidence: acc.confidence + (evaluation.confidenceScore ?? 0),
          overall: acc.overall + (evaluation.overallScore ?? 0),
        };
      },
      { technical: 0, communication: 0, leadership: 0, problemSolving: 0, confidence: 0, overall: 0 }
    );

    const count = evaluatedQuestions.length;
    averageTechnicalScore = parseFloat((totalScores.technical / count).toFixed(2));
    averageCommunicationScore = parseFloat((totalScores.communication / count).toFixed(2));
    averageLeadershipScore = parseFloat((totalScores.leadership / count).toFixed(2));
    averageProblemSolvingScore = parseFloat((totalScores.problemSolving / count).toFixed(2));
    averageConfidenceScore = parseFloat((totalScores.confidence / count).toFixed(2));
    averageOverallScore = parseFloat((totalScores.overall / count).toFixed(2));
  }

  // Use provided overallScore or calculated average
  const overallScore = reportData.overallScore ?? averageOverallScore;

  // Extract unique strengths and weaknesses from questions if not provided
  const allStrengths = evaluatedQuestions.flatMap(q => q.evaluation?.strengths || []);
  const allWeaknesses = evaluatedQuestions.flatMap(q => q.evaluation?.weaknesses || []);
  const uniqueStrengths = Array.from(new Set(allStrengths));
  const uniqueWeaknesses = Array.from(new Set(allWeaknesses));

  this.finalReport = {
    overallScore,
    averageTechnicalScore,
    averageCommunicationScore,
    averageLeadershipScore,
    averageProblemSolvingScore,
    averageConfidenceScore,
    averageOverallScore,
    summary: reportData.summary,
    recommendations: reportData.recommendations || [],
    strengthsOverview: reportData.strengthsOverview || uniqueStrengths.slice(0, 5),
    weaknessesOverview: reportData.weaknessesOverview || uniqueWeaknesses.slice(0, 5),
    nextSteps: reportData.nextSteps || reportData.recommendations.slice(0, 3),
    generatedAt: new Date(),
  };

  this.status = InterviewStatus.EVALUATED;
  return await this.save();
};

interviewSchema.methods.canTransitionTo = function (
  this: IInterview,
  newStatus: string,
  fromStatus?: string
): boolean {
  const validTransitions: { [key: string]: string[] } = {
    [InterviewStatus.CREATED]: [InterviewStatus.IN_PROGRESS],
    [InterviewStatus.IN_PROGRESS]: [InterviewStatus.PAUSED, InterviewStatus.COMPLETED],
    [InterviewStatus.PAUSED]: [InterviewStatus.IN_PROGRESS, InterviewStatus.COMPLETED],
    [InterviewStatus.COMPLETED]: [InterviewStatus.EVALUATED],
    [InterviewStatus.EVALUATED]: [],
  };

  // Bug fix: without an explicit fromStatus, this fell back to `this.status`,
  // which by call time (e.g. from the pre-save hook, after the in-memory
  // mutation already happened) is the NEW status, not the original one —
  // making every transition check compare a status against itself.
  return validTransitions[fromStatus ?? this.status]?.includes(newStatus) || false;
};

// ============================================================================
// Static Methods
// ============================================================================

interviewSchema.statics.findByTopic = function (
  this: IInterviewModel,
  topic: string
): Promise<IInterview[]> {
  return this.find({ topic: new RegExp(topic, 'i') }).sort({ createdAt: -1 });
};

interviewSchema.statics.findByDifficulty = function (
  this: IInterviewModel,
  difficulty: string
): Promise<IInterview[]> {
  return this.find({ difficulty: difficulty as IInterview['difficulty'] }).sort({ createdAt: -1 }) as unknown as Promise<IInterview[]>;
};

interviewSchema.statics.findInProgress = function (
  this: IInterviewModel
): Promise<IInterview[]> {
  return this.find({ status: { $in: [InterviewStatus.IN_PROGRESS, InterviewStatus.PAUSED] } }).sort({
    updatedAt: -1,
  });
};

interviewSchema.statics.getStatistics = async function (
  this: IInterviewModel
): Promise<any> {
  const stats = await this.aggregate([
    {
      $group: {
        _id: null,
        totalInterviews: { $sum: 1 },
        completedInterviews: {
          $sum: { $cond: [{ $in: ['$status', [InterviewStatus.COMPLETED, InterviewStatus.EVALUATED]] }, 1, 0] },
        },
        averageScore: { $avg: '$finalReport.overallScore' },
      },
    },
    {
      $project: {
        _id: 0,
        totalInterviews: 1,
        completedInterviews: 1,
        averageScore: { $round: ['$averageScore', 2] },
      },
    },
  ]);

  const difficultyBreakdown = await this.aggregate([
    {
      $group: {
        _id: '$difficulty',
        count: { $sum: 1 },
        averageScore: { $avg: '$finalReport.overallScore' },
      },
    },
    {
      $project: {
        difficulty: '$_id',
        count: 1,
        averageScore: { $round: ['$averageScore', 2] },
        _id: 0,
      },
    },
  ]);

  return {
    overall: stats[0] || { totalInterviews: 0, completedInterviews: 0, averageScore: 0 },
    byDifficulty: difficultyBreakdown,
  };
};

// ============================================================================
// Middleware Hooks
// ============================================================================

// Pre-save validation
interviewSchema.pre('save', function (this: IInterview) {
  // Validate status transition
  if (this.isModified('status') && !this.isNew) {
    const originalStatus = (this as any)._original?.status;
    if (originalStatus && !this.canTransitionTo(this.status, originalStatus)) {
      throw new Error(`Cannot transition from ${originalStatus} to ${this.status}`);
    }
  }

  // Auto-complete if all questions are answered — practice and institute interviews only.
  // A hiring assessment completes ONLY through its explicit submit
  // (PublicEmployerInterviewInvitationService.completeSession), which records
  // completedAt, moves the application to "interview" and emits
  // interview_completed (QA-BL-050).
  if (
    this.purpose !== InterviewPurpose.HIRING_ASSESSMENT &&
    this.status === InterviewStatus.IN_PROGRESS &&
    this.questions.length === this.totalQuestions &&
    this.questions.every((q) => q.answerText)
  ) {
    this.status = InterviewStatus.COMPLETED;
  }
});

// Post-init to store original document
interviewSchema.post('init', function (doc) {
  (doc as any)._original = doc.toObject();
});

// Pre-update hook
interviewSchema.pre('findOneAndUpdate', function () {
  this.set({ updatedAt: new Date() });
});

// ============================================================================
// Model Export
// ============================================================================

export const Interview = mongoose.model<IInterview, IInterviewModel>(
  'Interview',
  interviewSchema
);

export default Interview;
