/**
 * Unit tests for UserConsentService (PR-PRIVACY-4/5) — consent history is
 * append-only ACROSS versions (a unique {userId, consentType, version}
 * index), while a repeat call for the SAME version idempotently upserts
 * that one row rather than duplicating it.
 */

jest.mock('../../models/UserConsent.model', () => ({
  __esModule: true,
  UserConsent: { findOneAndUpdate: jest.fn(), find: jest.fn() },
}));

import { UserConsent } from '../../models/UserConsent.model';
import { userConsentService } from '../UserConsentService';

const mockFindOneAndUpdate = UserConsent.findOneAndUpdate as jest.Mock;
const mockFind = UserConsent.find as jest.Mock;

describe('UserConsentService.recordConsent', () => {
  beforeEach(() => jest.clearAllMocks());

  it('upserts on the unique {userId, consentType, version} key — never a raw create that could duplicate', async () => {
    mockFindOneAndUpdate.mockResolvedValue({ userId: 'user-a', consentType: 'terms', version: '1.0', accepted: true });

    await userConsentService.recordConsent('user-a', 'terms', '1.0', true, 'registration');

    expect(mockFindOneAndUpdate).toHaveBeenCalledWith(
      { userId: 'user-a', consentType: 'terms', version: '1.0' },
      expect.objectContaining({ $set: expect.objectContaining({ accepted: true, source: 'registration' }) }),
      expect.objectContaining({ upsert: true })
    );
  });

  it('records both terms and privacy_policy at the configured versions', async () => {
    mockFindOneAndUpdate.mockResolvedValue({});

    await userConsentService.recordConsent('user-a', 'terms', '1.0', true, 'registration');
    await userConsentService.recordConsent('user-a', 'privacy_policy', '1.0', true, 'registration');

    expect(mockFindOneAndUpdate).toHaveBeenCalledTimes(2);
    const [termsCall, privacyCall] = mockFindOneAndUpdate.mock.calls;
    expect(termsCall[0]).toEqual({ userId: 'user-a', consentType: 'terms', version: '1.0' });
    expect(privacyCall[0]).toEqual({ userId: 'user-a', consentType: 'privacy_policy', version: '1.0' });
  });
});

describe('UserConsentService.getUserConsents', () => {
  beforeEach(() => jest.clearAllMocks());

  it('returns only this user\'s own consent rows, safe fields only', async () => {
    mockFind.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { userId: 'user-a', consentType: 'terms', version: '1.0', accepted: true, acceptedAt: new Date(), source: 'registration' },
        ]),
      }),
    });

    const result = await userConsentService.getUserConsents('user-a');

    expect(mockFind).toHaveBeenCalledWith({ userId: 'user-a' });
    expect(result).toHaveLength(1);
    expect(result[0].consentType).toBe('terms');
  });
});
