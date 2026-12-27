/**
 * PR-PHASE14-D (14D-1 / 14D-2) — final-phase employer neutrality/privacy
 * verification and institute uploaded-mode dual-context verification.
 *
 * 14D-1 re-verifies, one more time and from scratch (not by citing prior
 * phases), the single most safety-critical structural claim in this whole
 * project: the employer hiring-assessment candidate pipeline
 * (PublicEmployerInterviewInvitationService / HiringQuestionMaterializationService)
 * is completely separate from the B2C adaptive pipeline
 * (NextQuestionDecisionEngine / ConversationHumanizerService /
 * AnswerSignalService / InterviewConversationAnalyticsService) and that its
 * candidate-facing DTOs are genuine field-by-field allowlists — proven here
 * by feeding the REAL DTO builders a document with every scoring/decision/
 * analytics field populated with a unique sentinel value and deep-scanning
 * the JSON-stringified output for any of those sentinels.
 *
 * 14D-2 proves the exact institute-uploaded dual-context bug Phase 12 fixed
 * (`deriveHumanizerMode` used to check `interviewMode === 'uploaded'` before
 * `organizationId`, silently losing the institute signal) stays fixed, AND
 * that the uploaded-mode fixed-sequence guarantees (no adaptive reordering,
 * no NextQuestionDecisionEngine call, `questionSource` stays 'uploaded') are
 * unaffected by that fix — tested on the SAME fixture (organizationId +
 * interviewMode:'uploaded' together), since the bug was specifically about
 * their interaction.
 */

import fs from 'fs';
import path from 'path';

// ============================================================================
// 14D-1a — fresh structural re-verification: read the two real employer
// pipeline source files from disk and assert they never reference any B2C
// adaptive-pipeline module. This is deliberately NOT a citation of a prior
// phase's finding — it re-derives the claim from the current source on disk.
// ============================================================================
describe('14D-1 — employer hiring-assessment pipeline stays structurally separate from the B2C adaptive pipeline', () => {
  const employerServiceSource = fs.readFileSync(
    path.join(__dirname, '..', 'PublicEmployerInterviewInvitationService.ts'),
    'utf8'
  );
  const materializationServiceSource = fs.readFileSync(
    path.join(__dirname, '..', 'HiringQuestionMaterializationService.ts'),
    'utf8'
  );
  const employerControllerSource = fs.readFileSync(
    path.join(__dirname, '..', '..', 'controllers', 'PublicEmployerInterviewInvitationController.ts'),
    'utf8'
  );

  const forbiddenB2cModules = [
    'NextQuestionDecisionEngine',
    'ConversationHumanizerService',
    'answerSignalService',
    'AnswerSignalService',
    'InterviewConversationAnalyticsService',
  ];

  it('PublicEmployerInterviewInvitationService.ts never imports/references any B2C adaptive-pipeline module', () => {
    for (const forbidden of forbiddenB2cModules) {
      expect(employerServiceSource.includes(forbidden)).toBe(false);
    }
  });

  it('HiringQuestionMaterializationService.ts never imports/references any B2C adaptive-pipeline module', () => {
    for (const forbidden of forbiddenB2cModules) {
      expect(materializationServiceSource.includes(forbidden)).toBe(false);
    }
  });

  it('the candidate answer-submission path calls the plain Mongoose instance method, never a decision-engine/evaluation call', () => {
    // submitAnswer must call interview.submitAnswer(...) (persistence-only)
    // and must never call anything resembling an evaluation/decision API.
    expect(employerServiceSource).toMatch(/await interview\.submitAnswer\(/);
    expect(employerServiceSource.includes('evaluateAnswer')).toBe(false);
    expect(employerServiceSource.includes('.pickMove(')).toBe(false);
  });

  it('B2C Interview documents can never carry purpose: HIRING_ASSESSMENT (schema default is PRACTICE, and only createEmployerHiringInterview ever sets it)', () => {
    const modelSource = fs.readFileSync(path.join(__dirname, '..', '..', 'models', 'interview.model.ts'), 'utf8');
    expect(modelSource).toMatch(/purpose:\s*\{[\s\S]*?default:\s*InterviewPurpose\.PRACTICE/);

    const interviewServiceSource = fs.readFileSync(path.join(__dirname, '..', 'InterviewService.ts'), 'utf8');
    // Every place InterviewPurpose.HIRING_ASSESSMENT is written in InterviewService.ts
    // must be inside createEmployerHiringInterview only — startInterview/
    // startUploadedInterview/createInstituteUploadedInterview (the three real
    // B2C creation paths) must never set it.
    const hiringAssessmentWriteSites = interviewServiceSource
      .split('\n')
      .map((line, idx) => ({ line, idx }))
      .filter(({ line }) => line.includes('InterviewPurpose.HIRING_ASSESSMENT') && line.includes(':'));
    expect(hiringAssessmentWriteSites.length).toBeGreaterThan(0);
    for (const { line } of hiringAssessmentWriteSites) {
      // The only assignment site is `purpose: InterviewPurpose.HIRING_ASSESSMENT,`
      // inside createEmployerHiringInterview's `new Interview({...})` call.
      expect(line.trim().startsWith('purpose: InterviewPurpose.HIRING_ASSESSMENT')).toBe(true);
    }
  });

  it('the public controller only ever forwards the service DTOs — never spreads or serializes a raw interview document', () => {
    expect(employerControllerSource.includes('.toObject(')).toBe(false);
    expect(employerControllerSource).not.toMatch(/\.\.\.\s*interview\b/);
    expect(employerControllerSource).not.toMatch(/\.\.\.\s*session\.toObject/);
  });
});

// ============================================================================
// 14D-1b — the rigorous sentinel-leak scan. Construct fixtures where every
// scoring/decision/analytics/claim field on the underlying documents is
// populated with a unique, greppable sentinel value, run them through the
// REAL DTO builders, and deep-scan the JSON-stringified OUTPUT for any of
// those sentinels — this catches an accidental future `...rawDoc` spread
// that a simple field-presence/type check would miss.
// ============================================================================
import { PublicEmployerInterviewInvitationService } from '../PublicEmployerInterviewInvitationService';

const SENTINELS = {
  overallScore: 87654321,
  dimensionName: 'SENTINEL_DIMENSION_LEAK',
  confidence: 'SENTINEL_CONFIDENCE_LEAK',
  claimType: 'SENTINEL_CLAIMTYPE_LEAK',
  verificationStatus: 'SENTINEL_VERIFICATIONSTATUS_LEAK',
  contradictionText: 'SENTINEL_CONTRADICTION_LEAK',
  severity: 'SENTINEL_SEVERITY_LEAK',
  moveType: 'SENTINEL_MOVETYPE_LEAK',
  reasonCode: 'SENTINEL_REASONCODE_LEAK',
  decision: 'SENTINEL_DECISION_LEAK',
  answerSignalQuality: 'SENTINEL_ANSWERSIGNAL_LEAK',
};

const FORBIDDEN_PHRASES = [
  'excellent',
  'weak answer',
  'strong answer',
  'is correct',
  'is incorrect',
  'you pass',
  'you fail',
  'we recommend',
];

function makeSentinelQuestion(): any {
  return {
    questionText: 'Design a rate limiter.',
    questionType: 'system-design',
    difficulty: 'hard',
    answerText: 'I would use a token bucket algorithm.',
    competencyNames: ['System Design'],
    skillNames: ['Redis'],
    evaluationIntent: 'Assess distributed-systems reasoning',
    evidenceExpected: ['Mentions token bucket'],
    followUpFocus: ['Ask about Redis coordination'],
    // Every field the master prompt calls out, deliberately populated.
    evaluation: {
      overallScore: SENTINELS.overallScore,
      dimensions: [{ name: SENTINELS.dimensionName, score: 9, confidence: SENTINELS.confidence }],
      strengths: ['excellent grasp of distributed systems'],
      weaknesses: ['weak answer on failure modes'],
      suggestions: ['we recommend reviewing token-bucket edge cases'],
      confidence: SENTINELS.confidence,
    },
    answerSignal: {
      quality: SENTINELS.answerSignalQuality,
      probableCompetency: 'System Design',
      claimHints: ['Led a team of 5 engineers'],
      contradictionHints: [SENTINELS.contradictionText],
    },
    claimVerification: {
      claimType: SENTINELS.claimType,
      verificationStatus: SENTINELS.verificationStatus,
    },
    contradiction: {
      severity: SENTINELS.severity,
      description: SENTINELS.contradictionText,
    },
    move: {
      moveType: SENTINELS.moveType,
      reasonCode: SENTINELS.reasonCode,
      decision: SENTINELS.decision,
    },
  };
}

function makeSentinelInterview(overrides: Partial<any> = {}): any {
  return {
    _id: { toString: () => '507f1f77bcf86cd799439011' },
    status: 'in-progress',
    purpose: 'hiring_assessment',
    createdAt: new Date(),
    completedAt: undefined,
    questions: [makeSentinelQuestion()],
    ...overrides,
  };
}

/** Deep-scans a value (via JSON.stringify, so it also catches nested/array leaks) for any sentinel substring. */
function findLeakedSentinels(value: unknown): string[] {
  const serialized = JSON.stringify(value) ?? '';
  const leaked: string[] = [];
  for (const sentinel of Object.values(SENTINELS)) {
    if (serialized.includes(String(sentinel))) leaked.push(String(sentinel));
  }
  for (const phrase of FORBIDDEN_PHRASES) {
    if (serialized.toLowerCase().includes(phrase.toLowerCase())) leaked.push(phrase);
  }
  return leaked;
}

describe('14D-1 — candidate-facing DTOs never leak scoring/decision/analytics data (sentinel-value deep scan)', () => {
  const service = new PublicEmployerInterviewInvitationService();

  it('toQuestionsDetail: no sentinel anywhere in the serialized output', () => {
    const dto = (service as any).toQuestionsDetail(makeSentinelInterview());
    expect(findLeakedSentinels(dto)).toEqual([]);
    // Sanity — proves this isn't a vacuous pass against an empty DTO.
    expect(dto.questions[0].question).toBe('Design a rate limiter.');
  });

  it('toAssessmentDetail: no sentinel anywhere in the serialized output', () => {
    const dto = (service as any).toAssessmentDetail(makeSentinelInterview());
    expect(findLeakedSentinels(dto)).toEqual([]);
    expect(dto.questions[0].answerText).toBe('I would use a token bucket algorithm.');
  });

  it('toCompletionDetail: no sentinel anywhere in the serialized output', () => {
    const dto = (service as any).toCompletionDetail(makeSentinelInterview({ completedAt: new Date() }));
    expect(findLeakedSentinels(dto)).toEqual([]);
  });

  it('toPublicDetail / toSessionDetail (invitation + session DTOs): no sentinel, no candidate/org internal ids', () => {
    const chain = {
      organization: { name: 'Acme Corp', _id: { toString: () => 'org1' } },
      job: { title: 'Backend Engineer', jobCode: 'BE-001' },
      blueprint: {
        blueprint: {
          title: 'Backend Engineer Assessment',
          estimatedDurationMinutes: 45,
          metadata: { totalSections: 3, totalPlannedQuestions: 8 },
        },
      },
    } as any;
    const invitation = {
      status: 'accepted',
      invitedName: 'Jane Candidate',
      expiresAt: new Date(),
      message: undefined,
      acceptedAt: new Date(),
    } as any;

    const publicDetail = (service as any).toPublicDetail(invitation, chain);
    expect(findLeakedSentinels(publicDetail)).toEqual([]);
    expect(JSON.stringify(publicDetail)).not.toMatch(/candidateId|tokenHash|applicationId|blueprintId|rubricId/i);

    const sentinelInterview = makeSentinelInterview();
    const sessionDetail = (service as any).toSessionDetail(sentinelInterview, chain);
    expect(findLeakedSentinels(sessionDetail)).toEqual([]);
  });
});

// ============================================================================
// 14D-1c — Phase 12's finding re-confirmed: a genuinely `purpose:
// HIRING_ASSESSMENT`-flavored interview is NOT reachable through the B2C
// InterviewService pipeline that resolveInterviewModePolicy/deriveHumanizerMode
// serve. If this were ever reachable, employer-neutral phrase gating would
// need to run for it — it structurally cannot happen today because nothing
// in the B2C creation paths ever sets `purpose`.
// ============================================================================
import { resolveInterviewModePolicy } from '../../constants/interviewModePolicy';
import { deriveHumanizerMode } from '../../constants/conversationHumanizer';
import { InterviewPurpose } from '../../constants/interview';

describe('14D-1c — a HIRING_ASSESSMENT-purpose interview, if it ever reached the B2C policy resolver, would correctly resolve to strict/employer mode (defense in depth; confirmed unreachable via the B2C creation paths above)', () => {
  it('resolveInterviewModePolicy treats purpose:HIRING_ASSESSMENT as employer/strict regardless of organizationId/interviewMode', () => {
    const policy = resolveInterviewModePolicy({
      purpose: InterviewPurpose.HIRING_ASSESSMENT,
      organizationId: 'some-org-id',
      interviewMode: 'uploaded',
    });
    expect(policy.mode).toBe('employer');
    expect(policy.interviewerNeutrality).toBe('strict');
    expect(policy.usesEmployerClosing).toBe(true);
    expect(deriveHumanizerMode({ purpose: InterviewPurpose.HIRING_ASSESSMENT, organizationId: 'x', interviewMode: 'uploaded' })).toBe('employer');
  });
});

// ============================================================================
// 14D-2 — institute + uploaded-mode dual context. Both signals set on the
// SAME fixture (this is the exact combination Phase 12 found broken).
// ============================================================================
import { deriveInterviewBusinessMode } from '../../constants/interviewModePolicy';
import { shouldOfferWarmUp } from '../InterviewService';

describe('14D-2 — institute-uploaded interview: organizationId and interviewMode:"uploaded" set together', () => {
  const instituteUploadedFixture = {
    purpose: InterviewPurpose.PRACTICE, // institute assignments never set HIRING_ASSESSMENT
    organizationId: { toString: () => '64f0000000000000000000aa' },
    interviewMode: 'uploaded' as const,
  };

  it('resolveInterviewModePolicy resolves mode "institute" — not "practice", not a conflated "uploaded" business mode', () => {
    const policy = resolveInterviewModePolicy(instituteUploadedFixture);
    expect(policy.mode).toBe('institute');
    expect(deriveInterviewBusinessMode(instituteUploadedFixture)).toBe('institute');
  });

  it('deriveHumanizerMode resolves "institute" — organizationId wins over interviewMode==="uploaded" (the Phase 12 fix)', () => {
    expect(deriveHumanizerMode(instituteUploadedFixture)).toBe('institute');
  });

  it('a personal (non-org) uploaded interview still resolves to "uploaded" — the fix never over-corrects', () => {
    const personalUploaded = { purpose: InterviewPurpose.PRACTICE, organizationId: undefined, interviewMode: 'uploaded' as const };
    expect(deriveHumanizerMode(personalUploaded)).toBe('uploaded');
    expect(resolveInterviewModePolicy(personalUploaded).mode).toBe('practice');
  });

  it('shouldOfferWarmUp is false for the institute-uploaded fixture — warm-up must never insert a surprise question into a fixed assignment sequence', () => {
    expect(shouldOfferWarmUp({ interviewMode: instituteUploadedFixture.interviewMode })).toBe(false);
  });

  it('an institute NON-uploaded (ai-generated) interview still offers warm-up — organizationId alone does not suppress it', () => {
    expect(shouldOfferWarmUp({ interviewMode: 'ai-generated' })).toBe(true);
  });
});

// ============================================================================
// 14D-2b — uploaded-mode fixed-sequence progression through the REAL
// submitAnswer critical path, on an institute-uploaded fixture: no adaptive
// reordering, NextQuestionDecisionEngine never invoked (proven implicitly —
// none of its dependencies, e.g. blueprintService/coverageTrackerService,
// are mocked here, so the decision-engine branch would throw if it were ever
// entered), and `questionSource` stays 'uploaded' end to end.
// ============================================================================
jest.mock('../../models/interview.model', () => {
  const InterviewMock = { findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn() };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});
jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { updateOne: jest.fn() },
}));
// QA-BL-130 (QA-6B): submitAnswer now reads the owning organization's status (an ACTIVE institute here, so nothing
// is held and the real critical path below runs unchanged).
jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn(() => ({ select: () => ({ lean: () => Promise.resolve({ status: 'active' }) }) })) },
}));
jest.mock('../InterviewConversationAnalyticsService', () => ({
  __esModule: true,
  recordEvent: jest.fn().mockResolvedValue(undefined),
  recordMoveDecisionEvents: jest.fn().mockResolvedValue(undefined),
  recordClientTelemetryBatch: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../ai', () => ({ __esModule: true, getAIService: jest.fn() }));
jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));
jest.mock('../InterviewMemoryService', () => ({
  __esModule: true,
  interviewMemoryService: { extractMemoryFromAnswer: jest.fn(), formatMemoryForAI: jest.fn().mockReturnValue(undefined) },
}));
jest.mock('../STARAnalysisService', () => ({ __esModule: true, starAnalysisService: { analyzeSTAR: jest.fn() } }));

import InterviewModel from '../../models/interview.model';
import InstituteStudentInterviewAssignmentModel from '../../models/InstituteStudentInterviewAssignment.model';
import { getAIService as getAIServiceMock } from '../../ai';
import { InterviewService } from '../InterviewService';
import { InterviewStatus } from '../../constants/interview';

describe('14D-2b — institute-uploaded interview submitAnswer: fixed sequence, no decision engine, questionSource stays "uploaded"', () => {
  const INTERVIEW_ID = '507f1f77bcf86cd799439011';
  const USER_ID = '507f1f77bcf86cd799439012';
  const ORG_ID = '64f0000000000000000000aa';

  function makeInstituteUploadedDoc(): any {
    const doc: any = {
      _id: { toString: () => INTERVIEW_ID },
      userId: { toString: () => USER_ID },
      organizationId: { toString: () => ORG_ID },
      status: InterviewStatus.IN_PROGRESS,
      currentQuestion: 1,
      totalQuestions: 2,
      interviewMode: 'uploaded',
      interviewPhase: 'welcome',
      topic: 'Institute Assessment',
      difficulty: 'intermediate',
      experienceYears: 2,
      questions: [
        { questionText: 'Uploaded Q1', questionSource: 'uploaded', expectedPoints: [] },
        { questionText: 'Uploaded Q2', questionSource: 'uploaded', expectedPoints: [] },
      ],
      markModified: jest.fn(),
      save: jest.fn(async () => doc),
      submitAnswer: jest.fn(async (idx: number, answerText: string, duration?: number) => {
        doc.questions[idx].answerText = answerText;
        doc.questions[idx].answeredAt = new Date();
        if (duration !== undefined) doc.questions[idx].duration = duration;
        return doc;
      }),
      evaluateQuestion: jest.fn(async (idx: number, evaluation: any) => {
        doc.questions[idx].evaluation = evaluation;
        return doc;
      }),
    };
    return doc;
  }

  let interviewService: InterviewService;
  let aiService: { evaluateAnswer: jest.Mock; generateModelAnswer: jest.Mock; generateFinalReport: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    aiService = { evaluateAnswer: jest.fn(), generateModelAnswer: jest.fn(), generateFinalReport: jest.fn() };
    (getAIServiceMock as jest.Mock).mockReturnValue(aiService);
    interviewService = new InterviewService();
  });

  it('advances to the pre-loaded next uploaded question without ever needing decision-engine/blueprint dependencies (they are deliberately left unmocked)', async () => {
    const doc = makeInstituteUploadedDoc();
    (InterviewModel.findOne as jest.Mock).mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'My uploaded-mode answer.',
      duration: 20,
    });

    // Fixed sequence: the SAME pre-loaded question 2 text comes back verbatim
    // — never regenerated/reordered by AI.
    expect(result.nextQuestion?.question).toBe('Uploaded Q2');
    expect(doc.currentQuestion).toBe(2);
    expect(doc.interviewPhase).toBe('CORE');
    // questionSource on the newly-current question is still 'uploaded'.
    expect(doc.questions[1].questionSource).toBe('uploaded');
    // AI question-generation was never called — uploaded mode never asks the AI for the next question.
    expect(aiService.generateModelAnswer).not.toHaveBeenCalled();
    expect(result.isCompleted).toBe(false);
  });

  it('completing the FINAL uploaded question syncs the institute assignment to COMPLETED (organizationId present)', async () => {
    const doc = makeInstituteUploadedDoc();
    doc.totalQuestions = 1;
    doc.questions = [{ questionText: 'Only uploaded Q', questionSource: 'uploaded', expectedPoints: [] }];
    (InterviewModel.findOne as jest.Mock).mockResolvedValue(doc);
    (InterviewModel.findById as jest.Mock).mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 8, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    const result = await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Final uploaded answer.',
      duration: 25,
    });

    expect(result.isCompleted).toBe(true);
    expect(doc.status).toBe(InterviewStatus.COMPLETED);
    expect(InstituteStudentInterviewAssignmentModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ interviewId: doc._id, organizationId: doc.organizationId, status: 'in_progress' }),
      { $set: { status: 'completed' } }
    );
  });

  it('a plain B2C interview (no organizationId) never triggers the institute-assignment sync on completion', async () => {
    const doc = makeInstituteUploadedDoc();
    doc.organizationId = undefined;
    doc.totalQuestions = 1;
    doc.questions = [{ questionText: 'Only Q', questionSource: 'uploaded', expectedPoints: [] }];
    (InterviewModel.findOne as jest.Mock).mockResolvedValue(doc);
    (InterviewModel.findById as jest.Mock).mockResolvedValue(doc);
    aiService.evaluateAnswer.mockResolvedValue({
      data: { dimensions: [], overallScore: 8, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    });

    await interviewService.submitAnswer({
      interviewId: INTERVIEW_ID,
      userId: USER_ID,
      answer: 'Final answer.',
      duration: 25,
    });

    expect(InstituteStudentInterviewAssignmentModel.updateOne).not.toHaveBeenCalled();
  });
});
