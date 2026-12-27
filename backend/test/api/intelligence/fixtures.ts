/**
 * QA Phase 2 (group H) — fixtures for employer hiring-assessment interviews.
 *
 * A hiring-assessment Interview is normally the end of a long AI chain
 * (JD snapshot -> screening -> shortlist -> blueprint -> rubric -> invitation
 * -> materialized questions). The intelligence/scenario/proctoring/calendar
 * endpoints only READ that chain, so these fixtures persist each link
 * directly through the real Mongoose models (validators and unique indexes
 * apply) and create the Interview with the same fields
 * InterviewService.createEmployerHiringInterview sets. Nothing here mocks
 * a service under test.
 */
import crypto from 'crypto';
import { Types } from 'mongoose';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerInterviewBlueprint from '../../../src/models/EmployerInterviewBlueprint.model';
import EmployerInterviewCompetencyRubric from '../../../src/models/EmployerInterviewCompetencyRubric.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import Interview, { IInterview } from '../../../src/models/interview.model';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import {
  EmployerInterviewBlueprintStatus,
  EmployerInterviewBlueprintSectionCategory,
  EmployerInterviewBlueprintDifficulty,
} from '../../../src/constants/employerInterviewBlueprint';
import { EmployerJobCompetencyImportance } from '../../../src/constants/employerJobDescriptionCompetencies';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';
import { InterviewPurpose, InterviewStatus } from '../../../src/constants/interview';
import { createCandidate } from '../helpers/factories';
import { getOpenAIService } from '../../../src/services/OpenAIService';

export const COMPETENCIES = ['System Design', 'Communication', 'Debugging'] as const;

export interface HiringInterviewOptions {
  jobTitle?: string;
  status?: InterviewStatus;
  /** Number of materialized questions (default 3, one per competency, cycling). */
  questionCount?: number;
  /** When true every question carries an answer. */
  answered?: boolean;
  /** Leave the blueprint in a non-completed state. */
  blueprintStatus?: EmployerInterviewBlueprintStatus;
  /** Skip creating the rubric (interview still references a rubric id). */
  withoutRubric?: boolean;
  /** Create the interview without any blueprint/rubric linkage. */
  unlinked?: boolean;
  /** Mark the assessment evaluated (hiringEvaluationStatus completed + a per-question evaluation on every answered question). Implies nothing about `answered`. */
  evaluated?: boolean;
  /** Per-question hiring rubric score (1-5) used when `evaluated`; defaults to 3. */
  rubricScores?: number[];
}

export interface HiringInterviewFixture {
  interview: IInterview;
  interviewId: string;
  applicationId: string;
  jobId: string;
  candidateId: string;
  blueprintId: string;
  rubricId: string;
  invitationId: string;
}

const anchors = {
  score1: 'No evidence',
  score2: 'Limited evidence',
  score3: 'Adequate evidence',
  score4: 'Strong evidence',
  score5: 'Exceptional evidence',
};

export async function createHiringInterview(
  organization: IOrganization,
  createdBy: IOrganizationMember,
  options: HiringInterviewOptions = {}
): Promise<HiringInterviewFixture> {
  const candidate = await createCandidate(organization, createdBy);
  const job = await EmployerJob.create({
    organizationId: organization._id,
    title: options.jobTitle ?? 'QA Platform Engineer',
    createdByMembershipId: createdBy._id,
  });
  const application = await EmployerJobApplication.create({
    organizationId: organization._id,
    jobId: job._id,
    candidateId: candidate._id,
    status: EmployerJobApplicationStatus.INTERVIEW,
    appliedAt: new Date(),
    createdByMembershipId: createdBy._id,
  });

  const sectionIds = ['section-1', 'section-2'];
  const blueprint = await EmployerInterviewBlueprint.create({
    organizationId: organization._id,
    applicationId: application._id,
    jobId: job._id,
    candidateId: candidate._id,
    shortlistDecisionId: new Types.ObjectId(),
    jdSnapshotId: new Types.ObjectId(),
    screeningId: new Types.ObjectId(),
    screeningScoreId: new Types.ObjectId(),
    status: options.blueprintStatus ?? EmployerInterviewBlueprintStatus.COMPLETED,
    blueprint: {
      title: 'QA blueprint',
      estimatedDurationMinutes: 45,
      focusAreas: [],
      avoidAreas: [],
      sections: sectionIds.map((id, i) => ({
        id,
        title: `Section ${i + 1}`,
        objective: 'Assess observable evidence',
        order: i + 1,
        durationMinutes: 20,
        category: EmployerInterviewBlueprintSectionCategory.TECHNICAL,
        competencies: i === 0 ? [COMPETENCIES[0], COMPETENCIES[2]] : [COMPETENCIES[1]],
        skills: ['Node.js'],
        questionPlan: [
          { intent: 'Explain a design decision', difficulty: EmployerInterviewBlueprintDifficulty.MEDIUM, evidenceExpected: [], followUpFocus: [] },
        ],
      })),
      metadata: { totalSections: 2, totalPlannedQuestions: 2, sourceCompetencyCount: 3, sourceSkillCount: 1 },
    },
    createdByMembershipId: createdBy._id,
  });

  let rubricId = new Types.ObjectId();
  if (!options.withoutRubric) {
    const rubric = await EmployerInterviewCompetencyRubric.create({
      organizationId: organization._id,
      applicationId: application._id,
      jobId: job._id,
      candidateId: candidate._id,
      blueprintId: blueprint._id,
      screeningId: blueprint.screeningId,
      jdSnapshotId: blueprint.jdSnapshotId,
      rubric: {
        competencies: COMPETENCIES.map((name, i) => ({
          competencyName: name,
          jdWeight: 30,
          importance: i === 0 ? EmployerJobCompetencyImportance.CRITICAL : EmployerJobCompetencyImportance.HIGH,
          sectionIds: i === 1 ? ['section-2'] : ['section-1'],
          plannedIntentCount: 1,
          evidenceSignals: ['Concrete example'],
          scoringAnchors: anchors,
        })),
        coverage: {
          totalCompetencies: 3,
          coveredCompetencies: 3,
          uncoveredCompetencies: [],
          criticalCovered: 1,
          criticalTotal: 1,
          highCovered: 2,
          highTotal: 2,
          coveragePercent: 100,
        },
        calculationVersion: 'qa-fixture',
      },
      createdByMembershipId: createdBy._id,
    });
    rubricId = rubric._id as Types.ObjectId;
  }

  const invitation = await EmployerInterviewInvitation.create({
    organizationId: organization._id,
    applicationId: application._id,
    jobId: job._id,
    candidateId: candidate._id,
    blueprintId: blueprint._id,
    rubricId,
    status: EmployerInterviewInvitationStatus.ACTIVE,
    tokenHash: crypto.randomBytes(32).toString('hex'),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    invitedEmail: candidate.email,
    createdByMembershipId: createdBy._id,
    sentAt: new Date(),
  });

  const count = options.questionCount ?? 3;
  const questions = Array.from({ length: count }, (_, i) => ({
    questionText: `QA hiring question number ${i + 1}: describe your approach in detail.`,
    questionType: 'technical',
    questionSource: 'ai',
    difficulty: 'medium',
    blueprintSectionId: i % 3 === 1 ? 'section-2' : 'section-1',
    competencyNames: [COMPETENCIES[i % 3]],
    skillNames: ['Node.js'],
    evaluationIntent: 'Assess observable evidence',
    evidenceExpected: ['Concrete example'],
    followUpFocus: ['Trade-offs'],
    ...(options.answered
      ? { answerText: `QA answer ${i + 1}: I used a queue with retries and measured latency before and after.`, answeredAt: new Date() }
      : {}),
    ...(options.evaluated && options.answered
      ? {
          evaluation: {
            overallScore: 6,
            hiringRubricScore: options.rubricScores?.[i] ?? 3,
            hiringCompetencyScores: [{ competencyName: COMPETENCIES[i % 3], score: options.rubricScores?.[i] ?? 3, evidence: ['Mentions retries'], missingEvidence: [] }],
            strengths: ['Concrete example'],
            weaknesses: [],
            hiringEvidenceSummary: 'Observable evidence of a structured approach.',
          },
        }
      : {}),
  }));

  const interview = await Interview.create({
    organizationId: organization._id,
    purpose: InterviewPurpose.HIRING_ASSESSMENT,
    ...(options.unlinked
      ? {}
      : {
          employerJobId: job._id,
          employerCandidateId: candidate._id,
          employerApplicationId: application._id,
          employerInvitationId: invitation._id,
          employerBlueprintId: blueprint._id,
          employerRubricId: rubricId,
        }),
    questionMaterializationStatus: 'completed',
    topic: job.title,
    roleName: job.title,
    difficulty: 'intermediate',
    experienceYears: 0,
    totalQuestions: count,
    status: options.status ?? InterviewStatus.IN_PROGRESS,
    ...(options.evaluated ? { hiringEvaluationStatus: 'completed' } : {}),
    currentQuestion: 1,
    questions: questions as unknown as IInterview['questions'],
    interviewMode: 'ai-generated',
  });

  return {
    interview,
    interviewId: interview._id.toString(),
    applicationId: application._id.toString(),
    jobId: job._id.toString(),
    candidateId: candidate._id.toString(),
    blueprintId: blueprint._id.toString(),
    rubricId: rubricId.toString(),
    invitationId: invitation._id.toString(),
  };
}

/** A plain B2C practice interview owned by nobody in particular, but carrying an organizationId — must never be reachable through hiring routes. */
export async function createPracticeInterviewInOrg(organization: IOrganization, userId: Types.ObjectId): Promise<IInterview> {
  return Interview.create({
    userId,
    organizationId: organization._id,
    topic: 'QA practice topic',
    difficulty: 'intermediate',
    experienceYears: 1,
    totalQuestions: 1,
    status: InterviewStatus.CREATED,
    currentQuestion: 1,
    questions: [],
    interviewMode: 'ai-generated',
  });
}

/**
 * Provider-boundary stub for ONE chat completion: spies on the OpenAI SDK
 * client held by the real OpenAIService singleton (the exact object that
 * would otherwise call the network) and resolves the next call with the
 * given JSON content. Calls after that fall through to the run-wide local
 * mock, which answers JSON mode with `{"mock":true}`.
 */
interface ChatCreateHolder {
  create: (...args: unknown[]) => Promise<unknown>;
}
function chatCompletions(): ChatCreateHolder {
  const service = getOpenAIService() as unknown as { client: { chat: { completions: ChatCreateHolder } } };
  return service.client.chat.completions;
}

export function aiRepliesOnceWith(payload: unknown): jest.SpyInstance {
  const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return jest.spyOn(chatCompletions(), 'create').mockResolvedValueOnce({
    id: 'chatcmpl-qa-stub',
    object: 'chat.completion',
    created: 1767225600,
    model: 'gpt-4o-mini',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop', logprobs: null }],
    usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
  });
}

/** Provider outage for ONE call (network-level error from the SDK). */
export function aiFailsOnce(message = 'Connection error.'): jest.SpyInstance {
  return jest.spyOn(chatCompletions(), 'create').mockRejectedValueOnce(new Error(message));
}
