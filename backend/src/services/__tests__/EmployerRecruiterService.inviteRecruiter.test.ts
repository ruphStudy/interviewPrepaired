/**
 * PR-PEOPLE-2 §2 — EmployerRecruiterService.inviteRecruiter is a thin
 * Employer-scoped wrapper: the actual new-vs-existing-user branching,
 * duplicate/conflict rejection, and permission check all live in the
 * already-tested OrganizationInvitationService.createInvitation, reused
 * unchanged. Category: RECRUITER [1-5].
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
import { employerRecruiterService } from '../EmployerRecruiterService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { ApiError } from '../../utils/ApiError';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockCreateInvitation = organizationInvitationService.createInvitation as jest.Mock;
const mockGetInvitations = organizationInvitationService.getInvitations as jest.Mock;
const mockAuditRecord = organizationProvisioningAuditService.record as jest.Mock;

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return { _id: 'org1', type: OrganizationType.COMPANY, status: OrganizationStatus.ACTIVE, ...overrides };
}

describe('EmployerRecruiterService.inviteRecruiter', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[1/2] delegates to createInvitation with role RECRUITER, passing name/email through, and audits the event', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockCreateInvitation.mockResolvedValue({ invitation: { id: 'inv1', role: OrganizationMemberRole.RECRUITER }, token: 'tok' });

    const result = await employerRecruiterService.inviteRecruiter('org1', OrganizationMemberRole.OWNER, 'actor1', {
      name: 'Jane Recruiter',
      email: 'jane.recruiter@example.com',
    });

    expect(mockCreateInvitation).toHaveBeenCalledWith('org1', OrganizationMemberRole.OWNER, 'actor1', {
      email: 'jane.recruiter@example.com',
      role: OrganizationMemberRole.RECRUITER,
      name: 'Jane Recruiter',
    });
    expect(result).toEqual({ id: 'inv1', role: OrganizationMemberRole.RECRUITER });
    expect(mockAuditRecord).toHaveBeenCalledWith('recruiter_invited', expect.objectContaining({ organizationId: 'org1', actorUserId: 'actor1' }));
  });

  it('[3] duplicate-invite/already-a-recruiter rejection is inherited from createInvitation — this method never swallows or reinterprets it', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockCreateInvitation.mockRejectedValue(new ApiError(409, 'This user is already a member of the organization'));

    await expect(
      employerRecruiterService.inviteRecruiter('org1', OrganizationMemberRole.OWNER, 'actor1', { email: 'existing@example.com' })
    ).rejects.toThrow('This user is already a member of the organization');
  });

  it('[5] rejects for an INSTITUTE organization (Company-only) before ever calling createInvitation', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ type: OrganizationType.INSTITUTE }));

    await expect(
      employerRecruiterService.inviteRecruiter('org1', OrganizationMemberRole.OWNER, 'actor1', { email: 'a@example.com' })
    ).rejects.toThrow('This organization is not a company');
    expect(mockCreateInvitation).not.toHaveBeenCalled();
  });

  it('rejects a missing email before any DB lookup', async () => {
    await expect(employerRecruiterService.inviteRecruiter('org1', OrganizationMemberRole.OWNER, 'actor1', { email: '  ' })).rejects.toThrow(
      'email is required'
    );
    expect(mockOrgFindById).not.toHaveBeenCalled();
  });

  it('rejects mutation on a SUSPENDED organization', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ status: OrganizationStatus.SUSPENDED }));

    await expect(
      employerRecruiterService.inviteRecruiter('org1', OrganizationMemberRole.OWNER, 'actor1', { email: 'a@example.com' })
    ).rejects.toThrow('Organization is suspended');
    expect(mockCreateInvitation).not.toHaveBeenCalled();
  });

  it('listRecruiterInvitations scopes the generic invitation listing to role RECRUITER', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockGetInvitations.mockResolvedValue({ invitations: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });

    await employerRecruiterService.listRecruiterInvitations('org1', OrganizationMemberRole.OWNER, { page: 1, limit: 20 });

    expect(mockGetInvitations).toHaveBeenCalledWith('org1', OrganizationMemberRole.OWNER, {
      page: 1,
      limit: 20,
      status: undefined,
      role: OrganizationMemberRole.RECRUITER,
    });
  });
});
