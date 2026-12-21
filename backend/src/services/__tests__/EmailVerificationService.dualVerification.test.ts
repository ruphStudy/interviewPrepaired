/**
 * PR-EMAILVERIFY-2 — dual email verification (secure link + 6-digit code).
 * Both methods verify the SAME challenge; the 6-digit code is generated via
 * Node's built-in `crypto.randomInt`, never `Math.random` or a third-party
 * OTP library, and only its SHA-256 hash is ever persisted.
 * Categories: GENERATION[1-4], REGISTRATION[5-7], CODE VERIFICATION[8-15],
 * LINK+CODE INTERACTION[16-20], EXISTING VERIFICATION[21-22], SECURITY[23-27].
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), findById: jest.fn(), updateMany: jest.fn() },
}));
jest.mock('../TransactionalEmailService', () => ({
  __esModule: true,
  transactionalEmailService: { sendTransactionalEmail: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../AuthSecurityEventService', () => ({
  __esModule: true,
  authSecurityEventService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import crypto from 'crypto';
import { User } from '../../models/user.model';
import { transactionalEmailService } from '../TransactionalEmailService';
import { authSecurityEventService } from '../AuthSecurityEventService';
import { emailVerificationService } from '../EmailVerificationService';
import { EMAIL_VERIFICATION_CODE_MAX_ATTEMPTS } from '../../constants/authSecurity';

const mockFindOne = User.findOne as jest.Mock;
const mockFindById = User.findById as jest.Mock;
const mockSendEmail = transactionalEmailService.sendTransactionalEmail as jest.Mock;
const mockAuditRecord = authSecurityEventService.record as jest.Mock;

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'user1' },
    email: 'jane@example.com',
    name: 'Jane',
    isVerified: false,
    emailVerifiedAt: undefined as Date | undefined,
    emailVerificationTokenHash: undefined,
    emailVerificationExpire: undefined,
    emailVerificationSentAt: undefined,
    emailVerificationCodeHash: undefined,
    emailVerificationCodeExpire: undefined,
    emailVerificationCodeAttempts: 0,
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('[GENERATION 1-4] 6-digit code generation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[1] uses Node crypto.randomInt, never Math.random', async () => {
    const randomIntSpy = jest.spyOn(crypto, 'randomInt');
    const mathRandomSpy = jest.spyOn(Math, 'random');
    const user = makeUser();

    await emailVerificationService.sendVerificationEmail(user as any);

    expect(randomIntSpy).toHaveBeenCalledWith(0, 1_000_000);
    expect(mathRandomSpy).not.toHaveBeenCalled();
    randomIntSpy.mockRestore();
    mathRandomSpy.mockRestore();
  });

  it('[2] stores only a SHA-256 hash of the code, never the raw value', async () => {
    const user = makeUser();
    await emailVerificationService.sendVerificationEmail(user as any);

    expect(user.emailVerificationCodeHash).toBeDefined();
    expect(user.emailVerificationCodeHash).toHaveLength(64); // sha256 hex digest length
    expect(user.emailVerificationCodeHash).not.toMatch(/^\d{6}$/);
  });

  it('[3] leading-zero codes are preserved as 6-character strings', async () => {
    jest.spyOn(crypto, 'randomInt').mockReturnValue(42 as any);
    const user = makeUser();
    await emailVerificationService.sendVerificationEmail(user as any);

    const emailCall = mockSendEmail.mock.calls[0][0];
    expect(emailCall.text).toMatch(/000042/);
    jest.restoreAllMocks();
  });

  it('[4] the raw code is never logged, returned, or stored in plaintext anywhere on the user document', async () => {
    jest.spyOn(crypto, 'randomInt').mockReturnValue(123456 as any);
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const user = makeUser();

    await emailVerificationService.sendVerificationEmail(user as any);

    const serializedUser = JSON.stringify(user, (key, value) => (key === 'save' ? undefined : value));
    expect(serializedUser).not.toMatch(/123456/);
    expect(consoleSpy.mock.calls.flat().join(' ')).not.toMatch(/123456/);
    expect(consoleLogSpy.mock.calls.flat().join(' ')).not.toMatch(/123456/);
    jest.restoreAllMocks();
  });
});

describe('[REGISTRATION 5-7] sendVerificationEmail generates both link + code as ONE challenge', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[5] generates and stores both the link-token hash and the code hash in the same call', async () => {
    const user = makeUser();
    await emailVerificationService.sendVerificationEmail(user as any);

    expect(user.emailVerificationTokenHash).toBeDefined();
    expect(user.emailVerificationExpire).toBeInstanceOf(Date);
    expect(user.emailVerificationCodeHash).toBeDefined();
    expect(user.emailVerificationCodeExpire).toBeInstanceOf(Date);
    expect(user.emailVerificationCodeAttempts).toBe(0);
  });

  it('[6] sends exactly ONE email containing both the link and the code — never two separate sends', async () => {
    const user = makeUser();
    await emailVerificationService.sendVerificationEmail(user as any);

    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    const emailCall = mockSendEmail.mock.calls[0][0];
    expect(emailCall.html).toMatch(/Verify Email/);
    expect(emailCall.text).toMatch(/verification code/i);
  });

  it('[7] resets emailVerificationCodeAttempts to 0 on every new challenge (registration or resend)', async () => {
    const user = makeUser({ emailVerificationCodeAttempts: 4 });
    await emailVerificationService.sendVerificationEmail(user as any);
    expect(user.emailVerificationCodeAttempts).toBe(0);
  });
});

describe('[CODE VERIFICATION 8-15] verifyCode', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[8] correct code verifies the account', async () => {
    jest.spyOn(crypto, 'randomInt').mockReturnValue(555555 as any);
    const sessionUser = makeUser();
    await emailVerificationService.sendVerificationEmail(sessionUser as any);
    const codeHash = sessionUser.emailVerificationCodeHash;

    const dbUser = makeUser({
      emailVerificationCodeHash: codeHash,
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    const outcome = await emailVerificationService.verifyCode(sessionUser as any, '555555');

    expect(outcome).toBe('verified');
    expect(dbUser.isVerified).toBe(true);
    expect(dbUser.emailVerifiedAt).toBeInstanceOf(Date);
    jest.restoreAllMocks();
  });

  it('[9] wrong code increments the attempt counter and throws an invalid-code error', async () => {
    const dbUser = makeUser({
      emailVerificationCodeHash: crypto.createHash('sha256').update('111111').digest('hex'),
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
      emailVerificationCodeAttempts: 0,
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await expect(emailVerificationService.verifyCode(dbUser as any, '999999')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_INVALID',
    });
    expect(dbUser.emailVerificationCodeAttempts).toBe(1);
    expect(dbUser.isVerified).toBe(false);
  });

  it('[10] expired code is rejected server-side', async () => {
    const dbUser = makeUser({
      emailVerificationCodeHash: crypto.createHash('sha256').update('111111').digest('hex'),
      emailVerificationCodeExpire: new Date(Date.now() - 1000),
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await expect(emailVerificationService.verifyCode(dbUser as any, '111111')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_EXPIRED',
    });
  });

  it('[11] no pending code (never requested, or already consumed) is rejected as invalid', async () => {
    const dbUser = makeUser();
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await expect(emailVerificationService.verifyCode(dbUser as any, '123456')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_INVALID',
    });
  });

  it('[12] malformed input (letters) is rejected before any DB lookup', async () => {
    const dbUser = makeUser();
    await expect(emailVerificationService.verifyCode(dbUser as any, 'abcdef')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_INVALID',
    });
    expect(mockFindById).not.toHaveBeenCalled();
  });

  it('[13] malformed input (wrong length / whitespace-only) is rejected before any DB lookup', async () => {
    const dbUser = makeUser();
    await expect(emailVerificationService.verifyCode(dbUser as any, '12345')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_INVALID',
    });
    await expect(emailVerificationService.verifyCode(dbUser as any, '      ')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_INVALID',
    });
    expect(mockFindById).not.toHaveBeenCalled();
  });

  it('[14] attempt limit is enforced — after the max, further attempts are rejected without incrementing further', async () => {
    const dbUser = makeUser({
      emailVerificationCodeHash: crypto.createHash('sha256').update('111111').digest('hex'),
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
      emailVerificationCodeAttempts: EMAIL_VERIFICATION_CODE_MAX_ATTEMPTS,
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await expect(emailVerificationService.verifyCode(dbUser as any, '999999')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_LOCKED',
    });
    expect(dbUser.emailVerificationCodeAttempts).toBe(EMAIL_VERIFICATION_CODE_MAX_ATTEMPTS);
    expect(dbUser.save).not.toHaveBeenCalled();
  });

  it('[15] success is idempotent — an already-verified account short-circuits to already_verified without any hash lookup', async () => {
    const sessionUser = makeUser({ isVerified: true });
    const outcome = await emailVerificationService.verifyCode(sessionUser as any, '123456');
    expect(outcome).toBe('already_verified');
    expect(mockFindById).not.toHaveBeenCalled();
  });
});

describe('[LINK+CODE INTERACTION 16-20]', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[16] verifying via LINK clears the sibling code fields so the code can no longer verify anything', async () => {
    const dbUser = makeUser({
      emailVerificationTokenHash: 'tokenhash',
      emailVerificationExpire: new Date(Date.now() + 60_000),
      emailVerificationCodeHash: 'codehash',
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
      emailVerificationCodeAttempts: 2,
    });
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    const outcome = await emailVerificationService.verifyToken('raw-token');

    expect(outcome).toBe('verified');
    expect(dbUser.emailVerificationCodeHash).toBeUndefined();
    expect(dbUser.emailVerificationCodeExpire).toBeUndefined();
    expect(dbUser.emailVerificationCodeAttempts).toBe(0);
  });

  it('[17] verifying via CODE does NOT clear the link token hash — but the link safely becomes a no-op via isVerified', async () => {
    const dbUser = makeUser({
      emailVerificationTokenHash: 'tokenhash-still-present',
      emailVerificationCodeHash: crypto.createHash('sha256').update('111111').digest('hex'),
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await emailVerificationService.verifyCode(dbUser as any, '111111');

    expect(dbUser.isVerified).toBe(true);
    expect(dbUser.emailVerificationTokenHash).toBe('tokenhash-still-present');
    expect(dbUser.emailVerificationCodeHash).toBeUndefined();

    // The stale link is still found by hash — and since isVerified is now
    // true, verifyToken safely resolves to already_verified rather than
    // "invalid" (the hash was never cleared out from under it).
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });
    const linkOutcome = await emailVerificationService.verifyToken('raw-token');
    expect(linkOutcome).toBe('already_verified');
  });

  it('[18] code entered AFTER link already verified returns already_verified, not an error', async () => {
    const sessionUser = makeUser({ isVerified: true });
    const outcome = await emailVerificationService.verifyCode(sessionUser as any, '123456');
    expect(outcome).toBe('already_verified');
  });

  it('[19] link clicked AFTER code already verified returns already_verified, not an error', async () => {
    const dbUser = makeUser({ isVerified: true, emailVerificationTokenHash: 'still-there' });
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });
    const outcome = await emailVerificationService.verifyToken('raw-token');
    expect(outcome).toBe('already_verified');
  });

  it('[20] resend regenerates BOTH a new token and a new code, invalidating the old ones (old code no longer matches)', async () => {
    const user = makeUser();
    await emailVerificationService.sendVerificationEmail(user as any);
    const firstCodeHash = user.emailVerificationCodeHash;
    const firstTokenHash = user.emailVerificationTokenHash;
    // Past the resend cooldown window, so this resend isn't itself suppressed.
    (user as any).emailVerificationSentAt = new Date(Date.now() - 10 * 60 * 1000);

    await emailVerificationService.resendVerification(user as any);

    expect(user.emailVerificationCodeHash).not.toBe(firstCodeHash);
    expect(user.emailVerificationTokenHash).not.toBe(firstTokenHash);
    expect(user.emailVerificationCodeAttempts).toBe(0);
  });
});

describe('[EXISTING VERIFICATION 21-22] link verification continues to work unchanged', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[21] an unknown token hash is rejected as invalid', async () => {
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(null) });
    await expect(emailVerificationService.verifyToken('bad-token')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_INVALID',
    });
  });

  it('[22] an expired link is rejected as expired', async () => {
    const dbUser = makeUser({
      emailVerificationTokenHash: 'tokenhash',
      emailVerificationExpire: new Date(Date.now() - 1000),
    });
    mockFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });
    await expect(emailVerificationService.verifyToken('raw-token')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_EXPIRED',
    });
  });
});

describe('[SECURITY 23-27]', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[23] records email_verification_code_success on a correct code', async () => {
    const dbUser = makeUser({
      emailVerificationCodeHash: crypto.createHash('sha256').update('111111').digest('hex'),
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await emailVerificationService.verifyCode(dbUser as any, '111111');

    expect(mockAuditRecord).toHaveBeenCalledWith('email_verification_code_success', expect.objectContaining({ userId: dbUser._id }));
  });

  it('[24] records email_verification_code_failure on a wrong code, without logging the raw code', async () => {
    const dbUser = makeUser({
      emailVerificationCodeHash: crypto.createHash('sha256').update('111111').digest('hex'),
      emailVerificationCodeExpire: new Date(Date.now() + 60_000),
    });
    mockFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(dbUser) });

    await expect(emailVerificationService.verifyCode(dbUser as any, '222222')).rejects.toBeTruthy();

    expect(mockAuditRecord).toHaveBeenCalledWith('email_verification_code_failure', expect.objectContaining({ userId: dbUser._id }));
    const recordedMetadata = mockAuditRecord.mock.calls.find((c) => c[0] === 'email_verification_code_failure')?.[1];
    expect(JSON.stringify(recordedMetadata)).not.toMatch(/222222/);
  });

  it('[25] never persists the raw code anywhere reachable from the User document after a successful challenge', async () => {
    jest.spyOn(crypto, 'randomInt').mockReturnValue(777777 as any);
    const user = makeUser();
    await emailVerificationService.sendVerificationEmail(user as any);
    expect(JSON.stringify(user)).not.toMatch(/777777/);
    jest.restoreAllMocks();
  });

  it('[26] a code of the wrong length (7 digits) is rejected as malformed, not compared', async () => {
    const dbUser = makeUser();
    await expect(emailVerificationService.verifyCode(dbUser as any, '1234567')).rejects.toMatchObject({
      code: 'EMAIL_VERIFICATION_CODE_INVALID',
    });
    expect(mockFindById).not.toHaveBeenCalled();
  });

  it('[27] verifyCode never accepts or requires an email in its arguments — resolved entirely from the passed-in authenticated user', async () => {
    // Structural assertion: the method signature takes (user, rawCode) only.
    expect(emailVerificationService.verifyCode.length).toBe(2);
  });
});
