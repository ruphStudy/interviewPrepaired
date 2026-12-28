import { Router } from 'express';
import multer from 'multer';
import interviewController from '../controllers/InterviewController';
import { protect, requireVerifiedEmail } from '../middleware/auth';
// QA-BL-005: per-user limits on AI-backed practice interview actions.
import { aiInterviewAnswerLimiter, aiInterviewStartLimiter, interviewAudioLimiter } from '../middleware/abuseRateLimits';
import { validate } from '../middleware/validation';
import { body, param, query } from 'express-validator';
import { SUPPORTED_LANGUAGE_CODES } from '../config/languages';
import { InterviewStyle } from '../services/OpenAIService';
import { InterviewStatus, MAX_UPLOADED_QUESTIONS } from '../constants/interview';
import { INTERVIEW_PERSONALITY_VALUES } from '../constants/interviewModePolicy';
import { ApiError } from '../utils/ApiError';
import { INTERVIEW_SCOPE_VALUES } from '../constants/interviewReportGeneration';

const AUDIO_BODY_KEYS = ['segment', 'language'];
const AUDIO_SEGMENT_KEYS: Record<string, string[]> = { question: ['kind', 'questionIndex'], phrase: ['kind', 'phraseId'] };

/**
 * Interview Experience 2.0 — interviewer audio. Only a segment REFERENCE is accepted (a stored question
 * index or a PHRASE_LIBRARY id); any other field (e.g. `text`) is refused, so the endpoint can never be
 * used to synthesize arbitrary text.
 */
const interviewAudioValidation = [
  body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Request body must be an object');
    const unknownKeys = Object.keys(value).filter((key) => !AUDIO_BODY_KEYS.includes(key));
    if (unknownKeys.length > 0) throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    return true;
  }),
  body('segment')
    .custom((segment) => {
      if (!segment || typeof segment !== 'object' || Array.isArray(segment)) throw new Error('segment must be an object');
      const allowed = AUDIO_SEGMENT_KEYS[segment.kind as string];
      if (!allowed) throw new Error("segment.kind must be 'question' or 'phrase'");
      const unknownKeys = Object.keys(segment).filter((key) => !allowed.includes(key));
      if (unknownKeys.length > 0) throw new Error(`Unknown segment field(s): ${unknownKeys.join(', ')}`);
      if (segment.kind === 'question') {
        if (!Number.isInteger(segment.questionIndex) || segment.questionIndex < 0 || segment.questionIndex >= MAX_UPLOADED_QUESTIONS) {
          throw new Error('segment.questionIndex must be a valid question index');
        }
      } else if (typeof segment.phraseId !== 'string' || !/^[a-z0-9_]{1,100}$/.test(segment.phraseId)) {
        throw new Error('segment.phraseId must be a valid phrase id');
      }
      return true;
    }),
  body('language')
    .optional()
    .isIn(SUPPORTED_LANGUAGE_CODES)
    .withMessage(`language must be one of: ${SUPPORTED_LANGUAGE_CODES.join(', ')}`),
];

const router = Router();

// QA-BL-064: extension AND declared MIME type are checked together (same
// convention as the resume / knowledge-document uploads). CSV is notoriously
// sent with varying MIME types by browsers/OSes, so its list is broader; the
// generic application/octet-stream fallback is tolerated for every type.
const QUESTION_FILE_TYPES: Record<string, string[]> = {
  '.txt': ['text/plain'],
  '.csv': ['text/csv', 'text/plain', 'application/csv', 'text/x-csv', 'text/comma-separated-values', 'application/vnd.ms-excel'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip'],
  '.pdf': ['application/pdf', 'application/x-pdf'],
};
const QUESTION_FILE_GENERIC_MIME_TYPES = ['application/octet-stream'];
const SUPPORTED_QUESTION_FILE_TYPES = Object.keys(QUESTION_FILE_TYPES).join(', ');

const questionFileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const dot = file.originalname.lastIndexOf('.');
    const ext = dot === -1 ? '' : file.originalname.slice(dot).toLowerCase();
    const mimeTypes = QUESTION_FILE_TYPES[ext];
    // A rejection is a client error: ApiError(400) — a plain Error fell
    // through the global error handler as a 500. Nothing is stored (memory
    // storage, and the file is never handed to the controller).
    if (!mimeTypes) {
      cb(new ApiError(400, `Unsupported file type${ext ? ` "${ext}"` : ''}. Supported types: ${SUPPORTED_QUESTION_FILE_TYPES}`));
      return;
    }
    const mime = (file.mimetype || '').toLowerCase();
    if (mime && !QUESTION_FILE_GENERIC_MIME_TYPES.includes(mime) && !mimeTypes.includes(mime)) {
      cb(new ApiError(400, `Unsupported file type: the file content type does not match its "${ext}" extension`));
      return;
    }
    cb(null, true);
  },
});

const isUploadedMode = (_value: unknown, { req }: { req: any }) => req.body.interviewMode !== 'uploaded';

const startInterviewValidation = [
  body('topic')
    .if(isUploadedMode)
    .notEmpty()
    .withMessage('Topic is required')
    .isString()
    .withMessage('Topic must be a string')
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Topic must be between 2 and 100 characters'),
  body('difficulty')
    .if(isUploadedMode)
    .notEmpty()
    .withMessage('Difficulty is required')
    .isIn(['beginner', 'intermediate', 'advanced', 'expert'])
    .withMessage('Invalid difficulty level'),
  body('experienceYears')
    .if(isUploadedMode)
    .notEmpty()
    .withMessage('Experience years is required')
    .isInt({ min: 0, max: 50 })
    .withMessage('Experience years must be between 0 and 50'),
  body('questions')
    .if((_value, { req }) => req.body.interviewMode === 'uploaded' && !req.body.questionSetId)
    .isArray({ min: 1 })
    .withMessage('At least 1 question is required when questionSetId is not provided'),
  body('questionSetId')
    .optional()
    .isMongoId()
    .withMessage('Invalid questionSetId')
    .custom((_value, { req }) => {
      if (req.body.interviewMode !== 'uploaded') throw new Error('questionSetId is only supported for uploaded interview mode');
      if (Array.isArray(req.body.questions) && req.body.questions.length > 0) {
        throw new Error('Provide either questions or questionSetId, not both');
      }
      return true;
    }),
  body('totalQuestions')
    .optional()
    .isInt({ min: 1 })
    .withMessage('Total questions must be a positive integer')
    .custom((value, { req }) => {
      const max = req.body.interviewMode === 'uploaded' ? MAX_UPLOADED_QUESTIONS : 10;
      if (Number(value) > max) throw new Error(`Total questions must be at most ${max}`);
      return true;
    }),
  body('shuffleQuestions').optional().isBoolean().withMessage('shuffleQuestions must be a boolean'),
  body('interviewLanguage')
    .optional()
    .isIn(SUPPORTED_LANGUAGE_CODES)
    .withMessage(`Interview language must be one of: ${SUPPORTED_LANGUAGE_CODES.join(', ')}`),
  body('interviewStyle')
    .optional()
    .isIn(Object.values(InterviewStyle))
    .withMessage(`Interview style must be one of: ${Object.values(InterviewStyle).join(', ')}`),
  // Phase 12B — optional. Absent resolves to 'PROFESSIONAL' server-side.
  body('personality')
    .optional()
    .isIn(INTERVIEW_PERSONALITY_VALUES)
    .withMessage(`Personality must be one of: ${INTERVIEW_PERSONALITY_VALUES.join(', ')}`),
];

const submitAnswerValidation = [
  body('interviewId')
    .notEmpty()
    .withMessage('Interview ID is required')
    .isMongoId()
    .withMessage('Invalid interview ID'),
  body('answer')
    .notEmpty()
    .withMessage('Answer is required')
    .isString()
    .withMessage('Answer must be a string')
    .isLength({ min: 3, max: 5000 })
    .withMessage('Answer must be between 3 and 5000 characters'),
  body('duration').optional().isInt({ min: 0 }).withMessage('Duration must be a positive number'),
  // New clients send the displayed question number so retries after a lost
  // response can be matched to the exact persisted question. Optional keeps
  // old clients/backward compatibility working through the existing path.
  body('questionNumber')
    .optional()
    .isInt({ min: 1, max: MAX_UPLOADED_QUESTIONS })
    .withMessage('Question number must be a valid positive integer'),
  // Phase 2 (2C) — canonical concept-registry keys detected client-side
  // while the candidate was still speaking. Optional/additive: absent for
  // any client build that predates this feature, safely ignored server-side.
  body('detectedConcepts')
    .optional()
    .isArray({ max: 50 })
    .withMessage('detectedConcepts must be an array'),
  body('detectedConcepts.*')
    .optional()
    .isString()
    .withMessage('Each detected concept must be a string'),
];

const mongoIdValidation = [
  param('id').notEmpty().withMessage('ID is required').isMongoId().withMessage('Invalid ID format'),
];

// Phase 11 (11A) — the optional warm-up exchange's answer. Deliberately a
// separate, smaller validation set from submitAnswerValidation (no
// questionNumber/detectedConcepts — this never touches questions[]).
const warmUpAnswerValidation = [
  body('answer')
    .notEmpty()
    .withMessage('Answer is required')
    .isString()
    .withMessage('Answer must be a string')
    .isLength({ min: 1, max: 5000 })
    .withMessage('Answer must be at most 5000 characters'),
  body('duration').optional().isInt({ min: 0 }).withMessage('Duration must be a positive number'),
];

// QA-BL-073 follow-up — personal practice interviews by default; `scope=all`
// is the explicit combined view that also includes institute-assigned attempts.
const scopeQueryValidation = query('scope')
  .optional()
  .custom((value) => typeof value === 'string' && (INTERVIEW_SCOPE_VALUES as readonly string[]).includes(value))
  .withMessage(`scope must be one of: ${INTERVIEW_SCOPE_VALUES.join(', ')}`);

const historyQueryValidation = [
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
  query('topic')
    .optional()
    .isIn([
      'Node.js',
      'Angular',
      'React',
      'MongoDB',
      'TypeScript',
      'System Design',
      'Team Lead',
      'Engineering Manager',
      'HR Interview',
    ])
    .withMessage('Invalid topic'),
  query('difficulty')
    .optional()
    .isIn(['beginner', 'intermediate', 'advanced', 'expert'])
    .withMessage('Invalid difficulty level'),
  query('status').optional().isIn(Object.values(InterviewStatus)).withMessage('Invalid status'),
  scopeQueryValidation,
];

router.post('/start', protect, aiInterviewStartLimiter, requireVerifiedEmail, ...startInterviewValidation, validate, interviewController.startInterview);

router.get('/:id/session', protect, ...mongoIdValidation, validate, interviewController.getSession);

router.post('/parse-question-file', protect, questionFileUpload.single('file'), interviewController.parseQuestionFile);

router.post('/answer', protect, aiInterviewAnswerLimiter, ...submitAnswerValidation, validate, interviewController.submitAnswer);

router.post('/:id/warmup-answer', protect, aiInterviewAnswerLimiter, ...mongoIdValidation, ...warmUpAnswerValidation, validate, interviewController.submitWarmUpAnswer);

// Phase 13 (13B) — bounded, best-effort client telemetry batch (latency/TTS/
// avatar outcomes only; never candidate answer/question content). Minimal
// validation only (array shape + bounded size) — deeper per-event
// validation/allowlisting happens in recordClientTelemetryBatch itself,
// which is fail-open by construction.
router.post(
  '/:id/client-telemetry',
  protect,
  ...mongoIdValidation,
  body('events').isArray({ max: 50 }).withMessage('events must be an array of at most 50 items'),
  validate,
  interviewController.submitClientTelemetry
);

router.post('/:id/audio', protect, interviewAudioLimiter, ...mongoIdValidation, ...interviewAudioValidation, validate, interviewController.getInterviewAudio);

router.get('/report/:id', protect, ...mongoIdValidation, validate, interviewController.getReport);

router.get('/report/:id/pdf', protect, ...mongoIdValidation, validate, interviewController.exportPDF);

router.get('/history', protect, ...historyQueryValidation, validate, interviewController.getHistory);

router.get('/stats', protect, scopeQueryValidation, validate, interviewController.getStats);

router.delete('/:id', protect, ...mongoIdValidation, validate, interviewController.deleteInterview);

export default router;
