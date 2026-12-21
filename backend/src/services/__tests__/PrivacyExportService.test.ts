/**
 * Unit tests for PrivacyExportService (PR-PRIVACY-2/5). Every collaborator
 * is mocked — these are pure ownership/content-safety/scoping tests, not
 * integration tests against a real database.
 */

jest.mock('../../models/PrivacyExportRequest.model', () => ({
  __esModule: true,
  PrivacyExportRequest: {
    create: jest.fn(),
    findOne: jest.fn(),
    findById: jest.fn(),
    find: jest.fn(),
    updateOne: jest.fn(),
  },
}));
jest.mock('../../models/PrivacyActionAudit.model', () => ({
  __esModule: true,
  PrivacyActionAudit: { create: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findById: jest.fn() },
}));
jest.mock('../../models/interview.model', () => ({
  __esModule: true,
  Interview: { find: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));
jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));
jest.mock('../../models/InterviewCreditBalance.model', () => ({
  __esModule: true,
  InterviewCreditBalance: { findOne: jest.fn() },
}));
jest.mock('../BillingOrderService', () => ({
  __esModule: true,
  billingOrderService: { listOrders: jest.fn() },
}));
jest.mock('../UserSubscriptionService', () => ({
  __esModule: true,
  userSubscriptionService: { getCurrentSubscription: jest.fn() },
}));
jest.mock('../UserConsentService', () => ({
  __esModule: true,
  userConsentService: { getUserConsents: jest.fn() },
}));
jest.mock('../FileStorageService', () => ({
  __esModule: true,
  fileStorageService: { uploadFile: jest.fn(), deleteFileBestEffort: jest.fn() },
}));

import { PrivacyExportRequest } from '../../models/PrivacyExportRequest.model';
import { User } from '../../models/user.model';
import { Interview } from '../../models/interview.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import Organization from '../../models/Organization.model';
import { InterviewCreditBalance } from '../../models/InterviewCreditBalance.model';
import { billingOrderService } from '../BillingOrderService';
import { userSubscriptionService } from '../UserSubscriptionService';
import { userConsentService } from '../UserConsentService';
import { fileStorageService } from '../FileStorageService';
import { privacyExportService } from '../PrivacyExportService';
import { PrivacyErrorCode } from '../../constants/privacy';

const mockRequestFindOne = PrivacyExportRequest.findOne as jest.Mock;
const mockRequestFindById = PrivacyExportRequest.findById as jest.Mock;
const mockRequestFind = PrivacyExportRequest.find as jest.Mock;
const mockRequestUpdateOne = PrivacyExportRequest.updateOne as jest.Mock;
const mockUserFindById = User.findById as jest.Mock;
const mockInterviewFind = Interview.find as jest.Mock;
const mockUploadFile = fileStorageService.uploadFile as jest.Mock;
const mockDeleteFileBestEffort = fileStorageService.deleteFileBestEffort as jest.Mock;

function leanChain(value: any) {
  return { lean: jest.fn().mockResolvedValue(value) };
}
function selectLeanChain(value: any) {
  return { select: jest.fn().mockReturnValue(leanChain(value)) };
}

describe('PrivacyExportService.getOwnedRequest', () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns 404 for another user's export request rather than leaking that it exists", async () => {
    mockRequestFindOne.mockResolvedValue(null);

    await expect(privacyExportService.getOwnedRequest('user-a', 'req-1')).rejects.toMatchObject({
      statusCode: 404,
      code: PrivacyErrorCode.PRIVACY_EXPORT_NOT_FOUND,
    });
    expect(mockRequestFindOne).toHaveBeenCalledWith({ _id: 'req-1', userId: 'user-a' });
  });

  it('returns the request when it belongs to the caller', async () => {
    const request = { _id: 'req-1', userId: 'user-a', status: 'completed' };
    mockRequestFindOne.mockResolvedValue(request);

    const result = await privacyExportService.getOwnedRequest('user-a', 'req-1');
    expect(result).toBe(request);
  });
});

describe('PrivacyExportService.generateExport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (OrganizationMember.find as jest.Mock).mockReturnValue(leanChain([]));
    (Organization.find as jest.Mock).mockReturnValue(selectLeanChain([]));
    (InterviewCreditBalance.findOne as jest.Mock).mockReturnValue(leanChain(null));
    (billingOrderService.listOrders as jest.Mock).mockResolvedValue({ orders: [], page: 1, limit: 100, total: 0 });
    (userSubscriptionService.getCurrentSubscription as jest.Mock).mockResolvedValue(null);
    (userConsentService.getUserConsents as jest.Mock).mockResolvedValue([]);
    mockRequestFind.mockReturnValue(selectLeanChain([]));
  });

  it('never includes the password/reset/verification token fields in the uploaded export archive, even if present on the loaded user document', async () => {
    const request: any = {
      _id: { toString: () => 'req-1' },
      userId: 'user-a',
      status: 'pending',
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockRequestFindById.mockResolvedValue(request);

    mockUserFindById.mockResolvedValue({
      _id: { toString: () => 'user-a' },
      name: 'Jane Doe',
      email: 'jane@example.com',
      createdAt: new Date('2025-01-01'),
      isVerified: true,
      emailVerifiedAt: new Date('2025-01-02'),
      preferences: { theme: 'dark' },
      // Deliberately included to prove buildExportBundle allowlists fields
      // rather than spreading the whole user document.
      password: '$2a$10$hashedsecret',
      resetPasswordToken: 'raw-reset-token',
      emailVerificationTokenHash: 'raw-verification-hash',
    });

    mockInterviewFind.mockReturnValue(leanChain([]));
    mockUploadFile.mockResolvedValue({ provider: 'local', objectKey: 'export/key.json', checksumSha256: 'abc' });

    await privacyExportService.generateExport('req-1');

    expect(mockUploadFile).toHaveBeenCalledTimes(1);
    const uploadedBuffer: Buffer = mockUploadFile.mock.calls[0][0].buffer;
    const serialized = uploadedBuffer.toString('utf-8');
    expect(serialized).not.toContain('hashedsecret');
    expect(serialized).not.toContain('raw-reset-token');
    expect(serialized).not.toContain('raw-verification-hash');

    const bundle = JSON.parse(serialized);
    expect(bundle.account).toEqual({
      name: 'Jane Doe',
      email: 'jane@example.com',
      createdAt: '2025-01-01T00:00:00.000Z',
      isVerified: true,
      emailVerifiedAt: '2025-01-02T00:00:00.000Z',
      preferences: { theme: 'dark' },
    });

    expect(request.status).toBe('completed');
  });

  it('is a no-op for an already-completed request (idempotent)', async () => {
    mockRequestFindById.mockResolvedValue({ _id: { toString: () => 'req-1' }, status: 'completed' });

    await privacyExportService.generateExport('req-1');

    expect(mockUserFindById).not.toHaveBeenCalled();
    expect(mockUploadFile).not.toHaveBeenCalled();
  });
});

describe('PrivacyExportService.cleanupExpiredExports', () => {
  beforeEach(() => jest.clearAllMocks());

  it('only ever touches the expired rows it fetched — never an unrelated active export', async () => {
    const expiredRow = { _id: { toString: () => 'req-expired' }, objectKey: 'export/expired.json' };
    mockRequestFind.mockReturnValue({ limit: jest.fn().mockReturnValue(leanChain([expiredRow])) });
    mockDeleteFileBestEffort.mockResolvedValue(undefined);
    mockRequestUpdateOne.mockResolvedValue({ acknowledged: true });

    await privacyExportService.cleanupExpiredExports();

    expect(mockDeleteFileBestEffort).toHaveBeenCalledTimes(1);
    expect(mockDeleteFileBestEffort).toHaveBeenCalledWith('export/expired.json', expect.any(String));
    expect(mockRequestUpdateOne).toHaveBeenCalledTimes(1);
    expect(mockRequestUpdateOne).toHaveBeenCalledWith(
      { _id: expiredRow._id, status: 'completed' },
      expect.objectContaining({ $set: { status: 'expired' } })
    );
  });
});
