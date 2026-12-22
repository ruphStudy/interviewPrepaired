/**
 * PR-EMAILVERIFY-2 §18 — email-change safety. Found during this phase's
 * inspection: both auth.controller.updateProfile (PUT /auth/profile) and
 * user.controller.updateUser (PUT /users/:id) allowed changing `email`
 * with ZERO reset of `isVerified`, letting a verified account switch to a
 * never-verified new address while keeping `isVerified: true`. Neither is
 * currently wired from any frontend UI (ProfilePage shows email read-only),
 * but both remain reachable backend endpoints, so both are fixed here.
 * Category: EMAIL CHANGE [28-29].
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  // `exists` backs the QA-BL-004 email-in-use pre-check; null = the new address is free.
  User: { findById: jest.fn(), exists: jest.fn().mockResolvedValue(null) },
}));
jest.mock('../../services/EmailVerificationService', () => ({
  __esModule: true,
  emailVerificationService: { sendVerificationEmail: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../services/AccountDeletionService', () => ({
  __esModule: true,
  accountDeletionService: { requestDeletionByAdmin: jest.fn() },
}));

import { User } from '../../models/user.model';
import { emailVerificationService } from '../../services/EmailVerificationService';
import { updateProfile } from '../auth.controller';
import { updateUser } from '../user.controller';

const mockFindById = User.findById as jest.Mock;
const mockSendVerificationEmail = emailVerificationService.sendVerificationEmail as jest.Mock;

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'user1',
    name: 'Jane',
    email: 'jane@old.example.com',
    role: 'user',
    isVerified: true,
    emailVerifiedAt: new Date('2026-01-01'),
    emailVerificationTokenHash: 'oldhash',
    emailVerificationExpire: new Date(Date.now() + 60_000),
    emailVerificationCodeHash: 'oldcodehash',
    emailVerificationCodeExpire: new Date(Date.now() + 60_000),
    emailVerificationCodeAttempts: 2,
    password: undefined,
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('[28] auth.controller.updateProfile — email change resets verification', () => {
  beforeEach(() => jest.clearAllMocks());

  it('changing to a new email resets isVerified and sends a fresh challenge to the new address', async () => {
    const user = makeUser();
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'user1' }, body: { email: 'jane@new.example.com' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateProfile(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.email).toBe('jane@new.example.com');
    expect(user.isVerified).toBe(false);
    expect(user.emailVerifiedAt).toBeUndefined();
    expect(user.emailVerificationTokenHash).toBeUndefined();
    expect(user.emailVerificationCodeHash).toBeUndefined();
    expect(user.emailVerificationCodeAttempts).toBe(0);
    expect(mockSendVerificationEmail).toHaveBeenCalledWith(user);
  });

  it('not changing the email (same value, case/whitespace-insensitive) leaves verification state untouched', async () => {
    const user = makeUser();
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'user1' }, body: { email: '  Jane@Old.Example.com  ' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateProfile(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.isVerified).toBe(true);
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it('updating other fields without an email in the payload never touches verification state', async () => {
    const user = makeUser();
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'user1' }, body: { name: 'New Name' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateProfile(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.name).toBe('New Name');
    expect(user.isVerified).toBe(true);
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });

  it('never leaks the freshly-generated verification code/token hash in the response payload (sendVerificationEmail mutates the in-memory doc)', async () => {
    const user = makeUser();
    mockSendVerificationEmail.mockImplementation(async (u: any) => {
      u.emailVerificationTokenHash = 'freshly-set-token-hash';
      u.emailVerificationCodeHash = 'freshly-set-code-hash';
    });
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'user1' }, body: { email: 'jane@new.example.com' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateProfile(req, res, jest.fn());
    await flushMicrotasks();

    const jsonArg = res.json.mock.calls[0][0];
    expect(JSON.stringify(jsonArg)).not.toMatch(/freshly-set-(token|code)-hash/);
  });
});

describe('[29] user.controller.updateUser — email change resets verification (self and admin paths)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('self-update: changing email resets isVerified and triggers a new verification email', async () => {
    const user = makeUser();
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'user1', role: 'user' }, params: { id: 'user1' }, body: { email: 'jane@new.example.com' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateUser(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.email).toBe('jane@new.example.com');
    expect(user.isVerified).toBe(false);
    expect(user.emailVerificationCodeHash).toBeUndefined();
    expect(mockSendVerificationEmail).toHaveBeenCalledWith(user);
  });

  it('admin-update path: changing another user\'s email also resets isVerified', async () => {
    const user = makeUser();
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'admin1', role: 'admin' }, params: { id: 'user1' }, body: { email: 'jane@new.example.com' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateUser(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.email).toBe('jane@new.example.com');
    expect(user.isVerified).toBe(false);
    expect(mockSendVerificationEmail).toHaveBeenCalledWith(user);
  });

  it('no email in the payload leaves verification state untouched', async () => {
    const user = makeUser();
    mockFindById.mockResolvedValue(user);

    const req: any = { user: { id: 'user1', role: 'user' }, params: { id: 'user1' }, body: { name: 'New Name' } };
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    updateUser(req, res, jest.fn());
    await flushMicrotasks();

    expect(user.isVerified).toBe(true);
    expect(mockSendVerificationEmail).not.toHaveBeenCalled();
  });
});
