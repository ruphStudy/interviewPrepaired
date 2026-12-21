/**
 * PR-LIFECYCLE-1 §2 — `resetPassword` now distinguishes a brand-new
 * account's FIRST activation (Institute/Employer Trainer/Recruiter/
 * Student onboarding via UserIdentityService.createUserAwaitingActivation,
 * or Institute Student via AccountActivationService) from a genuine
 * password reset on an already-usable account, via the `pendingPasswordActivation`
 * flag — captured before it's cleared, returned as `wasFirstActivation`.
 * The security posture (revoke all sessions, require fresh login) is
 * IDENTICAL either way — only the response message/flag differs.
 * Category: NEW USER ACTIVATION [1-3,6-8], EXISTING USER [10].
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn() },
}));
jest.mock('../../services/AuthSessionService', () => ({
  __esModule: true,
  authSessionService: { revokeAllSessions: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/AuthSecurityEventService', () => ({
  __esModule: true,
  authSecurityEventService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import { User } from '../../models/user.model';
import { resetPassword } from '../auth.controller';

const mockFindOne = User.findOne as jest.Mock;

function makeReqRes(params: Record<string, string>, body: Record<string, unknown>) {
  const req: any = { params, body, headers: {} };
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  return { req, res };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('auth.controller.resetPassword — wasFirstActivation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[1/2/4] a brand-new account (pendingPasswordActivation=true) reports wasFirstActivation=true and a distinct activation message, and the flag is cleared unconditionally', async () => {
    const user: any = {
      _id: 'u1',
      pendingPasswordActivation: true,
      password: undefined,
      resetPasswordToken: 'hash',
      resetPasswordExpire: new Date(Date.now() + 60000),
      save: jest.fn().mockResolvedValue(undefined),
    };
    const selectMock = jest.fn().mockResolvedValue(user);
    mockFindOne.mockReturnValue({ select: selectMock });

    const { req, res } = makeReqRes({ token: 'raw-token' }, { password: 'newpassword1' });
    resetPassword(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.password).toBe('newpassword1');
    expect(user.pendingPasswordActivation).toBe(false);
    expect(user.save).toHaveBeenCalledTimes(1);

    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.data.wasFirstActivation).toBe(true);
    expect(jsonArg.message).toMatch(/account is now active/i);
  });

  it('[10] an already-usable account (pendingPasswordActivation=false, genuine reset) reports wasFirstActivation=false with the original message', async () => {
    const user: any = {
      _id: 'u2',
      pendingPasswordActivation: false,
      password: 'oldhash',
      resetPasswordToken: 'hash',
      resetPasswordExpire: new Date(Date.now() + 60000),
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });

    const { req, res } = makeReqRes({ token: 'raw-token' }, { password: 'newpassword1' });
    resetPassword(req, res, jest.fn());
    await flushMicrotasks();

    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.data.wasFirstActivation).toBe(false);
    expect(jsonArg.message).toBe('Password reset successfully. Please sign in with your new password.');
  });

  it('never returns the raw/hashed token, or the password, in the response payload', async () => {
    const user: any = {
      _id: 'u3',
      pendingPasswordActivation: true,
      password: undefined,
      resetPasswordToken: 'hash',
      resetPasswordExpire: new Date(Date.now() + 60000),
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });

    const { req, res } = makeReqRes({ token: 'raw-token' }, { password: 'newpassword1' });
    resetPassword(req, res, jest.fn());
    await flushMicrotasks();

    const jsonArg = res.json.mock.calls[0][0];
    expect(JSON.stringify(jsonArg)).not.toMatch(/newpassword1|raw-token/);
  });
});
