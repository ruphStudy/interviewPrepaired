/**
 * D2/D3/D4 coverage — the Super-Admin-only owner-invitation lifecycle added
 * to OrganizationInvitationService: `createOwnerInvitation` (bypasses the
 * `role === OWNER` rejection that STILL fully guards the regular
 * `createInvitation` member-invite flow), `revokeOwnerInvitation`,
 * `getLatestOwnerInvitation`, `activateOwnerAccount` (public password
 * activation for a NEW owner), and the OWNER-role branch of
 * `acceptInvitation`/`applyAcceptance` (an EXISTING owner accepting a
 * notification invite never has their password touched).
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), create: jest.fn() },
}));
jest.mock('../../models/OrganizationInvitation.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), create: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), findById: jest.fn() },
}));
jest.mock('../OrganizationMemberService', () => {
  // QA-5C: the role-by-type and owner-only-admin guards are pure functions — keep the real ones.
  const actual = jest.requireActual('../OrganizationMemberService');
  return {
    __esModule: true,
    organizationMemberService: { ensureOwnerMembership: jest.fn().mockResolvedValue(undefined) },
    assertMemberRoleAllowedForOrganization: actual.assertMemberRoleAllowedForOrganization,
    ownerRequiredForAdminChangeError: actual.ownerRequiredForAdminChangeError,
  };
});
jest.mock('../AuthSecurityEventService', () => ({
  __esModule: true,
  authSecurityEventService: { record: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../AuthSessionService', () => ({
  __esModule: true,
  authSessionService: { createSession: jest.fn().mockResolvedValue({ token: 'session-token', sessionId: 'sess1' }) },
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
import { organizationMemberService } from '../OrganizationMemberService';
import { authSessionService } from '../AuthSessionService';
import { organizationInvitationService } from '../OrganizationInvitationService';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';
import { OrganizationInvitationStatus } from '../../constants/organizationInvitation';
import { OrganizationStatus } from '../../constants/organization';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;
const mockInvitationFindOne = OrganizationInvitation.findOne as jest.Mock;
const mockInvitationFindOneAndUpdate = OrganizationInvitation.findOneAndUpdate as jest.Mock;
const mockInvitationCreate = OrganizationInvitation.create as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;

const OWNER_ID = '507f1f77bcf86cd799439aaa';
const ADMIN_ID = '507f1f77bcf86cd799439011';
const ORG_ID = '507f1f77bcf86cd799439bbb';
const NEW_OWNER_ID = '507f1f77bcf86cd799439ccc';
const OTHER_OWNER_ID = '507f1f77bcf86cd799439ddd';

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return {
    _id: ORG_ID,
    name: 'Acme Institute',
    slug: 'acme-institute',
    type: 'institute',
    ownerUserId: { toString: () => OWNER_ID },
    status: OrganizationStatus.ACTIVE,
    ...overrides,
  };
}

describe('OrganizationInvitationService.createOwnerInvitation (Super-Admin-only)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates a PENDING OWNER-role invitation without applying createInvitation\'s "cannot invite as owner" guard', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockInvitationFindOne.mockResolvedValue(null);
    mockInvitationCreate.mockResolvedValue({
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'newowner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      tokenHash: 'hash',
      expiresAt: new Date(),
      invitedByUserId: ADMIN_ID,
    });

    const result = await organizationInvitationService.createOwnerInvitation(ORG_ID, ADMIN_ID, 'NewOwner@Example.com');

    expect(result.token).toBeDefined();
    expect(mockInvitationCreate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'newowner@example.com', role: OrganizationMemberRole.OWNER })
    );
  });

  it('rotates an existing PENDING owner invitation instead of creating a duplicate', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const existingPending = {
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'newowner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      tokenHash: 'old-hash',
      expiresAt: new Date(),
      invitedByUserId: ADMIN_ID,
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockInvitationFindOne.mockResolvedValue(existingPending);

    await organizationInvitationService.createOwnerInvitation(ORG_ID, ADMIN_ID, 'newowner@example.com');

    expect(existingPending.save).toHaveBeenCalledTimes(1);
    expect(mockInvitationCreate).not.toHaveBeenCalled();
  });

  it('rejects on a SUSPENDED organization (409)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ status: OrganizationStatus.SUSPENDED }));

    await expect(organizationInvitationService.createOwnerInvitation(ORG_ID, ADMIN_ID, 'x@example.com')).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

describe('OrganizationInvitationService.revokeOwnerInvitation / getLatestOwnerInvitation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('revokes a PENDING owner invitation with no organization-scoped permission check', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const invitation = {
      _id: 'inv1',
      organizationId: ORG_ID,
      role: OrganizationMemberRole.OWNER,
      email: 'newowner@example.com',
      invitedByUserId: ADMIN_ID,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockInvitationFindOne.mockResolvedValue(invitation);

    const result = await organizationInvitationService.revokeOwnerInvitation(ORG_ID, 'inv1');

    expect(invitation.save).toHaveBeenCalled();
    expect((result as any).status).toBe(OrganizationInvitationStatus.REVOKED);
  });

  it('is idempotent — revoking an already-revoked invitation returns success without erroring', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockInvitationFindOne.mockResolvedValue({
      _id: 'inv1',
      organizationId: ORG_ID,
      role: OrganizationMemberRole.OWNER,
      email: 'newowner@example.com',
      invitedByUserId: ADMIN_ID,
      status: OrganizationInvitationStatus.REVOKED,
      expiresAt: new Date(Date.now() + 100000),
    });

    const result = await organizationInvitationService.revokeOwnerInvitation(ORG_ID, 'inv1');
    expect((result as any).status).toBe(OrganizationInvitationStatus.REVOKED);
  });

  it('getLatestOwnerInvitation returns null when no OWNER-role invitation exists', async () => {
    mockInvitationFindOne.mockReturnValue({ sort: jest.fn().mockResolvedValue(null) });
    const result = await organizationInvitationService.getLatestOwnerInvitation(ORG_ID);
    expect(result).toBeNull();
  });
});

describe('OrganizationInvitationService.activateOwnerAccount (D2 — public, new owner)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sets the pre-created owner User\'s real password, marks it verified, confirms OWNER membership, and returns a login token', async () => {
    const invitation = {
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'newowner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
    };
    mockInvitationFindOne.mockResolvedValue(invitation);
    mockOrgFindById.mockResolvedValue(makeOrganization({ ownerUserId: { toString: () => NEW_OWNER_ID } }));

    const userDoc = {
      _id: { toString: () => NEW_OWNER_ID },
      email: 'newowner@example.com',
      password: 'old-random-password',
      isVerified: false,
      pendingPasswordActivation: true,
      save: jest.fn().mockResolvedValue(undefined),
      toJSON: jest.fn().mockReturnValue({
        _id: NEW_OWNER_ID,
        email: 'newowner@example.com',
        password: 'hashed',
        resetPasswordToken: 'x',
        emailVerificationTokenHash: 'y',
      }),
    };
    mockUserFindOne.mockResolvedValue(userDoc);
    mockMemberFindOne.mockResolvedValue({ _id: 'mem1', role: OrganizationMemberRole.OWNER, status: OrganizationMemberStatus.ACTIVE, joinedAt: new Date() });
    mockInvitationFindOneAndUpdate.mockResolvedValue(undefined);

    const result = await organizationInvitationService.activateOwnerAccount('raw-token', 'brandNewPassword123');

    expect(userDoc.password).toBe('brandNewPassword123');
    expect(userDoc.isVerified).toBe(true);
    expect(userDoc.pendingPasswordActivation).toBe(false);
    expect(userDoc.save).toHaveBeenCalled();
    expect(organizationMemberService.ensureOwnerMembership).toHaveBeenCalledWith(ORG_ID, NEW_OWNER_ID);
    expect(authSessionService.createSession).toHaveBeenCalled();
    expect(result.token).toBe('session-token');
    // Never leaks the password/reset-token/verification-token fields.
    expect(result.user).not.toHaveProperty('password');
    expect(result.user).not.toHaveProperty('resetPasswordToken');
    expect(result.user).not.toHaveProperty('emailVerificationTokenHash');
    // QA-BL-041: serialized through toJSON (the schema's private-field transform), not toObject.
    expect(userDoc.toJSON).toHaveBeenCalled();
  });

  // PR-LIFECYCLE-1: activateOwnerAccount was generalized in the Institute
  // People Management prompt to serve ANY invitation role (Owner, Trainer,
  // Recruiter) whose User is awaiting activation — despite its name, it is
  // no longer OWNER-only. This test previously (incorrectly) asserted the
  // OLD owner-only restriction; it was passing only because of unrelated
  // cross-test mock-object mutation (the shared `userDoc` from the test
  // above had already had `pendingPasswordActivation` flipped to false by
  // ITS OWN real execution), not because of any role check — a real
  // test-quality bug found and fixed here, with its own fresh mocks.
  it('activates a NON-OWNER (e.g. TRAINER) invitation exactly the same way as an OWNER one — the pendingPasswordActivation flag is the only gate, never the role', async () => {
    const invitation = {
      _id: 'inv2',
      organizationId: ORG_ID,
      email: 'newtrainer@example.com',
      role: OrganizationMemberRole.TRAINER,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
    };
    mockInvitationFindOne.mockResolvedValue(invitation);
    mockOrgFindById.mockResolvedValue(makeOrganization());

    const NEW_TRAINER_ID = '507f1f77bcf86cd799439ddd';
    const userDoc = {
      _id: { toString: () => NEW_TRAINER_ID },
      email: 'newtrainer@example.com',
      password: 'old-random-password',
      isVerified: false,
      pendingPasswordActivation: true,
      save: jest.fn().mockResolvedValue(undefined),
      toJSON: jest.fn().mockReturnValue({ _id: NEW_TRAINER_ID, email: 'newtrainer@example.com' }),
    };
    mockUserFindOne.mockResolvedValue(userDoc);
    // Non-owner branch of applyAcceptance: no existing membership yet (1st
    // call), then the post-create re-read finds the newly created row
    // (2nd call) — applyAcceptance re-reads rather than trusting the
    // branch taken, so both calls must be mocked distinctly.
    mockMemberFindOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: 'newmem1', role: OrganizationMemberRole.TRAINER, status: OrganizationMemberStatus.ACTIVE, joinedAt: new Date() });
    (OrganizationMember as any).create = jest.fn().mockResolvedValue({ _id: 'newmem1' });
    mockInvitationFindOneAndUpdate.mockResolvedValue(undefined);

    const result = await organizationInvitationService.activateOwnerAccount('raw-token', 'brandNewPassword123');

    expect(userDoc.password).toBe('brandNewPassword123');
    expect(userDoc.pendingPasswordActivation).toBe(false);
    expect(authSessionService.createSession).toHaveBeenCalled();
    expect(result.token).toBe('session-token');
    expect((OrganizationMember as any).create).toHaveBeenCalledWith(
      expect.objectContaining({ role: OrganizationMemberRole.TRAINER, userId: expect.anything() })
    );
  });

  it('loudly 500s (never silently succeeds) if the pre-created owner User is somehow missing', async () => {
    mockInvitationFindOne.mockResolvedValue({
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'ghost@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
    });
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockUserFindOne.mockResolvedValue(null);

    await expect(organizationInvitationService.activateOwnerAccount('raw-token', 'somePassword123')).rejects.toMatchObject({
      statusCode: 500,
    });
  });

  it('SECURITY — refuses to touch the password of an EXISTING owner (pendingPasswordActivation false/unset), even with a valid PENDING OWNER-invitation token, e.g. a stolen/shared/forwarded notification-invite link', async () => {
    const invitation = {
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'existingowner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
    };
    mockInvitationFindOne.mockResolvedValue(invitation);
    mockOrgFindById.mockResolvedValue(makeOrganization({ ownerUserId: { toString: () => OWNER_ID } }));

    const existingOwnerUser = {
      _id: { toString: () => OWNER_ID },
      email: 'existingowner@example.com',
      password: 'their-real-hashed-password',
      isVerified: true,
      pendingPasswordActivation: false,
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockUserFindOne.mockResolvedValue(existingOwnerUser);

    await expect(organizationInvitationService.activateOwnerAccount('raw-token', 'attackerChosenPassword123')).rejects.toMatchObject({
      statusCode: 400,
    });

    expect(existingOwnerUser.save).not.toHaveBeenCalled();
    expect(existingOwnerUser.password).toBe('their-real-hashed-password'); // untouched
  });

  it('rejects a token whose invitation is already ACCEPTED — no replay', async () => {
    mockInvitationFindOne.mockResolvedValue({
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'newowner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.ACCEPTED,
      expiresAt: new Date(Date.now() + 100000),
    });

    await expect(organizationInvitationService.activateOwnerAccount('raw-token', 'somePassword123')).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

describe('OrganizationInvitationService.acceptInvitation — OWNER-role branch (D3, existing owner)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('an existing owner accepting their OWNER invitation never has any password field touched — only confirms membership', async () => {
    const invitation = {
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'owner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
    };
    mockInvitationFindOne.mockResolvedValue(invitation);
    mockOrgFindById.mockResolvedValue(makeOrganization({ ownerUserId: { toString: () => OWNER_ID } }));
    mockMemberFindOne.mockResolvedValue({
      _id: 'mem1',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationMemberStatus.ACTIVE,
      joinedAt: new Date(),
    });
    mockInvitationFindOneAndUpdate.mockResolvedValue(undefined);

    const result = await organizationInvitationService.acceptInvitation('raw-token', OWNER_ID, 'owner@example.com');

    expect(organizationMemberService.ensureOwnerMembership).toHaveBeenCalledWith(ORG_ID, OWNER_ID);
    expect(mockUserFindOne).not.toHaveBeenCalled();
    expect((result as any).membership.role).toBe(OrganizationMemberRole.OWNER);
  });

  it('rejects if the accepting user no longer matches the organization\'s current owner (stale token after a transfer)', async () => {
    const invitation = {
      _id: 'inv1',
      organizationId: ORG_ID,
      email: 'oldowner@example.com',
      role: OrganizationMemberRole.OWNER,
      status: OrganizationInvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 100000),
    };
    mockInvitationFindOne.mockResolvedValue(invitation);
    // Organization's CURRENT owner is someone else now (a transfer happened).
    mockOrgFindById.mockResolvedValue(makeOrganization({ ownerUserId: { toString: () => NEW_OWNER_ID } }));

    await expect(organizationInvitationService.acceptInvitation('raw-token', OTHER_OWNER_ID, 'oldowner@example.com')).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});

describe('regression — createInvitation still fully rejects role === OWNER for the ordinary member-invite flow', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects before any DB lookup, exactly as before this refactor', async () => {
    await expect(
      organizationInvitationService.createInvitation(ORG_ID, OrganizationMemberRole.ADMIN, ADMIN_ID, {
        email: 'someone@example.com',
        role: OrganizationMemberRole.OWNER,
      })
    ).rejects.toMatchObject({ statusCode: 400, message: 'Cannot invite a user as owner' });

    expect(mockOrgFindById).not.toHaveBeenCalled();
  });
});
