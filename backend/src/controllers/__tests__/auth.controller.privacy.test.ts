/**
 * Focused tests for the account-deletion guards added to auth.controller
 * (PR-PRIVACY-3/5): a deleted account must be rejected on login with the
 * EXACT same generic response as a nonexistent account.
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn() },
}));
jest.mock('../../services/AuthSessionService', () => ({
  __esModule: true,
  authSessionService: { createSession: jest.fn(), revokeAllSessions: jest.fn() },
}));
jest.mock('../../services/AuthSecurityEventService', () => ({
  __esModule: true,
  authSecurityEventService: { record: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/UserSubscriptionService', () => ({
  __esModule: true,
  userSubscriptionService: { ensureFreeSubscription: jest.fn() },
}));
jest.mock('../../services/EmailVerificationService', () => ({
  __esModule: true,
  emailVerificationService: { sendVerificationEmail: jest.fn(), verifyToken: jest.fn(), resendVerification: jest.fn() },
}));
jest.mock('../../services/TransactionalEmailService', () => ({
  __esModule: true,
  transactionalEmailService: { sendTransactionalEmail: jest.fn() },
}));
jest.mock('../../services/UserConsentService', () => ({
  __esModule: true,
  userConsentService: { recordConsent: jest.fn() },
}));

import { User } from '../../models/user.model';
import { authSecurityEventService } from '../../services/AuthSecurityEventService';
import { login } from '../auth.controller';

const mockFindOne = User.findOne as jest.Mock;
const mockRecord = authSecurityEventService.record as jest.Mock;

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('auth.controller.login — deleted account handling', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects a deleted account with the exact same generic message/code as a nonexistent account', async () => {
    const req: any = { body: { email: 'deleted@example.com', password: 'whatever123' }, headers: {} };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    mockFindOne.mockReturnValue({
      select: jest.fn().mockResolvedValue({ isDeleted: true, _id: { toString: () => 'user-a' } }),
    });

    login(req, res, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledTimes(1);
    const error = next.mock.calls[0][0];
    expect(error.statusCode).toBe(401);
    expect(error.message).toBe('Invalid credentials');
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(mockRecord).toHaveBeenCalledWith('login_failure', expect.objectContaining({ metadata: { reason: 'unknown_account' } }));
  });

  it('produces byte-for-byte the same error for a genuinely nonexistent account', async () => {
    const req: any = { body: { email: 'nobody@example.com', password: 'whatever123' }, headers: {} };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();

    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(null) });

    login(req, res, next);
    await flushMicrotasks();

    const error = next.mock.calls[0][0];
    expect(error.statusCode).toBe(401);
    expect(error.message).toBe('Invalid credentials');
    expect(error.code).toBe('INVALID_CREDENTIALS');
  });
});
