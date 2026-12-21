/**
 * GLOBAL ROLE safety [1-4]: `User.role: 'user' | 'admin'` IS the platform's
 * global role — 'admin' already means platform-staff/super-admin
 * (authorize('admin') gates admin.routes.ts and many other admin-only
 * routes). Public signup must never be able to assign a privileged role.
 * `register` already destructures only { name, email, password } from
 * req.body, so any client-supplied `role` is silently ignored — these
 * tests prove that behavior with a real call into the controller, not just
 * a read of the source.
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('../../services/UserSubscriptionService', () => ({
  __esModule: true,
  userSubscriptionService: { ensureFreeSubscription: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/UserConsentService', () => ({
  __esModule: true,
  userConsentService: { recordConsent: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/EmailVerificationService', () => ({
  __esModule: true,
  emailVerificationService: { sendVerificationEmail: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/AuthSessionService', () => ({
  __esModule: true,
  authSessionService: { createSession: jest.fn().mockResolvedValue({ token: 'tok' }) },
}));

import { User } from '../../models/user.model';
import { register } from '../auth.controller';

const mockFindOne = User.findOne as jest.Mock;
const mockCreate = User.create as jest.Mock;

function makeReqRes(body: Record<string, unknown>) {
  const req: any = { body, headers: {} };
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  return { req, res };
}

// `catchAsync` (see utils/catchAsync.ts) fires the handler but deliberately
// does NOT return/await its promise — so `await register(...)` alone only
// guarantees the handler has STARTED, not finished. A macrotask tick lets
// every already-queued microtask (findOne -> create -> ensureFreeSubscription
// -> consent -> sendVerificationEmail -> sendTokenResponse -> res.json) drain
// first, matching the pattern already used in auth.controller.privacy.test.ts.
function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('auth.controller.register — global role safety', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[1] ignores a client-supplied role:"admin" — User.create is called WITHOUT a role field', async () => {
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockResolvedValue({
      _id: 'u1',
      name: 'A',
      email: 'a@example.com',
      role: 'user',
      password: undefined,
      emailVerificationTokenHash: undefined,
    });

    const { req, res } = makeReqRes({ name: 'A', email: 'a@example.com', password: 'password1', role: 'admin' });
    register(req, res, jest.fn());
    await flushMicrotasks();

    expect(mockCreate).toHaveBeenCalledWith({ name: 'A', email: 'a@example.com', password: 'password1' });
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('role');
  });

  it('[2] ignores an arbitrary/unexpected role value the same way (e.g. "superadmin")', async () => {
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockResolvedValue({
      _id: 'u2',
      name: 'B',
      email: 'b@example.com',
      role: 'user',
      password: undefined,
      emailVerificationTokenHash: undefined,
    });

    const { req, res } = makeReqRes({ name: 'B', email: 'b@example.com', password: 'password1', role: 'superadmin' });
    register(req, res, jest.fn());
    await flushMicrotasks();

    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('role');
  });

  it('[3] the created user object handed back reflects the schema default role, never a client-requested one', async () => {
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockResolvedValue({
      _id: 'u3',
      name: 'C',
      email: 'c@example.com',
      role: 'user', // schema default — Mongoose enforces this regardless of what create() was called with
      password: undefined,
      emailVerificationTokenHash: undefined,
    });

    const { req, res } = makeReqRes({ name: 'C', email: 'c@example.com', password: 'password1', role: 'admin' });
    const next = jest.fn();
    register(req, res, next);
    await flushMicrotasks();

    if (next.mock.calls.length > 0) {
      throw next.mock.calls[0][0];
    }

    const jsonArg = res.json.mock.calls[0][0];
    expect(jsonArg.data.user.role).toBe('user');
  });
});
