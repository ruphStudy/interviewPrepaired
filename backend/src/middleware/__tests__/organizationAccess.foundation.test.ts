/**
 * TENANT ISOLATION [24-26] and PRIVILEGE ESCALATION [22-23] coverage for
 * organizationAccess.ts. `resolveOrganizationContext` (shared by every
 * guard here) resolves `organizationId` ONLY from the trusted Express
 * route param — never body/query/header — this is the codebase's own
 * stated tenant-isolation invariant; these tests prove it holds, and also
 * exercise the new, additive `requireOrganizationOwner` guard (unused by
 * any existing route — built and unit-tested as foundation-only
 * infrastructure per the master prompt).
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../services/OrganizationMemberService', () => ({
  __esModule: true,
  organizationMemberService: { ensureOwnerMembership: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import { requireOrganizationPermission, requireOrganizationOwner } from '../organizationAccess';
import { OrganizationPermission } from '../../constants/organizationPermissions';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;

const USER_A = '507f1f77bcf86cd799439011';
const USER_B = '507f1f77bcf86cd799439022';

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeReq(params: Record<string, string>, userId: string, extra: Record<string, unknown> = {}) {
  return {
    params,
    body: {},
    query: {},
    user: { id: userId },
    ...extra,
  } as any;
}

describe('resolveOrganizationContext — tenant isolation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[24] resolves organizationId ONLY from the route param, ignoring a conflicting body.organizationId', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'orgA', ownerUserId: { toString: () => USER_B } });
    mockMemberFindOne.mockResolvedValue({
      role: OrganizationMemberRole.ADMIN,
      status: OrganizationMemberStatus.ACTIVE,
    });

    const req = makeReq({ organizationId: 'orgA' }, USER_A, {
      body: { organizationId: 'orgB-attacker-supplied' },
      query: { organizationId: 'orgC-attacker-supplied' },
    });
    const next = jest.fn();

    requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW)(req, {} as any, next);
    await flushMicrotasks();

    expect(mockOrgFindById).toHaveBeenCalledWith('orgA');
    expect(mockOrgFindById).not.toHaveBeenCalledWith('orgB-attacker-supplied');
    expect(mockOrgFindById).not.toHaveBeenCalledWith('orgC-attacker-supplied');
  });

  it('[25] a caller who OWNS org A gets 403 for a route scoped to org B where they have no membership', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'orgB', ownerUserId: { toString: () => USER_B } });
    mockMemberFindOne.mockResolvedValue(null); // not a member of orgB

    const req = makeReq({ organizationId: 'orgB' }, USER_A); // USER_A owns a DIFFERENT org, not this one
    const next = jest.fn();

    requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW)(req, {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
  });

  it('[26] denies (403) a caller who IS an active member of the exact org but lacks the required permission', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'orgA', ownerUserId: { toString: () => USER_B } });
    mockMemberFindOne.mockResolvedValue({
      role: OrganizationMemberRole.MEMBER, // MEMBER has no MEMBERS_MANAGE permission
      status: OrganizationMemberStatus.ACTIVE,
    });

    const req = makeReq({ organizationId: 'orgA' }, USER_A);
    const next = jest.fn();

    requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE)(req, {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
  });

  it('grants access when the active member DOES hold the required permission', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'orgA', ownerUserId: { toString: () => USER_B } });
    mockMemberFindOne.mockResolvedValue({
      role: OrganizationMemberRole.ADMIN,
      status: OrganizationMemberStatus.ACTIVE,
    });

    const req = makeReq({ organizationId: 'orgA' }, USER_A);
    const next = jest.fn();

    requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE)(req, {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith();
    expect(req.organizationContext.organizationId).toBe('orgA');
  });
});

describe('requireOrganizationOwner — additive, foundation-only guard (not wired to any existing route)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[22] denies an ADMIN-role member even though ADMIN holds every operational permission in the 8C matrix', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'orgA', ownerUserId: { toString: () => USER_B } });
    mockMemberFindOne.mockResolvedValue({
      role: OrganizationMemberRole.ADMIN,
      status: OrganizationMemberStatus.ACTIVE,
    });

    const req = makeReq({ organizationId: 'orgA' }, USER_A);
    const next = jest.fn();

    requireOrganizationOwner()(req, {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
  });

  it('[23] allows the actual OWNER (role OWNER)', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'orgA', ownerUserId: { toString: () => USER_A } });
    mockMemberFindOne.mockResolvedValue({
      role: OrganizationMemberRole.OWNER,
      status: OrganizationMemberStatus.ACTIVE,
    });

    const req = makeReq({ organizationId: 'orgA' }, USER_A);
    const next = jest.fn();

    requireOrganizationOwner()(req, {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith();
  });
});
