/**
 * PR-E2E-1 §28 — "Student added" and "Candidate added" were in the audit
 * action enum but never actually emitted anywhere (confirmed via a
 * grep-for-usage sweep during this final verification pass) — a real gap,
 * fixed here. Also covers the companion finding: the single "Add Student"
 * endpoint had never been wired to the account-linking logic built for the
 * bulk-import path (createStudentWithAccountLink existed but was
 * unreachable from any controller). Category: AUDIT [28], REGRESSION.
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/InstituteStudent.model', () => ({
  __esModule: true,
  default: { create: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { create: jest.fn() },
}));
jest.mock('../UserIdentityService', () => {
  const actual = jest.requireActual('../UserIdentityService');
  return { __esModule: true, userIdentityService: { findUserByEmail: jest.fn(), createUserAwaitingActivation: jest.fn() }, normalizeEmail: actual.normalizeEmail };
});
jest.mock('../AccountActivationService', () => ({
  __esModule: true,
  accountActivationService: { issuePasswordSetupToken: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import { userIdentityService } from '../UserIdentityService';
import { organizationProvisioningAuditService } from '../OrganizationProvisioningAuditService';
import { instituteStudentService } from '../InstituteStudentService';
import { employerCandidateService } from '../EmployerCandidateService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { EmployerCandidateSource, EmployerCandidateStatus } from '../../constants/employerCandidate';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockStudentCreate = InstituteStudent.create as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockCandidateCreate = EmployerCandidate.create as jest.Mock;
const mockFindUserByEmail = userIdentityService.findUserByEmail as jest.Mock;
const mockAuditRecord = organizationProvisioningAuditService.record as jest.Mock;

describe('[28] InstituteStudentService — student_added audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('createStudent (and therefore createStudentWithAccountLink, the now-wired single-add path) audits student_added', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'org1', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE });
    mockStudentCreate.mockResolvedValue({
      _id: { toString: () => 'student1' },
      toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'org1' }),
    });

    await instituteStudentService.createStudent('org1', OrganizationMemberRole.OWNER, { firstName: 'Jane' }, 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'student_added',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: 'org1', metadata: expect.objectContaining({ studentId: 'student1' }) })
    );
  });

  it('createStudentWithAccountLink threads actorUserId through to the same student_added audit', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'org1', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE });
    const student = {
      _id: { toString: () => 'student1' },
      organizationId: 'org1',
      userId: undefined,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'org1' }),
    };
    mockStudentCreate.mockResolvedValue(student);
    mockFindUserByEmail.mockResolvedValue(null);
    (userIdentityService.createUserAwaitingActivation as jest.Mock).mockResolvedValue({ _id: { toString: () => 'user1' }, email: 'jane@example.com' });
    mockStudentFindOne.mockResolvedValueOnce(student).mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });

    await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.OWNER, { firstName: 'Jane', email: 'jane@example.com' }, 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith('student_added', expect.objectContaining({ actorUserId: 'actor1' }));
  });
});

describe('[28] EmployerCandidateService — candidate_added audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('createCandidate audits candidate_added with actor/org/metadata', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'org1', type: OrganizationType.COMPANY, status: OrganizationStatus.ACTIVE });
    mockCandidateCreate.mockResolvedValue({
      _id: { toString: () => 'candidate1' },
      toObject: jest.fn().mockReturnValue({ _id: 'candidate1', organizationId: 'org1', createdByMembershipId: 'm1', status: EmployerCandidateStatus.ACTIVE, source: EmployerCandidateSource.MANUAL }),
    });

    await employerCandidateService.createCandidate(
      'org1',
      OrganizationMemberRole.OWNER,
      '507f1f77bcf86cd799439103',
      { firstName: 'John', lastName: 'Doe', email: 'john@example.com' },
      'actor1'
    );

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'candidate_added',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: 'org1', metadata: expect.objectContaining({ candidateId: 'candidate1' }) })
    );
  });
});
