/**
 * PR-PEOPLE-1 §2 — InstituteTrainerService.inviteTrainer is a thin
 * Institute-scoped wrapper: the actual new-vs-existing-user branching,
 * duplicate/conflict rejection, and permission check all live in the
 * already-tested OrganizationInvitationService.createInvitation, reused
 * unchanged. Category: SINGLE TRAINER [1-5].
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../OrganizationInvitationService', () => ({
  __esModule: true,
  organizationInvitationService: { createInvitation: jest.fn(), getInvitations: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import { organizationInvitationService } from '../OrganizationInvitationService';
import { organizationProvisioningAuditService } from '../OrganizationProvisioningAuditService';
import { instituteTrainerService } from '../InstituteTrainerService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { ApiError } from '../../utils/ApiError';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockCreateInvitation = organizationInvitationService.createInvitation as jest.Mock;
const mockGetInvitations = organizationInvitationService.getInvitations as jest.Mock;
const mockAuditRecord = organizationProvisioningAuditService.record as jest.Mock;

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return { _id: 'org1', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE, ...overrides };
}

describe('InstituteTrainerService.inviteTrainer', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[1/2] delegates to createInvitation with role TRAINER, passing name/email through, and audits the event', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockCreateInvitation.mockResolvedValue({ invitation: { id: 'inv1', role: OrganizationMemberRole.TRAINER }, token: 'tok' });

    const result = await instituteTrainerService.inviteTrainer('org1', OrganizationMemberRole.OWNER, 'actor1', {
      name: 'Jane Trainer',
      email: 'jane.trainer@example.com',
    });

    expect(mockCreateInvitation).toHaveBeenCalledWith('org1', OrganizationMemberRole.OWNER, 'actor1', {
      email: 'jane.trainer@example.com',
      role: OrganizationMemberRole.TRAINER,
      name: 'Jane Trainer',
    });
    expect(result).toEqual({ id: 'inv1', role: OrganizationMemberRole.TRAINER });
    expect(mockAuditRecord).toHaveBeenCalledWith('trainer_invited', expect.objectContaining({ organizationId: 'org1', actorUserId: 'actor1' }));
  });

  it('[3] duplicate-invite/already-a-trainer rejection is inherited from createInvitation — this method never swallows or reinterprets it', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockCreateInvitation.mockRejectedValue(new ApiError(409, 'This user is already a member of the organization'));

    await expect(
      instituteTrainerService.inviteTrainer('org1', OrganizationMemberRole.OWNER, 'actor1', { email: 'existing@example.com' })
    ).rejects.toThrow('This user is already a member of the organization');
  });

  it('[5] rejects for a COMPANY organization (Institute-only) before ever calling createInvitation', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ type: OrganizationType.COMPANY }));

    await expect(
      instituteTrainerService.inviteTrainer('org1', OrganizationMemberRole.OWNER, 'actor1', { email: 'a@example.com' })
    ).rejects.toThrow('This organization is not an institute');
    expect(mockCreateInvitation).not.toHaveBeenCalled();
  });

  it('rejects a missing email before any DB lookup', async () => {
    await expect(instituteTrainerService.inviteTrainer('org1', OrganizationMemberRole.OWNER, 'actor1', { email: '  ' })).rejects.toThrow(
      'email is required'
    );
    expect(mockOrgFindById).not.toHaveBeenCalled();
  });

  it('[19] rejects mutation on a SUSPENDED organization', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ status: OrganizationStatus.SUSPENDED }));

    await expect(
      instituteTrainerService.inviteTrainer('org1', OrganizationMemberRole.OWNER, 'actor1', { email: 'a@example.com' })
    ).rejects.toThrow('Organization is suspended');
    expect(mockCreateInvitation).not.toHaveBeenCalled();
  });

  it('listTrainerInvitations scopes the generic invitation listing to role TRAINER', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockGetInvitations.mockResolvedValue({ invitations: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });

    await instituteTrainerService.listTrainerInvitations('org1', OrganizationMemberRole.OWNER, { page: 1, limit: 20 });

    expect(mockGetInvitations).toHaveBeenCalledWith('org1', OrganizationMemberRole.OWNER, {
      page: 1,
      limit: 20,
      status: undefined,
      role: OrganizationMemberRole.TRAINER,
    });
  });
});
