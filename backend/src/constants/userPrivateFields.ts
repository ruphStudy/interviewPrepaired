/**
 * User fields that are internal security state and must never be serialized into an API response (QA-BL-041).
 * Applied by the User schema's toJSON transform and, explicitly, wherever a user is serialized by hand.
 * Kept outside user.model.ts so code under test can import it while the model module is mocked.
 */
export const USER_PRIVATE_FIELDS = [
  'password',
  'emailVerificationTokenHash',
  'emailVerificationCodeHash',
  'emailVerificationCodeAttempts',
  'resetPasswordToken',
  'resetPasswordExpire',
  'resetPasswordEmailHash',
  'failedLoginAttempts',
  'loginLockedUntil',
  'tokensInvalidBefore',
] as const;
