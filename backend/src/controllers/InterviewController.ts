import { Request, Response, NextFunction } from 'express';
import { InterviewService, buildWarmUpPrompt, shouldOfferWarmUp } from '../services/InterviewService';
import { InterviewAnswerOrchestratorService } from '../services/InterviewAnswerOrchestratorService';
import { PDFService } from '../services/PDFService';
import { questionFileParserService } from '../services/QuestionFileParserService';
import { ApiError, InsufficientCreditsError } from '../utils/ApiError';
import { successResponse } from '../utils/ApiResponse';
import { catchAsync } from '../utils/catchAsync';
import { interviewCreditService } from '../services/InterviewCreditService';
import { recordEvent, recordClientTelemetryBatch } from '../services/InterviewConversationAnalyticsService';
import { resolveInterviewModePolicy, resolveInterviewPersonality } from '../constants/interviewModePolicy';
import { DEFAULT_INTERVIEW_SCOPE, InterviewScope } from '../constants/interviewReportGeneration';
import {
  getConversationSettingsForInterview,
  getConversationSettingsForOwnedInterview,
} from '../services/InterviewConversationSettingsService';
import { interviewAudioService } from '../services/InterviewAudioService';

/** QA-BL-073 follow-up — the route validator already rejected unknown values (400). */
const scopeOf = (req: Request): InterviewScope =>
  req.query.scope === 'all' ? 'all' : DEFAULT_INTERVIEW_SCOPE;

interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    name: string;
    role: string;
  };
  file?: Express.Multer.File;
}

export class InterviewController {
  private interviewService: InterviewService;
  private answerOrchestrator: InterviewAnswerOrchestratorService;
  private pdfService: PDFService;

  constructor() {
    this.interviewService = new InterviewService();
    this.answerOrchestrator = new InterviewAnswerOrchestratorService(this.interviewService);
    this.pdfService = new PDFService();
  }

  public startInterview = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');

    const {
      topic,
      difficulty,
      experienceYears,
      totalQuestions,
      interviewStyle,
      experienceLevel,
      interviewMode,
      questions,
      questionSetId,
      shuffleQuestions,
      interviewLanguage,
      personality,
    } = req.body;

    const isUploadedMode = interviewMode === 'uploaded';
    if (!isUploadedMode && (!topic || !difficulty || experienceYears === undefined || experienceYears === null)) {
      throw new ApiError(400, 'Missing required fields: topic, difficulty, experienceYears');
    }

    let interview;
    try {
      interview = await this.interviewService.startInterview({
        userId,
        topic,
        difficulty,
        experienceYears,
        // QA-BL-063: the 5-question default applies to AI-generated interviews
        // only. In uploaded mode an omitted totalQuestions is the client's
        // "use all questions" choice, which the service resolves to the full
        // uploaded/saved set — defaulting it here made that unreachable.
        totalQuestions: isUploadedMode
          ? totalQuestions === undefined || totalQuestions === null || totalQuestions === ''
            ? undefined
            : Number(totalQuestions)
          : totalQuestions || 5,
        interviewStyle,
        experienceLevel,
        interviewMode: isUploadedMode ? 'uploaded' : undefined,
        uploadedQuestions: isUploadedMode ? questions : undefined,
        questionSetId: isUploadedMode ? questionSetId : undefined,
        shuffleQuestions: shuffleQuestions === true,
        interviewLanguage,
        personality,
      });
    } catch (error) {
      if (error instanceof InsufficientCreditsError) {
        res.status(402).json({
          success: false,
          code: error.code,
          message: error.message,
          balance: error.balance,
        });
        return;
      }
      throw error;
    }

    const currentQuestionObj = interview.questions[interview.currentQuestion - 1];
    if (!currentQuestionObj) {
      throw new ApiError(500, 'Interview started without an active question');
    }

    const creditsRemaining = await interviewCreditService.getBalance(userId);
    // Interview Experience 2.0 — additive.
    const conversationSettings = await getConversationSettingsForInterview(interview);

    // Phase 11 (11A) — deterministic, template-based (never AI-generated)
    // warm-up prompt, absent for uploaded-mode interviews (skip straight
    // from WELCOME to the fixed uploaded sequence, per the master design's
    // own explicit instruction).
    const warmUpPrompt = shouldOfferWarmUp(interview) ? buildWarmUpPrompt(interview) : undefined;

    // Phase 13 (13A) — recorded strictly AFTER the interview is already
    // durably created above; a genuinely once-per-interview lifecycle event
    // (a fresh POST /start always creates a NEW interview document, so
    // there is no meaningful "retry" that could double-fire this for the
    // SAME interviewId — the model's own partial-unique index is defense
    // in depth regardless). Never emitted for uploaded-mode interviews,
    // which never receive a warmUpPrompt at all — no false/empty pair.
    if (warmUpPrompt) {
      await recordEvent({
        interviewId: interview._id.toString(),
        eventType: 'WARM_UP_PRESENTED',
        mode: resolveInterviewModePolicy(interview).mode,
        phase: interview.interviewPhase,
        personality: resolveInterviewPersonality(interview),
      });
    }

    res.status(201).json(
      successResponse('Interview started successfully', {
        interview: {
          id: String(interview._id),
          topic: interview.topic,
          difficulty: interview.difficulty,
          experienceLevel: interview.experienceLevel,
          interviewStyle: interview.interviewStyle,
          status: interview.status,
          currentQuestion: {
            questionText: currentQuestionObj.questionText,
            questionNumber: interview.currentQuestion,
          },
          totalQuestions: interview.totalQuestions,
          createdAt: interview.createdAt,
          interviewLanguage: interview.interviewLanguage,
          // Phase 11 — additive/optional. `interviewPhase` mirrors the
          // server-authoritative label persisted on the interview
          // (`WELCOME` for every freshly-started interview); `presentation`
          // is the welcome greeting attached to this very first question
          // (absent only on a genuine humanizer failure — see
          // ConversationHumanizerService — same fallback contract as
          // submitAnswer's own `presentation` field below).
          interviewPhase: interview.interviewPhase,
          presentation: currentQuestionObj.presentation,
          warmUpPrompt,
          conversationSettings,
        },
        creditsRemaining,
      })
    );
  });

  /**
   * Retry-safe answer endpoint. New clients send the displayed questionNumber,
   * allowing an identical retry after a timeout/response-loss to replay or
   * recover the exact persisted question rather than applying the old answer
   * to whatever question the server has already advanced to.
   */
  public submitAnswer = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');

    const { interviewId, answer, duration, questionNumber, detectedConcepts } = req.body;
    if (!interviewId || !answer) throw new ApiError(400, 'Missing required fields: interviewId, answer');

    // Additive/optional (Phase 2, 2C) — safely ignored/defaulted if absent,
    // for backward compatibility with older frontend builds that never send it.
    const partialConcepts: string[] | undefined = Array.isArray(detectedConcepts)
      ? detectedConcepts.filter((c: unknown): c is string => typeof c === 'string').slice(0, 50)
      : undefined;

    const result = await this.answerOrchestrator.submitAnswer({
      interviewId,
      userId,
      answer,
      duration: duration || 0,
      questionNumber,
      partialConcepts,
    });

    res.status(200).json(
      successResponse('Answer submitted successfully', {
        interview: {
          id: String(result.interview._id),
          currentQuestion: result.interview.currentQuestion,
          totalQuestions: result.interview.totalQuestions,
          status: result.interview.status,
          isCompleted: result.isCompleted,
          // Phase 11 — additive, optional; absent on legacy interviews.
          interviewPhase: result.interview.interviewPhase,
        },
        evaluation: result.evaluation,
        nextQuestion: result.nextQuestion,
        // Phase 8 — additive, optional; absent for uploaded/legacy/failure
        // cases (see ConversationHumanizerService).
        // The frontend already falls back to speaking `nextQuestion.question`
        // plain (Phase 7's pre-Phase-8 behavior) whenever this is absent.
        presentation: result.presentation,
        // QA-BL-130 — additive: the answer is saved, but results are pending until the organization is reactivated.
        ...(result.evaluationHeld ? { evaluationHeld: true } : {}),
      })
    );
  });

  /**
   * Phase 11 (11A) — the optional warm-up exchange's answer. Deliberately a
   * SEPARATE endpoint from `submitAnswer`: see InterviewService.
   * submitWarmUpAnswer's own doc comment for the full non-negotiable list of
   * things this must never do (append to questions[]/consume credit/call
   * evaluateAnswer/run the decision engine).
   */
  public submitWarmUpAnswer = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    if (!id) throw new ApiError(400, 'Interview ID is required');

    const { answer, duration } = req.body;
    if (!answer || typeof answer !== 'string') throw new ApiError(400, 'Missing required field: answer');

    const result = await this.interviewService.submitWarmUpAnswer({
      interviewId: id,
      userId,
      answer,
      duration: typeof duration === 'number' ? duration : undefined,
    });

    res.status(200).json(successResponse('Warm-up answer recorded', { alreadyAnswered: result.alreadyAnswered }));
  });

  /**
   * Phase 13 (13B) — the ONE endpoint the frontend's batched client
   * telemetry (latency/TTS/avatar outcomes) reports to. Fail-open by
   * construction (`recordClientTelemetryBatch` never throws) and always
   * responds success regardless of what was actually recorded — the
   * frontend caller treats this as fire-and-forget and never blocks the
   * interview UI on it either way (see useClientTelemetry.ts).
   */
  public submitClientTelemetry = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    if (!id) throw new ApiError(400, 'Interview ID is required');

    const events = Array.isArray(req.body?.events) ? req.body.events : [];
    await recordClientTelemetryBatch({ interviewId: id, userId, events });

    res.status(202).json(successResponse('Telemetry accepted', { accepted: true }));
  });

  public getSession = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    if (!id) throw new ApiError(400, 'Interview ID is required');

    const session = await this.interviewService.getInterviewSession({ interviewId: id, userId });
    // Interview Experience 2.0 — additive. The session lookup above already enforced ownership (404 otherwise).
    const conversationSettings = session.resumable
      ? await getConversationSettingsForOwnedInterview(id, userId)
      : undefined;
    res.status(200).json(
      successResponse('Interview session retrieved successfully', {
        ...session,
        ...(conversationSettings ? { conversationSettings } : {}),
      })
    );
  });

  /**
   * Interview Experience 2.0 — POST /interview/:id/audio. Owner only, active interview only; the
   * text is resolved server-side from the stored question or PHRASE_LIBRARY (never from the body).
   * Provider/storage/budget problems answer 200 with `source: 'browser_fallback'` and a reason.
   */
  public getInterviewAudio = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    const { segment, language } = req.body;
    const audio = await interviewAudioService.resolveForInterview({
      interviewId: id,
      userId,
      segment:
        segment.kind === 'question'
          ? { kind: 'question', questionIndex: Number(segment.questionIndex) }
          : { kind: 'phrase', phraseId: String(segment.phraseId) },
      language: typeof language === 'string' ? language : undefined,
    });
    res.status(200).json(successResponse('Interviewer audio resolved', audio));
  });

  public getReport = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    if (!id) throw new ApiError(400, 'Interview ID is required');

    const report = await this.interviewService.getInterviewReport(id, userId);
    res.status(200).json(successResponse('Interview report retrieved successfully', { report }));
  });

  public getHistory = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');

    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const topic = req.query.topic as string;
    const difficulty = req.query.difficulty as string;
    const status = req.query.status as string;
    const scope = scopeOf(req);

    const history = await this.interviewService.getInterviewHistory({
      userId,
      page,
      limit,
      scope,
      filters: { topic, difficulty, status },
    });

    res.status(200).json(successResponse('Interview history retrieved successfully', history, { scope }));
  });

  public deleteInterview = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    if (!id) throw new ApiError(400, 'Interview ID is required');

    await this.interviewService.deleteInterview(id, userId);
    res.status(200).json(successResponse('Interview deleted successfully', null));
  });

  public exportPDF = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');
    const { id } = req.params;
    if (!id) throw new ApiError(400, 'Interview ID is required');

    const report = await this.interviewService.getInterviewReport(id, userId);
    const pdfBuffer = await this.pdfService.generateReportPDF(report);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=interview-report-${id}.pdf`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.send(pdfBuffer);
  });

  public getStats = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');

    const scope = scopeOf(req);
    const stats = await this.interviewService.getUserStats(userId, scope);
    res.status(200).json(successResponse('Statistics retrieved successfully', { stats }, { scope }));
  });

  public parseQuestionFile = catchAsync(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?.id;
    if (!userId) throw new ApiError(401, 'Authentication required');

    const file = req.file;
    if (!file) throw new ApiError(400, 'No file uploaded');

    const parsed = await questionFileParserService.parseFile(file.buffer, file.originalname);
    const questions = parsed.map((q) => ({
      questionText: q.questionText,
      referenceAnswer: q.referenceAnswer,
      hasAnswer: !!q.referenceAnswer,
    }));
    const questionsWithAnswers = questions.filter((q) => q.hasAnswer).length;

    res.status(200).json(
      successResponse('File parsed successfully', {
        questions,
        summary: {
          totalQuestions: questions.length,
          questionsWithAnswers,
          questionsWithoutAnswers: questions.length - questionsWithAnswers,
        },
      })
    );
  });
}

export default new InterviewController();
