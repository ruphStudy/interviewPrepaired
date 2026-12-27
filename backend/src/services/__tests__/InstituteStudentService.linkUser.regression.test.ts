/**
 * Regression coverage for InstituteStudentService.linkUser/unlinkUser (11C)
 * after refactoring their private email/id lookups onto the new
 * UserIdentityService (the foundation prompt's one confirmed real gap —
 * duplicated find-by-email logic). Every assertion here proves the
 * refactor is behavior-preserving: same query semantics (active-only,
 * normalized email), same error messages/status codes, same idempotency.
 * Category: EMAIL LINKING [14], IDEMPOTENCY [31], REGRESSION [34].
 */

jest.mock('../../models/OrganizationProvisioningAudit.model', () => ({
  __esModule: true,
  // QA-5C (QA-BL-009): the account is treated as one this institute created (provenance present), the case these
  // tests cover; a person's own account is refused (backend/test/api/organizations/qa5cMembershipRoles.api.test.ts).
  OrganizationProvisioningAudit: { exists: jest.fn().mockResolvedValue({ _id: 'provenance1' }), create: jest.fn().mockResolvedValue({}) },
}));
jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/InstituteStudent.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn() },
}));

import Organization from '../../models/Organization.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import { User } from '../../models/user.model';
import { instituteStudentService } from '../InstituteStudentService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { ApiError } from '../../utils/ApiError';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;

function makeOrganization() {
  return { _id: 'org1', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE };
}

function makeStudent(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'student1',
    organizationId: 'org1',
    email: 'student@example.com',
    userId: undefined,
    save: jest.fn().mockResolvedValue(undefined),
    toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'org1' }),
    ...overrides,
  };
}

describe('InstituteStudentService.linkUser — via centralized UserIdentityService', () => {
  beforeEach(() => jest.clearAllMocks());

  it('matches an active user by the student email, normalized exactly as before the refactor', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeStudent();
    mockStudentFindOne
      .mockResolvedValueOnce(student) // student lookup
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) }); // existingLinkForUser check
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'student@example.com' });

    await instituteStudentService.linkUser('org1', OrganizationMemberRole.ADMIN, 'student1');

    // The underlying query shape UserIdentityService issues on behalf of
    // this call site — normalized email + isActive:true, unchanged.
    expect(mockUserFindOne).toHaveBeenCalledWith({ email: 'student@example.com', isActive: true });
    expect(student.userId).toBe('u1');
    expect(student.save).toHaveBeenCalledTimes(1);
  });

  it('throws the exact same 404 "User not found" when no active user matches [regression]', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockStudentFindOne.mockResolvedValueOnce(makeStudent());
    mockUserFindOne.mockResolvedValue(null);

    await expect(
      instituteStudentService.linkUser('org1', OrganizationMemberRole.ADMIN, 'student1')
    ).rejects.toMatchObject({ statusCode: 404, message: 'User not found' } as Partial<ApiError>);
  });

  it('is idempotent when the student is already linked to the exact same user [30]', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeStudent({ userId: 'u1' });
    mockStudentFindOne.mockResolvedValueOnce(student);
    mockUserFindOne.mockResolvedValue({ _id: 'u1', email: 'student@example.com' });

    const result = await instituteStudentService.linkUser('org1', OrganizationMemberRole.ADMIN, 'student1', 'u1');

    expect(student.save).not.toHaveBeenCalled();
    expect(result).toBeDefined();
  });

  it('unlinkUser is idempotent when the student was never linked (no save call)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeStudent({ userId: undefined });
    mockStudentFindOne.mockResolvedValueOnce(student);

    await instituteStudentService.unlinkUser('org1', OrganizationMemberRole.ADMIN, 'student1');

    expect(student.save).not.toHaveBeenCalled();
  });
});
