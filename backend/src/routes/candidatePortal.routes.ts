import { Router } from 'express';
import { body, param, query } from 'express-validator';
import { protect, requireVerifiedEmail } from '../middleware/auth';
import { validate } from '../middleware/validation';
import candidatePortalController from '../controllers/CandidatePortalController';

const router = Router();

// QA-BL-001 (S1): candidate records are linked by email, so the caller must have proved they own their current
// email address. Unverified callers get 403 EMAIL_NOT_VERIFIED; CandidatePortalService also refuses independently.
router.use(protect, requireVerifiedEmail);

const CANDIDATE_PORTAL_STATUSES = ['invited', 'in_progress', 'completed', 'expired', 'closed'];

const listAssessmentsValidation = [
  query('organizationId').optional().isMongoId().withMessage('Invalid organization ID'),
  query('status').optional().isIn(CANDIDATE_PORTAL_STATUSES).withMessage('Invalid status'),
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

const historyValidation = [
  query('organizationId').optional().isMongoId().withMessage('Invalid organization ID'),
  query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100'),
];

const invitationIdValidation = [param('invitationId').isMongoId().withMessage('Invalid assessment ID')];

router.get('/dashboard', candidatePortalController.getDashboard);

router.get('/assessments', ...listAssessmentsValidation, validate, candidatePortalController.listAssessments);

router.get('/assessments/:invitationId', ...invitationIdValidation, validate, candidatePortalController.getAssessmentDetail);

router.get('/history', ...historyValidation, validate, candidatePortalController.getHistory);

// QA-BL-046/047 (QA-6B): a signed-in, verified candidate adds an assessment to their account by presenting the emailed
// invitation token (proof of the mailbox). Generic 409 CANDIDATE_LINK_REFUSED for every refusal.
const claimValidation = [body('token').isString().withMessage('token is required').bail().isLength({ min: 1, max: 256 }).withMessage('token is required')];
router.post('/links/claim', ...claimValidation, validate, candidatePortalController.claimLink);

export default router;
