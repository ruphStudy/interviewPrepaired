import { Router } from 'express';
import {
  getUsers,
  getUser,
  updateUser,
  deleteUser,
  getUserStats,
} from '../controllers/user.controller';
import { query } from 'express-validator';
import { protect, authorize } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { INTERVIEW_SCOPE_VALUES } from '../constants/interviewReportGeneration';

const router = Router();

router.use(protect);

// QA-BL-082: the same paging rules as every other list endpoint — a negative page/limit or an unbounded limit is a 400.
router.get(
  '/',
  authorize('admin'),
  [
    query('page').optional().isInt({ min: 1 }).withMessage('Page must be a positive integer').toInt(),
    query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('Limit must be between 1 and 100').toInt(),
  ],
  validate,
  getUsers
);
// QA-BL-073 follow-up — personal practice statistics by default; `scope=all` is the explicit combined view.
router.get(
  '/stats',
  [
    query('scope')
      .optional()
      .custom((value) => typeof value === 'string' && (INTERVIEW_SCOPE_VALUES as readonly string[]).includes(value))
      .withMessage(`scope must be one of: ${INTERVIEW_SCOPE_VALUES.join(', ')}`),
  ],
  validate,
  getUserStats
);
router.get('/:id', getUser);
router.put('/:id', updateUser);
router.delete('/:id', authorize('admin'), deleteUser);

export default router;
