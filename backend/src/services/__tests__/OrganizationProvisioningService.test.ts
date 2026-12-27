/**
 * D1/D4/D5/D6 coverage for OrganizationProvisioningService — Super Admin
 * organization+owner creation (new vs. existing owner, idempotency),
 * suspend/reactivate transitions, and owner transfer. Mirrors this
 * codebase's established service-unit-test mocking convention (mock every
 * model/collaborator, exercise the service's own logic in isolation).
 */

// Phase 2C (QA-BL-080/057): the service also builds an unsaved validation probe (`new Organization(...).validate()`)
// and switches ownership with a conditional findOneAndUpdate; the mock supports both.
jest.mock('../../models/Organization.model', () => {
  const Organization: any = jest.fn().mockImplementation(() => ({ validate: jest.fn().mockResolvedValue(undefined) }));
  Object.assign(Organization, { findById: jest.fn(), find: jest.fn(), countDocuments: jest.fn(), findOneAndUpdate: jest.fn(), exists: jest.fn() });
  return { __esModule: true, default: Organization };
});
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOneAndUpdate: jest.fn(), exists: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), findById: jest.fn(), create: jest.fn(), deleteOne: jest.fn() },
}));
jest.mock('../../models/OrganizationProvisioningAudit.model', () => ({
  __esModule: true,
  OrganizationProvisioningAudit: { create: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn().mockResolvedValue({}) },
}));
jest.mock('../OrganizationService', () => ({
  __esModule: true,
  organizationService: { createOrganization: jest.fn() },
}));
jest.mock('../OrganizationMemberService', () => ({
  __esModule: true,
  organizationMemberService: { ensureOwnerMembership: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../OrganizationInvitationService', () => ({
  __esModule: true,
  organizationInvitationService: {
    createOwnerInvitation: jest.fn(),
    getLatestOwnerInvitation: jest.fn(),
    revokeOwnerInvitation: jest.fn(),
  },
}));
// QA-BL-130: reactivation queues the release of held evaluations (dynamic import of InterviewService).
const mockEnqueueHeldEvaluationReleases = jest.fn().mockResolvedValue(undefined);
jest.mock('../InterviewService', () => ({
  __esModule: true,
  default: { enqueueHeldEvaluationReleases: (...args: unknown[]) => mockEnqueueHeldEvaluationReleases(...args) },
}));
jest.mock('../OrganizationSubscriptionService', () => ({
  __esModule: true,
  organizationSubscriptionService: { activateFromContract: jest.fn(), getCurrentSubscription: jest.fn().mockResolvedValue(null) },
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import { User } from '../../models/user.model';
import { OrganizationProvisioningAudit } from '../../models/OrganizationProvisioningAudit.model';
import { organizationService } from '../OrganizationService';
import { organizationMemberService } from '../OrganizationMemberService';
import { organizationInvitationService } from '../OrganizationInvitationService';
import { organizationProvisioningService } from '../OrganizationProvisioningService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOneAndUpdate = OrganizationMember.findOneAndUpdate as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;
const mockUserCreate = User.create as jest.Mock;
const mockAuditCreate = OrganizationProvisioningAudit.create as jest.Mock;
const mockAuditFindOne = OrganizationProvisioningAudit.findOne as jest.Mock;
const mockCreateOrganization = organizationService.createOrganization as jest.Mock;
const mockCreateOwnerInvitation = organizationInvitationService.createOwnerInvitation as jest.Mock;
const mockGetLatestOwnerInvitation = organizationInvitationService.getLatestOwnerInvitation as jest.Mock;

const ADMIN_ID = '507f1f77bcf86cd799439011';
const ORG_ID = '507f1f77bcf86cd799439bbb';
const OWNER_ID = '507f1f77bcf86cd799439aaa';

function makeAuditRow(overrides: Record<string, unknown> = {}) {
  return {
    status: 'pending',
    metadata: {},
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('OrganizationProvisioningService.createOrganizationWithOwner', () => {
  beforeEach(() => jest.clearAllMocks());

  it('D5 — requires a non-empty idempotencyKey', async () => {
    await expect(
      organizationProvisioningService.createOrganizationWithOwner(
        { name: 'Acme', type: OrganizationType.INSTITUTE, ownerEmail: 'a@example.com', idempotencyKey: '' },
        ADMIN_ID
      )
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('D2 — creates a NEW User (unknown random password, isVerified false, role never admin) when the owner email has no existing account', async () => {
    const auditRow = makeAuditRow();
    mockAuditCreate.mockResolvedValue(auditRow);
    mockUserFindOne.mockResolvedValue(null);
    mockUserCreate.mockResolvedValue({ _id: { toString: () => OWNER_ID }, email: 'new@example.com' });
    mockCreateOrganization.mockResolvedValue({ id: ORG_ID, name: 'Acme', slug: 'acme', type: OrganizationType.INSTITUTE });
    mockCreateOwnerInvitation.mockResolvedValue({ invitation: { id: 'inv1', status: 'pending' }, token: 'raw-token' });

    const result = await organizationProvisioningService.createOrganizationWithOwner(
      { name: 'Acme', type: OrganizationType.INSTITUTE, ownerEmail: 'New@Example.com', idempotencyKey: 'key-1' },
      ADMIN_ID
    );

    expect(mockUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'new@example.com', isVerified: false, pendingPasswordActivation: true })
    );
    const createdUserArgs = mockUserCreate.mock.calls[0][0];
    expect(createdUserArgs.role).toBeUndefined(); // never explicitly grants global admin
    expect(createdUserArgs.password).toEqual(expect.any(String));
    expect(createdUserArgs.password.length).toBeGreaterThanOrEqual(32); // crypto.randomBytes(32).toString('hex')

    // D1 — ownership set synchronously: org created FOR this owner, then membership ensured, in the same call.
    expect(mockCreateOrganization).toHaveBeenCalledWith(expect.objectContaining({ userId: OWNER_ID }));
    expect(organizationMemberService.ensureOwnerMembership).toHaveBeenCalledWith(ORG_ID, OWNER_ID);
    expect(mockCreateOwnerInvitation).toHaveBeenCalledWith(ORG_ID, ADMIN_ID, 'new@example.com');

    expect((result.owner as any).isNewOwner).toBe(true);
    expect(auditRow.status).toBe('success');
  });

  it('D3 — resolves (never duplicates) an EXISTING User by email and never sets/touches its password', async () => {
    const auditRow = makeAuditRow();
    mockAuditCreate.mockResolvedValue(auditRow);
    const existingUser = { _id: { toString: () => OWNER_ID }, email: 'existing@example.com', password: 'already-hashed' };
    mockUserFindOne.mockResolvedValue(existingUser);
    mockCreateOrganization.mockResolvedValue({ id: ORG_ID, name: 'Acme', slug: 'acme', type: OrganizationType.COMPANY });
    mockCreateOwnerInvitation.mockResolvedValue({ invitation: { id: 'inv1', status: 'pending' }, token: 'raw-token' });

    const result = await organizationProvisioningService.createOrganizationWithOwner(
      { name: 'Acme Co', type: OrganizationType.COMPANY, ownerEmail: 'existing@example.com', idempotencyKey: 'key-2' },
      ADMIN_ID
    );

    expect(mockUserCreate).not.toHaveBeenCalled();
    expect(existingUser.password).toBe('already-hashed'); // untouched
    expect((result.owner as any).isNewOwner).toBe(false);
  });

  it('D5 — a retried request with the SAME idempotencyKey returns the original result instead of creating a duplicate', async () => {
    const dupError: any = new Error('duplicate key');
    dupError.code = 11000;
    mockAuditCreate.mockRejectedValue(dupError);
    mockAuditFindOne.mockResolvedValue({ organizationId: { toString: () => ORG_ID }, status: 'success' });

    // getOrganizationDetail path
    mockOrgFindById.mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({ _id: ORG_ID, name: 'Acme', slug: 'acme', type: 'institute', status: 'active', ownerUserId: OWNER_ID }),
    });
    mockGetLatestOwnerInvitation.mockResolvedValue(null);

    const result = await organizationProvisioningService.createOrganizationWithOwner(
      { name: 'Acme', type: OrganizationType.INSTITUTE, ownerEmail: 'new@example.com', idempotencyKey: 'same-key' },
      ADMIN_ID
    );

    expect(mockCreateOrganization).not.toHaveBeenCalled();
    // Same response SHAPE as a fresh creation — {organization, owner, invitation}.
    expect((result.organization as any).id).toBe(ORG_ID);
    expect(result.owner).toBeDefined();
  });

  it('D5 — a concurrent/in-flight request with the SAME key (no organizationId recorded yet) is rejected with 409, never silently creates a second organization', async () => {
    const dupError: any = new Error('duplicate key');
    dupError.code = 11000;
    mockAuditCreate.mockRejectedValue(dupError);
    mockAuditFindOne.mockResolvedValue({ status: 'pending' }); // still in flight, no organizationId yet

    await expect(
      organizationProvisioningService.createOrganizationWithOwner(
        { name: 'Acme', type: OrganizationType.INSTITUTE, ownerEmail: 'new@example.com', idempotencyKey: 'in-flight-key' },
        ADMIN_ID
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mockCreateOrganization).not.toHaveBeenCalled();
  });

  it('marks the audit row failed (never silently swallowed) if organization creation itself throws', async () => {
    const auditRow = makeAuditRow();
    mockAuditCreate.mockResolvedValue(auditRow);
    mockUserFindOne.mockResolvedValue({ _id: { toString: () => OWNER_ID }, email: 'x@example.com' });
    mockCreateOrganization.mockRejectedValue(new Error('boom'));

    await expect(
      organizationProvisioningService.createOrganizationWithOwner(
        { name: 'Acme', type: OrganizationType.INSTITUTE, ownerEmail: 'x@example.com', idempotencyKey: 'key-3' },
        ADMIN_ID
      )
    ).rejects.toThrow('boom');

    // Phase 2C (QA-BL-080): the failure is recorded with an atomic update of the claim row (so a retry can reclaim it).
    expect(OrganizationProvisioningAudit.updateOne).toHaveBeenCalledWith({ _id: (auditRow as { _id?: unknown })._id }, { $set: { status: 'failed' } });
  });
});

describe('OrganizationProvisioningService.suspendOrganization / reactivateOrganization (D6)', () => {
  beforeEach(() => jest.clearAllMocks());

  function makeOrgDoc(status: OrganizationStatus) {
    return {
      _id: ORG_ID,
      status,
      ownerUserId: { toString: () => OWNER_ID },
      save: jest.fn().mockResolvedValue(undefined),
      set: jest.fn(),
      toObject: jest.fn(function (this: any) {
        return { _id: this._id, status: this.status, ownerUserId: this.ownerUserId };
      }),
    };
  }

  it('suspends an ACTIVE organization', async () => {
    const org = makeOrgDoc(OrganizationStatus.ACTIVE);
    mockOrgFindById.mockResolvedValue(org);

    await organizationProvisioningService.suspendOrganization(ORG_ID, ADMIN_ID);

    expect(org.status).toBe(OrganizationStatus.SUSPENDED);
    expect(org.save).toHaveBeenCalled();
  });

  it('is idempotent — suspending an already-SUSPENDED organization is a no-op (no extra save)', async () => {
    const org = makeOrgDoc(OrganizationStatus.SUSPENDED);
    mockOrgFindById.mockResolvedValue(org);

    await organizationProvisioningService.suspendOrganization(ORG_ID, ADMIN_ID);

    expect(org.save).not.toHaveBeenCalled();
  });

  it('rejects suspending an ARCHIVED organization', async () => {
    const org = makeOrgDoc(OrganizationStatus.ARCHIVED);
    mockOrgFindById.mockResolvedValue(org);

    await expect(organizationProvisioningService.suspendOrganization(ORG_ID, ADMIN_ID)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('reactivates a SUSPENDED organization back to ACTIVE', async () => {
    const org = makeOrgDoc(OrganizationStatus.SUSPENDED);
    mockOrgFindById.mockResolvedValue(org);

    await organizationProvisioningService.reactivateOrganization(ORG_ID, ADMIN_ID);

    expect(org.status).toBe(OrganizationStatus.ACTIVE);
    expect(org.save).toHaveBeenCalled();
    // QA-BL-130: work held while suspended is queued for release exactly once.
    expect(mockEnqueueHeldEvaluationReleases).toHaveBeenCalledTimes(1);
    expect(mockEnqueueHeldEvaluationReleases).toHaveBeenCalledWith(ORG_ID);
  });

  it('rejects reactivating an ARCHIVED organization', async () => {
    const org = makeOrgDoc(OrganizationStatus.ARCHIVED);
    mockOrgFindById.mockResolvedValue(org);

    await expect(organizationProvisioningService.reactivateOrganization(ORG_ID, ADMIN_ID)).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('OrganizationProvisioningService.changeOwner (D4)', () => {
  beforeEach(() => jest.clearAllMocks());

  function makeOrgDoc(ownerUserId: string, status: OrganizationStatus = OrganizationStatus.ACTIVE) {
    return {
      _id: ORG_ID,
      status,
      ownerUserId: { toString: () => ownerUserId },
      save: jest.fn().mockResolvedValue(undefined),
      set: jest.fn(),
      toObject: jest.fn(function (this: any) {
        return { _id: this._id, status: this.status, ownerUserId: this.ownerUserId };
      }),
    };
  }

  it('is idempotent (no side effects) when the target email already belongs to the current owner', async () => {
    const org = makeOrgDoc(OWNER_ID);
    mockOrgFindById.mockResolvedValue(org);
    mockUserFindOne.mockResolvedValue({ _id: { toString: () => OWNER_ID }, email: 'owner@example.com' });

    await organizationProvisioningService.changeOwner(ORG_ID, ADMIN_ID, { newOwnerEmail: 'owner@example.com' });

    expect(org.save).not.toHaveBeenCalled();
    expect(organizationMemberService.ensureOwnerMembership).not.toHaveBeenCalled();
    expect(mockCreateOwnerInvitation).not.toHaveBeenCalled();
  });

  it('transfers to a NEW owner: creates the User, updates ownerUserId, ensures new OWNER membership, downgrades the previous owner to ADMIN (never removes them)', async () => {
    const org = makeOrgDoc(OWNER_ID);
    mockOrgFindById.mockResolvedValue(org);
    mockUserFindOne.mockResolvedValue(null);
    const NEW_OWNER_ID = '507f1f77bcf86cd799439ccc';
    mockUserCreate.mockResolvedValue({ _id: { toString: () => NEW_OWNER_ID }, email: 'newowner@example.com' });
    mockCreateOwnerInvitation.mockResolvedValue({ invitation: { id: 'inv1' }, token: 'raw' });
    (Organization.findOneAndUpdate as jest.Mock).mockResolvedValue({ updatedAt: new Date() });

    await organizationProvisioningService.changeOwner(ORG_ID, ADMIN_ID, { newOwnerEmail: 'newowner@example.com' });

    expect(org.ownerUserId.toString()).toBe(NEW_OWNER_ID);
    // Phase 2C (QA-BL-057): the switch is one conditional update (still active, still the same owner), not a save.
    expect(Organization.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: ORG_ID, status: OrganizationStatus.ACTIVE }),
      { $set: { ownerUserId: expect.anything() } },
      { new: true }
    );
    expect(organizationMemberService.ensureOwnerMembership).toHaveBeenCalledWith(ORG_ID, NEW_OWNER_ID);
    expect(mockMemberFindOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG_ID, role: OrganizationMemberRole.OWNER }),
      expect.objectContaining({ $set: { role: OrganizationMemberRole.ADMIN } })
    );
    expect(mockCreateOwnerInvitation).toHaveBeenCalledWith(ORG_ID, ADMIN_ID, 'newowner@example.com');
  });

  it('rejects transferring ownership of an ARCHIVED organization', async () => {
    const org = makeOrgDoc(OWNER_ID, OrganizationStatus.ARCHIVED);
    mockOrgFindById.mockResolvedValue(org);

    await expect(
      organizationProvisioningService.changeOwner(ORG_ID, ADMIN_ID, { newOwnerEmail: 'x@example.com' })
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
