import { Router } from 'express';
import { param } from 'express-validator';
import instituteStudentLinkInvitationController from '../controllers/InstituteStudentLinkInvitationController';
import { protect, requireVerifiedEmail } from '../middleware/auth';
import { validate } from '../middleware/validation';

/**
 * QA-6B student consent flow — the account holder's side. The preview is public (like an organization invitation's);
 * accepting and declining require a signed-in, active, verified account whose email is the invited one (checked by
 * the service). The raw token is the only identifier; it is never logged or stored.
 */
const router = Router();

const tokenValidation = [
  param('token').isString().trim().isLength({ min: 32, max: 128 }).matches(/^[a-f0-9]+$/).withMessage('Invalid invitation token'),
];

router.get('/:token', ...tokenValidation, validate, instituteStudentLinkInvitationController.preview);
router.post('/:token/accept', protect, requireVerifiedEmail, ...tokenValidation, validate, instituteStudentLinkInvitationController.accept);
router.post('/:token/decline', protect, requireVerifiedEmail, ...tokenValidation, validate, instituteStudentLinkInvitationController.decline);

export default router;
