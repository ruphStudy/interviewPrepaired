import { Router } from 'express';
import { body, param } from 'express-validator';
import { createRateLimitHandler } from '../middleware/rateLimitHandler';
import { createRateLimiter } from '../middleware/rateLimitStore';
import {
  requestExport,
  listExports,
  getExport,
  deleteAccount,
  getConsent,
  getPolicyConfig,
} from '../controllers/privacy.controller';
import { protect } from '../middleware/auth';
import { validate } from '../middleware/validation';

const router = Router();

const requestIdValidation = [param('requestId').isMongoId().withMessage('Invalid export request ID')];

const deleteAccountValidation = [
  body('confirmation').equals('DELETE').withMessage('Type DELETE to confirm account deletion'),
  body('currentPassword').notEmpty().withMessage('Current password is required'),
];

// Focused abuse protection — account deletion is a highly sensitive,
// re-auth-gated mutation.
const deleteAccountLimiter = createRateLimiter(
  {
    windowMs: 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: createRateLimitHandler({ limiter: 'deleteAccount', message: 'Too many account deletion attempts.' }),
  },
  { name: 'deleteAccount', failureMode: 'closed' }
);

// Sensitive (builds a full personal-data export): if the shared store is down, still limited per instance (QA-6C2).
const exportRequestLimiter = createRateLimiter(
  {
    windowMs: 60 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    handler: createRateLimitHandler({ limiter: 'exportRequest', message: 'Too many data export requests.' }),
  },
  { name: 'exportRequest', failureMode: 'fallback' }
);

// Fully public — used by the registration page and privacy settings page
// to render Terms/Privacy Policy links without leaking anything sensitive.
router.get('/policy-config', getPolicyConfig);

router.use(protect);

router.post('/export', exportRequestLimiter, requestExport);
router.get('/export', listExports);
router.get('/export/:requestId', ...requestIdValidation, validate, getExport);

router.get('/consent', getConsent);

router.post('/delete-account', deleteAccountLimiter, ...deleteAccountValidation, validate, deleteAccount);

export default router;
