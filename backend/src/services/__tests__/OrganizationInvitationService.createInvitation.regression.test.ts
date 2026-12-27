/**
 * Regression coverage for OrganizationInvitationService.createInvitation
 * after refactoring its inline `User.findOne(normalizedEmail)` lookup onto
 * the new centralized UserIdentityService.findUserByEmail (deliberately
 * NOT active-only — see UserIdentityService's doc comment). Every
 * assertion here proves the refactor changed nothing observable.
 * Category: PRIVILEGE ESCALATION [20], REGRESSION [35].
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
  User: { findOne: jest.fn(), findById: jest.fn(), create: jest.fn() },
}));
jest.mock('../TransactionalEmailService', () => ({
  __esModule: true,
  transactionalEmailService: { sendTransactionalEmail: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../emails/templates', () => ({
  __esModule: true,
  renderOrganizationInvitationEmail: jest.fn().mockReturnValue({ subject: 's', html: 'h', text: 't' }),
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import OrganizationInvitation from '../../models/OrganizationInvitation.model';
import { User } from '../../models/user.model';
import { organizationInvitationService } from '../OrganizationInvitationService';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';
import { OrganizationInvitationStatus } from '../../constants/organizationInvitation';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;
const mockInvitationFindOne = OrganizationInvitation.findOne as jest.Mock;
const mockInvitationCreate = OrganizationInvitation.create as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;
const mockUserFindById = User.findById as jest.Mock;
const mockUserCreate = User.create as jest.Mock;

function makeOrganization() {
  // QA-5C (QA-BL-014): the role check needs the organization type.
  return { _id: 'org1', name: 'Acme Institute', type: 'institute', ownerUserId: { toString: () => 'owner1' }, status: 'active' };
}

describe('OrganizationInvitationService.createInvitation — via centralized UserIdentityService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue({ name: 'Inviter' }) });
    mockInvitationFindOne.mockResolvedValue(null); // no existing pending invitation
    mockInvitationCreate.mockResolvedValue({
      _id: 'inv1',
      organizationId: 'org1',
      email: 'x',
      role: OrganizationMemberRole.MEMBER,
      status: OrganizationInvitationStatus.PENDING,
      tokenHash: 'hash',
      expiresAt: new Date(),
      invitedByUserId: '507f1f77bcf86cd799439011',
    });
  });

  it('rejects assigning OWNER via invitation before any lookup [privilege escalation, 20]', async () => {
    await expect(
      organizationInvitationService.createInvitation('org1', OrganizationMemberRole.ADMIN, '507f1f77bcf86cd799439011', {
        email: 'someone@example.com',
        role: OrganizationMemberRole.OWNER,
      })
    ).rejects.toMatchObject({ statusCode: 400, message: 'Cannot invite a user as owner' });

    expect(mockOrgFindById).not.toHaveBeenCalled();
  });

  it('rejects inviting the email of the current organization owner — same 409 as before the refactor', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockUserFindOne.mockResolvedValue({ _id: { toString: () => 'owner1' }, email: 'owner@example.com' });

    await expect(
      organizationInvitationService.createInvitation('org1', OrganizationMemberRole.ADMIN, '507f1f77bcf86cd799439011', {
        email: '  Owner@Example.com  ',
        role: OrganizationMemberRole.MEMBER,
      })
    ).rejects.toMatchObject({ statusCode: 409, message: 'This user is already the organization owner' });

    // Normalized exactly like before: trimmed + lowercased.
    expect(mockUserFindOne).toHaveBeenCalledWith({ email: 'owner@example.com' });
  });

  it('rejects inviting the email of an existing ACTIVE member — same 409 as before the refactor', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockUserFindOne.mockResolvedValue({ _id: { toString: () => 'member1' }, email: 'member@example.com' });
    mockMemberFindOne.mockResolvedValue({ status: OrganizationMemberStatus.ACTIVE });

    await expect(
      organizationInvitationService.createInvitation('org1', OrganizationMemberRole.ADMIN, '507f1f77bcf86cd799439011', {
        email: 'member@example.com',
        role: OrganizationMemberRole.TRAINER,
      })
    ).rejects.toMatchObject({ statusCode: 409, message: 'This user is already a member of the organization' });
  });

  it('still finds a match for an INACTIVE user (findUserByEmail is deliberately not active-only) but proceeds since they are not the owner and have no active membership', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockUserFindOne.mockResolvedValue({ _id: { toString: () => 'former1' }, email: 'former@example.com', isActive: false });
    mockMemberFindOne.mockResolvedValue(null);

    const result = await organizationInvitationService.createInvitation('org1', OrganizationMemberRole.ADMIN, '507f1f77bcf86cd799439011', {
      email: 'former@example.com',
      role: OrganizationMemberRole.MEMBER,
    });

    expect(result.token).toBeDefined();
    expect(mockInvitationCreate).toHaveBeenCalledTimes(1);
  });

  // PR-PEOPLE-1 §2 generalized this method: it no longer merely proceeds
  // when no user exists — it now creates one (awaiting activation) via
  // UserIdentityService.createUserAwaitingActivation, the same D2 pattern
  // built for Super Admin owner provisioning, so an Institute Trainer (or
  // any other role) can be invited before the invitee has ever signed up.
  it('creates a User awaiting activation (never the global admin role) when no user exists for that email at all, then proceeds to create the invitation', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockUserFindOne.mockResolvedValue(null);
    mockMemberFindOne.mockResolvedValue(null);
    mockUserCreate.mockResolvedValue({ _id: 'newUser1', email: 'brandnew@example.com' });

    const result = await organizationInvitationService.createInvitation('org1', OrganizationMemberRole.ADMIN, '507f1f77bcf86cd799439011', {
      email: 'brandnew@example.com',
      role: OrganizationMemberRole.TRAINER,
      name: 'Brand New',
    });

    expect(mockUserCreate).toHaveBeenCalledTimes(1);
    const createArgs = mockUserCreate.mock.calls[0][0];
    expect(createArgs.email).toBe('brandnew@example.com');
    expect(createArgs.name).toBe('Brand New');
    expect(createArgs.pendingPasswordActivation).toBe(true);
    expect(createArgs.role).toBeUndefined(); // never the global platform-admin role

    expect(result.token).toBeDefined();
    expect(mockInvitationCreate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'brandnew@example.com', role: OrganizationMemberRole.TRAINER })
    );
  });

  it('never assigns the global admin role even when a name is not supplied (falls back to the email local-part)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockUserFindOne.mockResolvedValue(null);
    mockMemberFindOne.mockResolvedValue(null);
    mockUserCreate.mockResolvedValue({ _id: 'newUser2', email: 'noname@example.com' });

    await organizationInvitationService.createInvitation('org1', OrganizationMemberRole.ADMIN, '507f1f77bcf86cd799439011', {
      email: 'noname@example.com',
      role: OrganizationMemberRole.TRAINER,
    });

    const createArgs = mockUserCreate.mock.calls[0][0];
    expect(createArgs.name).toBe('noname');
    expect(createArgs.role).toBeUndefined();
  });
});
