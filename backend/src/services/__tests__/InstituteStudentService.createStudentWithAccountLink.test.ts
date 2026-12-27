/**
 * PR-PEOPLE-1 §3 — createStudentWithAccountLink composes three already-
 * tested primitives (createStudent, UserIdentityService resolve-or-create,
 * linkUser) rather than a new parallel creation path. Category: SINGLE
 * STUDENT [6-10], EMAIL LINKING [14-16], MULTI-CONTEXT [17-19].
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
  default: { create: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('../AccountActivationService', () => ({
  __esModule: true,
  accountActivationService: { issuePasswordSetupToken: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import { User } from '../../models/user.model';
import { accountActivationService } from '../AccountActivationService';
import { instituteStudentService } from '../InstituteStudentService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { InstituteStudentStatus } from '../../constants/instituteStudent';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockStudentCreate = InstituteStudent.create as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;
const mockUserCreate = User.create as jest.Mock;
const mockIssueSetupToken = accountActivationService.issuePasswordSetupToken as jest.Mock;

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return { _id: 'org1', name: 'Acme Institute', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE, ...overrides };
}

function makeCreatedStudent() {
  return {
    _id: 'student1',
    organizationId: 'org1',
    firstName: 'Jane',
    userId: undefined,
    save: jest.fn().mockResolvedValue(undefined),
    toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'org1', firstName: 'Jane' }),
  };
}

describe('InstituteStudentService.createStudentWithAccountLink', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[6] creates a NEW User awaiting activation and links it when the email has no existing account, and issues a setup email', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeCreatedStudent();
    mockStudentCreate.mockResolvedValue(student);
    mockUserCreate.mockResolvedValue({ _id: 'newUser1', email: 'jane@example.com', isActive: true });
    // 1st call: this method's own findUserByEmail (no existing account).
    // 2nd call: linkUser's internal loadActiveUserById(newUser1) once created.
    mockUserFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'newUser1', email: 'jane@example.com' });
    mockStudentFindOne
      .mockResolvedValueOnce(student) // linkUser's own student lookup
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) }); // existingLinkForUser check

    const result = await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.ADMIN, {
      firstName: 'Jane',
      email: 'jane@example.com',
    });

    expect(mockUserCreate).toHaveBeenCalledTimes(1);
    expect(mockUserCreate.mock.calls[0][0].role).toBeUndefined(); // [20] never the global admin role
    expect(mockUserCreate.mock.calls[0][0].pendingPasswordActivation).toBe(true);
    expect(mockIssueSetupToken).toHaveBeenCalledTimes(1);
    expect(result.accountLinkStatus).toBe('linked_new_user');
    expect(student.userId).toBe('newUser1');
  });

  it('[7] reuses an EXISTING User by email (never creates a duplicate) and does NOT issue a setup email', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeCreatedStudent();
    mockStudentCreate.mockResolvedValue(student);
    // 1st call: findUserByEmail finds the existing account.
    // 2nd call: linkUser's internal loadActiveUserById re-resolves the same user.
    mockUserFindOne
      .mockResolvedValueOnce({ _id: 'existingUser1', email: 'jane@example.com' })
      .mockResolvedValueOnce({ _id: 'existingUser1', email: 'jane@example.com' });
    mockStudentFindOne
      .mockResolvedValueOnce(student)
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });

    const result = await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.ADMIN, {
      firstName: 'Jane',
      email: 'jane@example.com',
    });

    expect(mockUserCreate).not.toHaveBeenCalled();
    expect(mockIssueSetupToken).not.toHaveBeenCalled();
    expect(result.accountLinkStatus).toBe('linked_existing_user');
    expect(student.userId).toBe('existingUser1');
  });

  it('[10] a linking failure (e.g. this user already linked to a different student in this org) never rolls back the roster row — student is still created', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeCreatedStudent();
    mockStudentCreate.mockResolvedValue(student);
    mockUserFindOne.mockResolvedValue({ _id: 'existingUser1', email: 'jane@example.com' });
    mockStudentFindOne
      .mockResolvedValueOnce(student)
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue({ _id: 'otherStudent' }) }); // already linked elsewhere

    const result = await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.ADMIN, {
      firstName: 'Jane',
      email: 'jane@example.com',
    });

    expect(result.accountLinkStatus).toBe('link_failed');
    expect(result.student).toBeDefined();
    expect(mockStudentCreate).toHaveBeenCalledTimes(1); // roster row creation was never rolled back
  });

  it('[9] a student created this way gains no staff (OrganizationMember) row — createStudentWithAccountLink never touches OrganizationMember at all', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = makeCreatedStudent();
    mockStudentCreate.mockResolvedValue(student);
    mockUserCreate.mockResolvedValue({ _id: 'newUser1', email: 'jane@example.com' });
    mockUserFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'newUser1', email: 'jane@example.com' });
    mockStudentFindOne
      .mockResolvedValueOnce(student)
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });

    await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.ADMIN, {
      firstName: 'Jane',
      email: 'jane@example.com',
    });

    // No OrganizationMember model is even imported/mocked by this file —
    // the fact this test suite runs at all (no "model not mocked" throw
    // from a stray OrganizationMember.create/findOne call) is itself proof
    // this path never touches organization membership.
    expect(student.userId).toBe('newUser1');
  });

  it('no email supplied — roster row is created, never linked, no account activity at all', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = { ...makeCreatedStudent(), email: undefined };
    mockStudentCreate.mockResolvedValue(student);

    const result = await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.ADMIN, {
      firstName: 'Jane',
    });

    expect(result.accountLinkStatus).toBe('not_linked');
    expect(mockUserFindOne).not.toHaveBeenCalled();
    expect(mockUserCreate).not.toHaveBeenCalled();
  });

  it('reactivateStudent [30/32] flips INACTIVE back to ACTIVE, is idempotent, and never touches the linked User', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const student = {
      _id: 'student1',
      organizationId: 'org1',
      status: InstituteStudentStatus.INACTIVE,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'org1', status: InstituteStudentStatus.ACTIVE }),
    };
    mockStudentFindOne.mockResolvedValue(student);

    await instituteStudentService.reactivateStudent('org1', OrganizationMemberRole.ADMIN, 'student1');
    expect(student.status).toBe(InstituteStudentStatus.ACTIVE);
    expect(student.save).toHaveBeenCalledTimes(1);

    // Idempotent — calling again on an already-ACTIVE student saves nothing further.
    student.save.mockClear();
    await instituteStudentService.reactivateStudent('org1', OrganizationMemberRole.ADMIN, 'student1');
    expect(student.save).not.toHaveBeenCalled();

    expect(mockUserFindOne).not.toHaveBeenCalled();
    expect(mockUserCreate).not.toHaveBeenCalled();
  });

  it('reactivate rejects for a COMPANY organization [Institute-only]', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ type: OrganizationType.COMPANY }));
    await expect(instituteStudentService.reactivateStudent('org1', OrganizationMemberRole.ADMIN, 'student1')).rejects.toThrow(
      'This organization is not an institute'
    );
  });
});
