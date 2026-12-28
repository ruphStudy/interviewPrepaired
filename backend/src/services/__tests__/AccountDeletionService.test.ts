/**
 * Unit tests for AccountDeletionService (PR-PRIVACY-3/5). Covers: the
 * synchronous request handler revokes every session and flips
 * `isDeleted`, and the async job-handler cleanup step is idempotent when
 * run twice.
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  // countDocuments: the QA-BL-055 admin guard (0 = target is not an active admin);
  // updateOne: the QA-BL-104 single-deletion claim (modifiedCount 1 = this request owns it).
  User: { findById: jest.fn(), countDocuments: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('../../models/interview.model', () => ({
  __esModule: true,
  Interview: { deleteMany: jest.fn() },
}));
jest.mock('../../models/EmailSuppression.model', () => ({
  __esModule: true,
  EmailSuppression: { updateOne: jest.fn() },
}));
jest.mock('../../models/PrivacyActionAudit.model', () => ({
  __esModule: true,
  PrivacyActionAudit: { create: jest.fn(), updateOne: jest.fn() },
}));
// QA-BL-301: the sole-owner check reads the caller's organizations — none here.
jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { find: jest.fn(() => ({ select: () => ({ sort: () => ({ lean: () => Promise.resolve([]) }) }) })) },
}));
jest.mock('../AuthSessionService', () => ({
  __esModule: true,
  authSessionService: { revokeAllSessions: jest.fn() },
}));
// AccountDeletionService dynamic-imports OperationalJobService to enqueue
// the async cleanup job — mocked here so requestDeletion's synchronous
// steps never touch the real (unconnected-in-test) OperationalJob model.
jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue(undefined) },
}));
// QA-6B (QA-BL-046/047): deletion also removes candidate-record links; that step is covered by the API tests
// (test/api/portal/qa6bCandidateIdentityLinking.api.test.ts) and mocked here so no unconnected model is touched.
jest.mock('../CandidateIdentityLinkService', () => ({
  __esModule: true,
  candidateIdentityLinkService: { unlinkAllForUser: jest.fn().mockResolvedValue(0) },
}));
jest.mock('../InterviewAudioService', () => ({
  __esModule: true,
  interviewAudioService: { unlinkUsageForUser: jest.fn().mockResolvedValue(0) },
}));

import { User } from '../../models/user.model';
import { Interview } from '../../models/interview.model';
import { EmailSuppression } from '../../models/EmailSuppression.model';
import { PrivacyActionAudit } from '../../models/PrivacyActionAudit.model';
import { authSessionService } from '../AuthSessionService';
import { operationalJobService } from '../OperationalJobService';
import { accountDeletionService } from '../AccountDeletionService';
import { interviewAudioService } from '../InterviewAudioService';
import * as fs from 'fs';

const mockUserFindById = User.findById as jest.Mock;
const mockRevokeAllSessions = authSessionService.revokeAllSessions as jest.Mock;
const mockInterviewDeleteMany = Interview.deleteMany as jest.Mock;
const mockEmailSuppressionUpdateOne = EmailSuppression.updateOne as jest.Mock;
const mockAuditUpdateOne = PrivacyActionAudit.updateOne as jest.Mock;

function makeSelectableUser(overrides: Partial<Record<string, any>> = {}) {
  const user: any = {
    _id: { toString: () => 'user-a' },
    email: 'jane@example.com',
    isDeleted: false,
    isActive: true,
    comparePassword: jest.fn().mockResolvedValue(true),
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return user;
}

describe('AccountDeletionService.requestDeletion', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (User.countDocuments as jest.Mock).mockResolvedValue(0);
    (User.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
  });

  it('revokes every session and flips isDeleted/isActive on success', async () => {
    const user = makeSelectableUser();
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });
    mockRevokeAllSessions.mockResolvedValue(undefined);

    const result = await accountDeletionService.requestDeletion('user-a', 'correct-password');

    expect(result).toEqual({ status: 'processing' });
    expect(mockRevokeAllSessions).toHaveBeenCalledWith('user-a', 'account_deletion');
    expect(user.isDeleted).toBe(true);
    expect(user.isActive).toBe(false);
    expect(user.deletedAt).toBeInstanceOf(Date);
    expect(user.email).toMatch(/^deleted\.user-a@deleted\.invalid$/);
    expect(user.name).toBe('Deleted User');
    expect(user.save).toHaveBeenCalled();
    expect(operationalJobService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'account-deletion:user-a' })
    );
  });

  it('rejects with PRIVACY_REAUTH_REQUIRED on a wrong password and never touches the account', async () => {
    const user = makeSelectableUser({ comparePassword: jest.fn().mockResolvedValue(false) });
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });

    await expect(accountDeletionService.requestDeletion('user-a', 'wrong-password')).rejects.toMatchObject({
      statusCode: 401,
      code: 'PRIVACY_REAUTH_REQUIRED',
    });
    expect(mockRevokeAllSessions).not.toHaveBeenCalled();
    expect(user.isDeleted).toBe(false);
  });

  it('is idempotent for an already-deleted account — no re-auth, no re-revocation', async () => {
    const user = makeSelectableUser({ isDeleted: true });
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });

    const result = await accountDeletionService.requestDeletion('user-a', 'irrelevant');

    expect(result).toEqual({ status: 'processing' });
    expect(mockRevokeAllSessions).not.toHaveBeenCalled();
  });
});

describe('AccountDeletionService.requestDeletionByAdmin', () => {
  const mockAuditCreate = PrivacyActionAudit.create as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    (User.countDocuments as jest.Mock).mockResolvedValue(0);
    (User.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
  });

  it('rejects an admin attempting to delete their own account through this admin path', async () => {
    const user = makeSelectableUser({ _id: { toString: () => 'admin-a' } });
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });

    await expect(accountDeletionService.requestDeletionByAdmin('admin-a', 'admin-a')).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(mockRevokeAllSessions).not.toHaveBeenCalled();
    expect(user.isDeleted).toBe(false);
  });

  it('never re-authenticates the target (no password check) but still revokes sessions, anonymizes PII, clears tokens, and records the acting admin — distinct from the subject — in the audit trail', async () => {
    const user: any = {
      _id: { toString: () => 'user-b' },
      email: 'target@example.com',
      isDeleted: false,
      isActive: true,
      resetPasswordToken: 'stale-reset-token',
      resetPasswordExpire: new Date(),
      emailVerificationTokenHash: 'stale-verify-hash',
      emailVerificationExpire: new Date(),
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });
    mockAuditCreate.mockResolvedValue({});

    const result = await accountDeletionService.requestDeletionByAdmin('user-b', 'admin-actor-id');

    expect(result).toEqual({ status: 'processing' });
    expect(mockRevokeAllSessions).toHaveBeenCalledWith('user-b', 'account_deletion');
    expect(user.isDeleted).toBe(true);
    expect(user.isActive).toBe(false);
    expect(user.name).toBe('Deleted User');
    expect(user.email).toMatch(/^deleted\.user-b@deleted\.invalid$/);
    expect(user.resetPasswordToken).toBeUndefined();
    expect(user.resetPasswordExpire).toBeUndefined();
    expect(user.emailVerificationTokenHash).toBeUndefined();
    expect(user.emailVerificationExpire).toBeUndefined();
    expect(user.save).toHaveBeenCalled();

    // Audit trail must reflect the ACTING ADMIN as actor, distinct from the subject.
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'deletion_requested',
        actorUserId: 'admin-actor-id',
        subjectUserId: user._id,
        metadata: { source: 'admin' },
      })
    );

    // Same OperationalJob-based cleanup path as self-service — never a second implementation.
    expect(operationalJobService.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'account-deletion:user-b' })
    );
  });

  it('is idempotent for an already-deleted target — no double session revocation, no duplicate audit row', async () => {
    const user = makeSelectableUser({ isDeleted: true });
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(user) });

    const result = await accountDeletionService.requestDeletionByAdmin('user-a', 'admin-actor-id');

    expect(result).toEqual({ status: 'processing' });
    expect(mockRevokeAllSessions).not.toHaveBeenCalled();
    expect(mockAuditCreate).not.toHaveBeenCalled();
  });
});

describe('AccountDeletionService — financial record preservation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (User.countDocuments as jest.Mock).mockResolvedValue(0);
    (User.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
  });

  it('never imports or references PaymentOrder anywhere in its module — billing/subscription history is structurally untouched by either deletion path', () => {
    // AccountDeletionService.ts only imports User/Interview/EmailSuppression/
    // PrivacyActionAudit/AuthSessionService — PaymentOrder is never required,
    // so neither requestDeletion, requestDeletionByAdmin, nor
    // processAccountDeletion can possibly mutate a payment/billing record.
    const source = fs.readFileSync(require.resolve('../AccountDeletionService'), 'utf8');
    expect(source).not.toMatch(/PaymentOrder/);
  });
});

describe('AccountDeletionService.processAccountDeletion', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (User.countDocuments as jest.Mock).mockResolvedValue(0);
    (User.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
  });

  it('deletes the user\'s own interviews and suppresses the original email exactly once, and is safe to run twice', async () => {
    const deletedUser = { _id: { toString: () => 'user-a' }, isDeleted: true };
    mockUserFindById.mockResolvedValue(deletedUser);
    mockInterviewDeleteMany.mockResolvedValue({ deletedCount: 3 });
    mockEmailSuppressionUpdateOne.mockResolvedValue({ acknowledged: true });
    mockAuditUpdateOne.mockResolvedValue({ acknowledged: true });

    await accountDeletionService.processAccountDeletion('user-a', 'jane@example.com');
    await accountDeletionService.processAccountDeletion('user-a', 'jane@example.com');

    expect(mockInterviewDeleteMany).toHaveBeenCalledTimes(2);
    expect(mockInterviewDeleteMany).toHaveBeenCalledWith({ userId: deletedUser._id });
    // IX2 privacy (QA-BL-500): TTS usage rows are unlinked from the interviews before the interviews are removed.
    const unlink = interviewAudioService.unlinkUsageForUser as jest.Mock;
    expect(unlink).toHaveBeenCalledWith(deletedUser._id);
    expect(unlink.mock.invocationCallOrder[0]).toBeLessThan(mockInterviewDeleteMany.mock.invocationCallOrder[0]);
    expect(mockEmailSuppressionUpdateOne).toHaveBeenCalledTimes(2);
    expect(mockEmailSuppressionUpdateOne.mock.calls[0][0]).toEqual({ normalizedEmail: 'jane@example.com' });
    // $setOnInsert means a second call never double-creates a suppression row.
    expect(mockEmailSuppressionUpdateOne.mock.calls[1][1].$setOnInsert).toBeDefined();
  });

  it('is a safe no-op if the user no longer exists', async () => {
    mockUserFindById.mockResolvedValue(null);

    await expect(accountDeletionService.processAccountDeletion('user-a')).resolves.toBeUndefined();
    expect(mockInterviewDeleteMany).not.toHaveBeenCalled();
  });
});
