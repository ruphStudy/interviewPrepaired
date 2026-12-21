/**
 * D6 coverage — the private `assertOrganizationMutable` guard duplicated in
 * OrganizationService, OrganizationMemberService, and
 * OrganizationInvitationService now blocks SUSPENDED identically to
 * ARCHIVED (distinct lifecycle states, same operational-access treatment).
 * Exercised indirectly through one representative mutating method per
 * service — each service's own private method isn't directly callable, so
 * this proves the behavior via its real public surface.
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/OrganizationInvitation.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), findById: jest.fn() },
}));

import Organization from '../../models/Organization.model';
import { organizationService } from '../OrganizationService';
import { organizationMemberService } from '../OrganizationMemberService';
import { organizationInvitationService } from '../OrganizationInvitationService';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { OrganizationStatus } from '../../constants/organization';

const mockOrgFindById = Organization.findById as jest.Mock;

const ORG_ID = '507f1f77bcf86cd799439bbb';
const ACTOR_ID = '507f1f77bcf86cd799439011';

function makeOrganization(status: OrganizationStatus) {
  return { _id: ORG_ID, status, ownerUserId: { toString: () => '507f1f77bcf86cd799439aaa' }, type: 'institute' };
}

describe('assertOrganizationMutable — SUSPENDED blocks mutation identically to ARCHIVED', () => {
  beforeEach(() => jest.clearAllMocks());

  it('OrganizationService.updateSettingsTrusted rejects on SUSPENDED with 409', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationStatus.SUSPENDED));

    await expect(
      organizationService.updateSettingsTrusted(ORG_ID, OrganizationMemberRole.OWNER, { timezone: 'UTC' })
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/suspended/i) });
  });

  it('OrganizationMemberService.addMember rejects on SUSPENDED with 409', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationStatus.SUSPENDED));

    await expect(
      organizationMemberService.addMember(ORG_ID, OrganizationMemberRole.OWNER, {
        userId: '507f1f77bcf86cd799439ccc',
        role: OrganizationMemberRole.MEMBER,
      })
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/suspended/i) });
  });

  it('OrganizationInvitationService.createInvitation rejects on SUSPENDED with 409', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationStatus.SUSPENDED));

    await expect(
      organizationInvitationService.createInvitation(ORG_ID, OrganizationMemberRole.OWNER, ACTOR_ID, {
        email: 'x@example.com',
        role: OrganizationMemberRole.MEMBER,
      })
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/suspended/i) });
  });

  it('ARCHIVED is untouched — still blocks with its own distinct message, never confused with SUSPENDED', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationStatus.ARCHIVED));

    await expect(
      organizationService.updateSettingsTrusted(ORG_ID, OrganizationMemberRole.OWNER, { timezone: 'UTC' })
    ).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/archived/i) });
  });
});
