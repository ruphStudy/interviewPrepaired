/**
 * Tests for the centralized find-or-link-by-email/id helper
 * (UserIdentityService) — the ONE confirmed real gap of the foundation
 * prompt: this logic was previously duplicated (slightly differently) in
 * InstituteStudentService and OrganizationInvitationService. Category:
 * EMAIL LINKING [14-16], IDEMPOTENCY [30].
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn() },
}));

import { User } from '../../models/user.model';
import { userIdentityService, normalizeEmail } from '../UserIdentityService';

const mockFindOne = User.findOne as jest.Mock;

describe('UserIdentityService', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('normalizeEmail', () => {
    it('trims whitespace and lowercases, matching user.model.ts schema normalization exactly', () => {
      expect(normalizeEmail('  Foo.Bar+Test@Example.COM  ')).toBe('foo.bar+test@example.com');
    });
  });

  describe('findActiveUserByEmail [14]', () => {
    it('queries with the normalized email AND isActive:true', async () => {
      mockFindOne.mockResolvedValue({ _id: 'u1', email: 'a@example.com' });

      const result = await userIdentityService.findActiveUserByEmail('  A@EXAMPLE.com ');

      expect(mockFindOne).toHaveBeenCalledWith({ email: 'a@example.com', isActive: true });
      expect(result).toEqual({ _id: 'u1', email: 'a@example.com' });
    });

    it('returns null (never throws) when no active user matches [15]', async () => {
      mockFindOne.mockResolvedValue(null);

      await expect(userIdentityService.findActiveUserByEmail('nobody@example.com')).resolves.toBeNull();
    });
  });

  describe('findActiveUserById', () => {
    it('queries with the given id AND isActive:true', async () => {
      mockFindOne.mockResolvedValue({ _id: 'u1', email: 'a@example.com' });

      const result = await userIdentityService.findActiveUserById('u1');

      expect(mockFindOne).toHaveBeenCalledWith({ _id: 'u1', isActive: true });
      expect(result).toEqual({ _id: 'u1', email: 'a@example.com' });
    });

    it('returns null when no active user matches', async () => {
      mockFindOne.mockResolvedValue(null);
      await expect(userIdentityService.findActiveUserById('missing')).resolves.toBeNull();
    });
  });

  describe('findUserByEmail — deliberately NOT active-only [16]', () => {
    it('queries by normalized email only, with no isActive filter (matches inactive users too)', async () => {
      mockFindOne.mockResolvedValue({ _id: 'u2', email: 'inactive@example.com', isActive: false });

      const result = await userIdentityService.findUserByEmail(' Inactive@EXAMPLE.com ');

      expect(mockFindOne).toHaveBeenCalledWith({ email: 'inactive@example.com' });
      expect(result).toEqual({ _id: 'u2', email: 'inactive@example.com', isActive: false });
    });

    it('returns null when no user exists at all for that email', async () => {
      mockFindOne.mockResolvedValue(null);
      await expect(userIdentityService.findUserByEmail('nobody@example.com')).resolves.toBeNull();
    });
  });

  describe('idempotency — pure reads never mutate [30]', () => {
    it('calling findActiveUserByEmail twice performs two independent reads with no side effects', async () => {
      mockFindOne.mockResolvedValue({ _id: 'u1', email: 'a@example.com' });

      const first = await userIdentityService.findActiveUserByEmail('a@example.com');
      const second = await userIdentityService.findActiveUserByEmail('a@example.com');

      expect(first).toEqual(second);
      expect(mockFindOne).toHaveBeenCalledTimes(2);
    });
  });
});
