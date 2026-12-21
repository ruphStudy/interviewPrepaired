/**
 * D6 coverage — a SUSPENDED organization blocks every mutating
 * (`:update`/`:manage`) organization-scoped permission with 409, identically
 * across the single `requireOrganizationPermission`/`requireOrganizationOwner`
 * choke point virtually every organization-scoped route in the app passes
 * through — but a `:view` permission must keep working (reads/history stay
 * available, matching the existing ARCHIVED read/write asymmetry). Mirrors
 * organizationAccess.foundation.test.ts's exact mocking pattern.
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
import { OrganizationStatus } from '../../constants/organization';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;

const USER_A = '507f1f77bcf86cd799439011';
const USER_B = '507f1f77bcf86cd799439022';

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeReq(params: Record<string, string>, userId: string) {
  return { params, body: {}, query: {}, user: { id: userId } } as any;
}

describe('requireOrganizationPermission — SUSPENDED organization (D6)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('blocks a MANAGE (mutating) permission with 409 when the organization is SUSPENDED', async () => {
    mockOrgFindById.mockResolvedValue({
      _id: 'orgA',
      ownerUserId: { toString: () => USER_B },
      status: OrganizationStatus.SUSPENDED,
    });
    mockMemberFindOne.mockResolvedValue({ role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });

    const next = jest.fn();
    requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE)(makeReq({ organizationId: 'orgA' }, USER_A), {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 409 }));
  });

  it('blocks ORGANIZATION_UPDATE with 409 when SUSPENDED', async () => {
    mockOrgFindById.mockResolvedValue({
      _id: 'orgA',
      ownerUserId: { toString: () => USER_B },
      status: OrganizationStatus.SUSPENDED,
    });
    mockMemberFindOne.mockResolvedValue({ role: OrganizationMemberRole.OWNER, status: OrganizationMemberStatus.ACTIVE });

    const next = jest.fn();
    requireOrganizationPermission(OrganizationPermission.ORGANIZATION_UPDATE)(
      makeReq({ organizationId: 'orgA' }, USER_A),
      {} as any,
      next
    );
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 409 }));
  });

  it('still allows a VIEW (read-only) permission when the organization is SUSPENDED — reads/history are preserved', async () => {
    mockOrgFindById.mockResolvedValue({
      _id: 'orgA',
      ownerUserId: { toString: () => USER_B },
      status: OrganizationStatus.SUSPENDED,
    });
    mockMemberFindOne.mockResolvedValue({ role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });

    const next = jest.fn();
    requireOrganizationPermission(OrganizationPermission.ORGANIZATION_VIEW)(
      makeReq({ organizationId: 'orgA' }, USER_A),
      {} as any,
      next
    );
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith();
  });

  it('MEMBERS_VIEW also stays allowed when SUSPENDED', async () => {
    mockOrgFindById.mockResolvedValue({
      _id: 'orgA',
      ownerUserId: { toString: () => USER_B },
      status: OrganizationStatus.SUSPENDED,
    });
    mockMemberFindOne.mockResolvedValue({ role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });

    const next = jest.fn();
    requireOrganizationPermission(OrganizationPermission.MEMBERS_VIEW)(makeReq({ organizationId: 'orgA' }, USER_A), {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith();
  });

  it('a plain ACTIVE organization is unaffected — MANAGE still succeeds', async () => {
    mockOrgFindById.mockResolvedValue({
      _id: 'orgA',
      ownerUserId: { toString: () => USER_B },
      status: OrganizationStatus.ACTIVE,
    });
    mockMemberFindOne.mockResolvedValue({ role: OrganizationMemberRole.ADMIN, status: OrganizationMemberStatus.ACTIVE });

    const next = jest.fn();
    requireOrganizationPermission(OrganizationPermission.MEMBERS_MANAGE)(makeReq({ organizationId: 'orgA' }, USER_A), {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith();
  });
});

describe('requireOrganizationOwner — SUSPENDED organization (D6)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('blocks the actual OWNER with 409 when the organization is SUSPENDED', async () => {
    mockOrgFindById.mockResolvedValue({
      _id: 'orgA',
      ownerUserId: { toString: () => USER_A },
      status: OrganizationStatus.SUSPENDED,
    });
    mockMemberFindOne.mockResolvedValue({ role: OrganizationMemberRole.OWNER, status: OrganizationMemberStatus.ACTIVE });

    const next = jest.fn();
    requireOrganizationOwner()(makeReq({ organizationId: 'orgA' }, USER_A), {} as any, next);
    await flushMicrotasks();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 409 }));
  });
});
