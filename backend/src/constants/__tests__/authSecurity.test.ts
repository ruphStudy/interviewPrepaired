import {
  shouldLockAccount,
  isLegacyPreVerificationUser,
  LOGIN_MAX_FAILED_ATTEMPTS,
  EMAIL_VERIFICATION_ROLLOUT_AT,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
} from '../authSecurity';

describe('shouldLockAccount (brute-force threshold)', () => {
  it('does not lock below the threshold', () => {
    for (let i = 0; i < LOGIN_MAX_FAILED_ATTEMPTS; i++) {
      expect(shouldLockAccount(i)).toBe(false);
    }
  });

  it('locks exactly at the threshold', () => {
    expect(shouldLockAccount(LOGIN_MAX_FAILED_ATTEMPTS)).toBe(true);
  });

  it('stays locked beyond the threshold', () => {
    expect(shouldLockAccount(LOGIN_MAX_FAILED_ATTEMPTS + 5)).toBe(true);
  });
});

describe('isLegacyPreVerificationUser (backward-compatibility backfill)', () => {
  it('treats an account created before the rollout as legacy', () => {
    const beforeRollout = new Date(EMAIL_VERIFICATION_ROLLOUT_AT.getTime() - 1000);
    expect(isLegacyPreVerificationUser(beforeRollout)).toBe(true);
  });

  it('treats an account created at/after the rollout as NOT legacy', () => {
    const atRollout = new Date(EMAIL_VERIFICATION_ROLLOUT_AT.getTime());
    const afterRollout = new Date(EMAIL_VERIFICATION_ROLLOUT_AT.getTime() + 1000);
    expect(isLegacyPreVerificationUser(atRollout)).toBe(false);
    expect(isLegacyPreVerificationUser(afterRollout)).toBe(false);
  });
});

describe('password policy bounds', () => {
  it('keeps a sane min/max relationship', () => {
    expect(PASSWORD_MIN_LENGTH).toBeGreaterThanOrEqual(8);
    expect(PASSWORD_MAX_LENGTH).toBeGreaterThan(PASSWORD_MIN_LENGTH);
  });
});
