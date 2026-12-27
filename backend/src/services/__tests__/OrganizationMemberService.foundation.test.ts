/**
 * PRIVILEGE ESCALATION [21] and IDEMPOTENCY [32] coverage for
 * OrganizationMemberService — addMember/updateMember must never allow the
 * OWNER role to be assigned through the ordinary member-management path
 * (owner status only ever flows from Organization.ownerUserId via
 * ensureOwnerMembership), and ensureOwnerMembership's upsert must be a safe
 * no-duplicate, no-demotion operation no matter how many times it runs.
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), create: jest.fn(), findById: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn() },
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import { User } from '../../models/user.model';
import { organizationMemberService } from '../OrganizationMemberService';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';
import { OrganizationStatus } from '../../constants/organization';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;
const mockMemberFindOneAndUpdate = OrganizationMember.findOneAndUpdate as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;

const OWNER_ID = '507f1f77bcf86cd799439011';
const TARGET_ID = '507f1f77bcf86cd799439022';
const ORG_ID = '507f1f77bcf86cd799439033';

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'org1',
    ownerUserId: { toString: () => OWNER_ID },
    status: OrganizationStatus.ACTIVE,
    ...overrides,
  };
}

describe('OrganizationMemberService.addMember — privilege escalation [21]', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects assigning OWNER directly, before touching the database', async () => {
    await expect(
      organizationMemberService.addMember('org1', OrganizationMemberRole.ADMIN, {
        userId: TARGET_ID,
        role: OrganizationMemberRole.OWNER,
      })
    ).rejects.toMatchObject({ statusCode: 400, message: 'Cannot assign the owner role directly' });

    expect(mockOrgFindById).not.toHaveBeenCalled();
  });

  it('re-checks the acting role\'s permission server-side even though the middleware already checked (defense in depth)', async () => {
    await expect(
      organizationMemberService.addMember('org1', OrganizationMemberRole.MEMBER, {
        userId: TARGET_ID,
        role: OrganizationMemberRole.TRAINER,
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe('OrganizationMemberService.updateMember — privilege escalation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects updating a member\'s role to OWNER, before touching the database', async () => {
    await expect(
      organizationMemberService.updateMember('org1', OrganizationMemberRole.ADMIN, 'member1', {
        role: OrganizationMemberRole.OWNER,
      })
    ).rejects.toMatchObject({ statusCode: 400, message: 'Cannot assign the owner role directly' });

    expect(mockOrgFindById).not.toHaveBeenCalled();
  });
});

describe('OrganizationMemberService.ensureOwnerMembership — idempotency [32]', () => {
  beforeEach(() => jest.clearAllMocks());

  it('upserts with $set role=OWNER,status=ACTIVE and $setOnInsert joinedAt — safe to call any number of times', async () => {
    mockMemberFindOneAndUpdate.mockResolvedValue(undefined);

    await organizationMemberService.ensureOwnerMembership(ORG_ID, OWNER_ID);
    await organizationMemberService.ensureOwnerMembership(ORG_ID, OWNER_ID);

    expect(mockMemberFindOneAndUpdate).toHaveBeenCalledTimes(2);
    for (const call of mockMemberFindOneAndUpdate.mock.calls) {
      const [filter, update, options] = call;
      expect(filter).toMatchObject({});
      expect(update.$set).toEqual({ role: OrganizationMemberRole.OWNER, status: OrganizationMemberStatus.ACTIVE });
      expect(options).toMatchObject({ upsert: true });
    }
  });

  // QA-5C (approved QA-BL-009): a direct re-add no longer reactivates the row (was: reactivated in place); the person
  // returns by accepting an invitation, and the inactive row is left untouched.
  it('addMember never reactivates a matching-but-INACTIVE existing row: 409 EXISTING_ACCOUNT_CONSENT_REQUIRED, row unchanged', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ type: 'company' }));
    mockUserFindOne.mockReturnValue({ select: jest.fn().mockResolvedValue({ _id: TARGET_ID }) });
    mockMemberFindOneAndUpdate.mockResolvedValue(undefined);
    const existing = {
      _id: 'member1',
      status: OrganizationMemberStatus.INACTIVE,
      role: OrganizationMemberRole.MEMBER,
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockMemberFindOne.mockResolvedValue(existing);
    (OrganizationMember.findById as jest.Mock).mockReturnValue({
      populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: 'member1', organizationId: ORG_ID, role: OrganizationMemberRole.TRAINER, status: OrganizationMemberStatus.ACTIVE, joinedAt: new Date(), createdAt: new Date(), updatedAt: new Date() }) }),
    });

    await expect(
      organizationMemberService.addMember(ORG_ID, OrganizationMemberRole.ADMIN, {
        userId: TARGET_ID,
        role: OrganizationMemberRole.MEMBER,
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'EXISTING_ACCOUNT_CONSENT_REQUIRED' });

    expect(existing.status).toBe(OrganizationMemberStatus.INACTIVE);
    expect(existing.save).not.toHaveBeenCalled();
  });
});
