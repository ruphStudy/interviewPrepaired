/**
 * Phase 6 (6D) — getInterviewReport's lazy legacy/stuck-recovery re-enqueue
 * for STAR analysis: a finished (COMPLETED/EVALUATED) interview can only
 * ever be missing STAR analysis on a question if the deferred-enrichment
 * job was never enqueued (a transient enqueue failure, or an interview
 * answered before Phase 6 shipped) or hasn't run yet. This is the ONLY
 * recovery needed for STAR — modelAnswer already self-heals via
 * getInterviewReport's pre-existing resolveExpectedAnswer backfill loop
 * (unchanged, not re-tested here).
 */

jest.mock('../../models/interview.model', () => {
  const InterviewMock = {
    findOne: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  return { __esModule: true, Interview: InterviewMock, default: InterviewMock };
});

jest.mock('../../ai', () => ({
  __esModule: true,
  getAIService: jest.fn(),
}));

jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));

import Interview from '../../models/interview.model';
import { getAIService } from '../../ai';
import { operationalJobService } from '../OperationalJobService';
import { InterviewStatus } from '../../constants/interview';
import { OperationalJobType } from '../../constants/operationalJob';
import { InterviewService } from '../InterviewService';

const mockFindOne = Interview.findOne as jest.Mock;
const mockFindById = Interview.findById as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockEnqueue = operationalJobService.enqueue as jest.Mock;

const INTERVIEW_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f1f77bcf86cd799439012';

function makeEvaluatedQuestion(overrides: Partial<any> = {}) {
  return {
    questionText: 'Tell me about a time you resolved a conflict.',
    answerText: 'I resolved it by...',
    expectedPoints: [],
    modelAnswer: 'A valid pre-generated model answer.', // avoids any AI call in resolveExpectedAnswer's backfill loop
    evaluation: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [] },
    ...overrides,
  };
}

function makeInterview(overrides: Partial<any> = {}): any {
  return {
    _id: { toString: () => INTERVIEW_ID },
    userId: { toString: () => USER_ID },
    status: InterviewStatus.EVALUATED,
    topic: 'Leadership',
    interviewStyle: 'behavioral',
    totalQuestions: 2,
    questions: [makeEvaluatedQuestion(), makeEvaluatedQuestion()],
    finalReport: { overallScore: 7, summary: 'Solid.', recommendations: [] },
    ...overrides,
  };
}

describe('InterviewService.getInterviewReport — Phase 6 (6D) STAR legacy re-enqueue', () => {
  let interviewService: InterviewService;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAIService.mockReturnValue({ generateModelAnswer: jest.fn() });
    mockFindById.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ aiUsage: undefined }) }) });
    mockEnqueue.mockResolvedValue({});
    interviewService = new InterviewService();
  });

  it('re-enqueues deferred enrichment only for evaluated questions still missing STAR analysis, on a finished behavioral interview', async () => {
    const doc = makeInterview({
      questions: [
        makeEvaluatedQuestion(), // missing starAnalysis -> should be re-enqueued
        makeEvaluatedQuestion({
          evaluation: {
            dimensions: [],
            overallScore: 7,
            strengths: [],
            weaknesses: [],
            suggestions: [],
            missingPoints: [],
            starAnalysis: { overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} },
          },
        }), // already has starAnalysis -> must NOT be re-enqueued
      ],
    });
    mockFindOne.mockResolvedValue(doc);

    await interviewService.getInterviewReport(INTERVIEW_ID, USER_ID);

    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        jobType: OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT,
        payload: { interviewId: INTERVIEW_ID, questionIndex: 0 },
        idempotencyKey: `deferred-enrichment:${INTERVIEW_ID}:0`,
      })
    );
  });

  it('never re-enqueues for a non-behavioral interview style — STAR legitimately never applies, so nothing is "stuck"', async () => {
    const doc = makeInterview({ interviewStyle: 'technical' });
    mockFindOne.mockResolvedValue(doc);

    await interviewService.getInterviewReport(INTERVIEW_ID, USER_ID);

    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('never re-enqueues for an interview still IN_PROGRESS — only a finished interview can be "stuck"', async () => {
    const doc = makeInterview({ status: InterviewStatus.IN_PROGRESS, finalReport: undefined });
    mockFindOne.mockResolvedValue(doc);

    await interviewService.getInterviewReport(INTERVIEW_ID, USER_ID);

    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it('is a no-op when every evaluated question already has STAR analysis (already fine, nothing to do)', async () => {
    const starAnalysis = { overallSTARScore: 8, hasCompleteSTAR: true, situation: {}, task: {}, action: {}, result: {} };
    const doc = makeInterview({
      questions: [
        makeEvaluatedQuestion({ evaluation: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [], starAnalysis } }),
        makeEvaluatedQuestion({ evaluation: { dimensions: [], overallScore: 7, strengths: [], weaknesses: [], suggestions: [], missingPoints: [], starAnalysis } }),
      ],
    });
    mockFindOne.mockResolvedValue(doc);

    await interviewService.getInterviewReport(INTERVIEW_ID, USER_ID);

    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});
