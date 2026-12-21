/**
 * PR-EMAILVERIFY-2 — POST /auth/verify-email-code. Authenticated only (the
 * user is resolved from the session, never a request-body email), so there
 * is no email-enumeration surface. Category: CODE VERIFICATION [8-15],
 * SECURITY [21, no email enumeration].
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findById: jest.fn() },
}));
jest.mock('../../services/EmailVerificationService', () => ({
  __esModule: true,
  emailVerificationService: { verifyCode: jest.fn() },
}));

import { User } from '../../models/user.model';
import { emailVerificationService } from '../../services/EmailVerificationService';
import { verifyEmailCode } from '../auth.controller';

const mockFindById = User.findById as jest.Mock;
const mockVerifyCode = emailVerificationService.verifyCode as jest.Mock;

function makeReqRes(body: Record<string, unknown>, userId = 'user1') {
  const req: any = { body, user: { id: userId }, headers: {} };
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  return { req, res };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('auth.controller.verifyEmailCode', () => {
  beforeEach(() => jest.clearAllMocks());

  it('resolves the user from the authenticated session, not from the request body', async () => {
    const user = { _id: 'user1', email: 'jane@example.com' };
    mockFindById.mockResolvedValue(user);
    mockVerifyCode.mockResolvedValue('verified');

    const { req, res } = makeReqRes({ code: '123456' }, 'user1');
    await verifyEmailCode(req, res, jest.fn());
    await flushMicrotasks();

    expect(mockFindById).toHaveBeenCalledWith('user1');
    expect(mockVerifyCode).toHaveBeenCalledWith(user, '123456');
  });

  it('returns a success response on verified, without echoing the submitted code', async () => {
    const user = { _id: 'user1', email: 'jane@example.com' };
    mockFindById.mockResolvedValue(user);
    mockVerifyCode.mockResolvedValue('verified');

    const { req, res } = makeReqRes({ code: '123456' });
    await verifyEmailCode(req, res, jest.fn());
    await flushMicrotasks();

    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.data.status).toBe('verified');
    expect(JSON.stringify(jsonArg)).not.toMatch(/123456/);
  });

  it('returns already_verified safely rather than an error when the account is already verified', async () => {
    const user = { _id: 'user1', email: 'jane@example.com' };
    mockFindById.mockResolvedValue(user);
    mockVerifyCode.mockResolvedValue('already_verified');

    const { req, res } = makeReqRes({ code: '123456' });
    await verifyEmailCode(req, res, jest.fn());
    await flushMicrotasks();

    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.data.status).toBe('already_verified');
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('propagates a 404 when the session user no longer exists', async () => {
    mockFindById.mockResolvedValue(null);
    const { req, res } = makeReqRes({ code: '123456' });
    const next = jest.fn();
    verifyEmailCode(req, res, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 404 });
  });
});
