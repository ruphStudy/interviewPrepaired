/**
 * PR-LIFECYCLE-1 §19 — disable/reactivate of a Trainer/Recruiter
 * (OrganizationMemberService), Student (InstituteStudentService), and
 * Candidate (EmployerCandidateService) must all be audited. A real gap
 * found while implementing this prompt: none of these three previously
 * wrote ANY audit event. Category: AUDIT [48-51].
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn().mockResolvedValue(undefined),
    findById: jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ _id: 'member1', organizationId: '507f1f77bcf86cd799439011' }) }),
    }),
  },
}));
jest.mock('../../models/InstituteStudent.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import { organizationProvisioningAuditService } from '../OrganizationProvisioningAuditService';
import { organizationMemberService } from '../OrganizationMemberService';
import { instituteStudentService } from '../InstituteStudentService';
import { employerCandidateService } from '../EmployerCandidateService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';
import { InstituteStudentStatus } from '../../constants/instituteStudent';
import { EmployerCandidateStatus } from '../../constants/employerCandidate';

const ORG_ID = '507f1f77bcf86cd799439011';
const OWNER_USER_ID = '507f1f77bcf86cd799439012';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockCandidateFindOne = EmployerCandidate.findOne as jest.Mock;
const mockAuditRecord = organizationProvisioningAuditService.record as jest.Mock;

function makeOrganization(type: OrganizationType) {
  return { _id: ORG_ID, type, status: OrganizationStatus.ACTIVE, ownerUserId: { toString: () => OWNER_USER_ID } };
}

describe('OrganizationMemberService — disable/reactivate audit (Trainer/Recruiter)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[50] removeMember audits people_relationship_disabled with actor/org/target, never secrets', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const member = {
      _id: 'member1',
      status: OrganizationMemberStatus.ACTIVE,
      role: OrganizationMemberRole.TRAINER,
      userId: { toString: () => 'user1' },
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockMemberFindOne.mockResolvedValue(member);

    await organizationMemberService.removeMember(ORG_ID, OrganizationMemberRole.OWNER, 'member1', 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'people_relationship_disabled',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: ORG_ID, targetUserId: 'user1' })
    );
    const metadata = mockAuditRecord.mock.calls[0][1].metadata;
    expect(JSON.stringify(metadata)).not.toMatch(/password|token|secret/i);
  });

  it('idempotent disable never double-audits (no-op on an already-INACTIVE member)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const member = { _id: 'member1', status: OrganizationMemberStatus.INACTIVE, role: OrganizationMemberRole.TRAINER, userId: { toString: () => 'user1' }, save: jest.fn() };
    mockMemberFindOne.mockResolvedValue(member);

    await organizationMemberService.removeMember(ORG_ID, OrganizationMemberRole.OWNER, 'member1', 'actor1');
    expect(mockAuditRecord).not.toHaveBeenCalled();
    expect(member.save).not.toHaveBeenCalled();
  });

  it('[50] updateMember audits people_relationship_reactivated on an INACTIVE->ACTIVE transition', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const member = {
      _id: 'member1',
      status: OrganizationMemberStatus.INACTIVE,
      role: OrganizationMemberRole.TRAINER,
      userId: { toString: () => 'user1' },
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockMemberFindOne.mockResolvedValue(member);

    await organizationMemberService.updateMember(ORG_ID, OrganizationMemberRole.OWNER, 'member1', { status: OrganizationMemberStatus.ACTIVE }, 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith('people_relationship_reactivated', expect.objectContaining({ actorUserId: 'actor1', organizationId: ORG_ID }));
  });

  it('a plain role change on an already-ACTIVE member is never audited as reactivation', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const member = {
      _id: 'member2',
      status: OrganizationMemberStatus.ACTIVE,
      role: OrganizationMemberRole.TRAINER,
      userId: { toString: () => 'user2' },
      save: jest.fn().mockResolvedValue(undefined),
    };
    mockMemberFindOne.mockResolvedValue(member);

    // QA-5C: TRAINER -> MEMBER (an institute holds no recruiter, QA-BL-014); the role change itself is now audited as
    // member_role_changed (QA-BL-008), never as a reactivation (was: no audit call at all).
    await organizationMemberService.updateMember(ORG_ID, OrganizationMemberRole.OWNER, 'member2', { role: OrganizationMemberRole.MEMBER }, 'actor1');
    expect(mockAuditRecord).not.toHaveBeenCalledWith('people_relationship_reactivated', expect.anything());
    expect(mockAuditRecord).toHaveBeenCalledWith(
      'member_role_changed',
      expect.objectContaining({ metadata: expect.objectContaining({ previousRole: OrganizationMemberRole.TRAINER, role: OrganizationMemberRole.MEMBER }) })
    );
  });
});

describe('InstituteStudentService — disable/reactivate audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[50] removeStudent audits people_relationship_disabled', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const student = { _id: 'student1', status: InstituteStudentStatus.ACTIVE, userId: { toString: () => 'user1' }, save: jest.fn().mockResolvedValue(undefined) };
    mockStudentFindOne.mockResolvedValue(student);

    await instituteStudentService.removeStudent(ORG_ID, OrganizationMemberRole.OWNER, 'student1', 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'people_relationship_disabled',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: ORG_ID, targetUserId: 'user1' })
    );
  });

  it('[50] reactivateStudent audits people_relationship_reactivated, and works for an UNLINKED student (no targetUserId)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const student = {
      _id: 'student1',
      status: InstituteStudentStatus.INACTIVE,
      userId: undefined,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: ORG_ID, status: 'active' }),
    };
    mockStudentFindOne.mockResolvedValue(student);

    await instituteStudentService.reactivateStudent(ORG_ID, OrganizationMemberRole.OWNER, 'student1', 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'people_relationship_reactivated',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: ORG_ID, targetUserId: undefined })
    );
  });

  it('idempotent disable never double-audits (no-op on an already-INACTIVE student)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.INSTITUTE));
    const student = { _id: 'student1', status: InstituteStudentStatus.INACTIVE, save: jest.fn() };
    mockStudentFindOne.mockResolvedValue(student);

    await instituteStudentService.removeStudent(ORG_ID, OrganizationMemberRole.OWNER, 'student1', 'actor1');
    expect(mockAuditRecord).not.toHaveBeenCalled();
    expect(student.save).not.toHaveBeenCalled();
  });
});

describe('EmployerCandidateService — disable/reactivate audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[50] updateCandidateStatus(INACTIVE) audits people_relationship_disabled', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.COMPANY));
    const candidate = {
      _id: 'candidate1',
      status: EmployerCandidateStatus.ACTIVE,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'candidate1', organizationId: ORG_ID, createdByMembershipId: 'm1' }),
    };
    mockCandidateFindOne.mockResolvedValue(candidate);

    await employerCandidateService.updateCandidateStatus(ORG_ID, OrganizationMemberRole.OWNER, 'candidate1', EmployerCandidateStatus.INACTIVE, 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'people_relationship_disabled',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: ORG_ID, metadata: expect.objectContaining({ candidateId: 'candidate1' }) })
    );
  });

  it('[50] updateCandidateStatus(ACTIVE) FROM inactive audits people_relationship_reactivated', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.COMPANY));
    const candidate = {
      _id: 'candidate1',
      status: EmployerCandidateStatus.INACTIVE,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'candidate1', organizationId: ORG_ID, createdByMembershipId: 'm1' }),
    };
    mockCandidateFindOne.mockResolvedValue(candidate);

    await employerCandidateService.updateCandidateStatus(ORG_ID, OrganizationMemberRole.OWNER, 'candidate1', EmployerCandidateStatus.ACTIVE, 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith('people_relationship_reactivated', expect.objectContaining({ actorUserId: 'actor1', organizationId: ORG_ID }));
  });

  it('archiving a candidate (ACTIVE -> ARCHIVED) is NOT audited as a disable — distinct pre-existing lifecycle concept', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization(OrganizationType.COMPANY));
    const candidate = {
      _id: 'candidate1',
      status: EmployerCandidateStatus.ACTIVE,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'candidate1', organizationId: ORG_ID, createdByMembershipId: 'm1' }),
    };
    mockCandidateFindOne.mockResolvedValue(candidate);

    await employerCandidateService.updateCandidateStatus(ORG_ID, OrganizationMemberRole.OWNER, 'candidate1', EmployerCandidateStatus.ARCHIVED, 'actor1');
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });
});
