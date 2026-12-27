/**
 * PR-LIFECYCLE-1 §9 — invitation/linking acceptance must ADD a context,
 * never overwrite/touch any other context for the same User. Category:
 * MULTI-CONTEXT [31-34].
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
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('../AccountActivationService', () => ({
  __esModule: true,
  accountActivationService: { issuePasswordSetupToken: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../OrganizationInvitationService', () => ({
  __esModule: true,
  organizationInvitationService: { createInvitation: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import { User } from '../../models/user.model';
import { instituteStudentService } from '../InstituteStudentService';
import { employerRecruiterService } from '../EmployerRecruiterService';
import { instituteTrainerService } from '../InstituteTrainerService';
import { organizationInvitationService } from '../OrganizationInvitationService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockStudentCreate = InstituteStudent.create as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockUserFindOne = User.findOne as jest.Mock;
const mockUserFindOneAndUpdate = User.findOneAndUpdate as jest.Mock;
const mockUserUpdateOne = User.updateOne as jest.Mock;
const mockCreateInvitation = organizationInvitationService.createInvitation as jest.Mock;

function makeOrg(type: OrganizationType, id = 'org1') {
  return { _id: id, type, status: OrganizationStatus.ACTIVE, ownerUserId: { toString: () => 'owner1' } };
}

describe('[31/34] B2C + Institute Student — linking as Student never mutates the User document itself', () => {
  beforeEach(() => jest.clearAllMocks());

  it('createStudentWithAccountLink for an EXISTING (e.g. B2C) user never calls User.save/updateOne/findOneAndUpdate — only the InstituteStudent row is written', async () => {
    mockOrgFindById.mockResolvedValue(makeOrg(OrganizationType.INSTITUTE));
    const existingB2CUser = { _id: { toString: () => 'u1' }, email: 'b2c@example.com', save: jest.fn() };
    mockUserFindOne.mockResolvedValueOnce(existingB2CUser).mockResolvedValueOnce(existingB2CUser);

    const student = {
      _id: 'student1',
      organizationId: 'org1',
      userId: undefined,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'org1' }),
    };
    mockStudentCreate.mockResolvedValue(student);
    mockStudentFindOne
      .mockResolvedValueOnce(student) // linkUser's own lookup
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) }); // existingLinkForUser check

    const result = await instituteStudentService.createStudentWithAccountLink('org1', OrganizationMemberRole.OWNER, {
      firstName: 'Jane',
      email: 'b2c@example.com',
    });

    expect(result.accountLinkStatus).toBe('linked_existing_user');
    // The B2C user's OWN document is never mutated by this flow — no save/updateOne/findOneAndUpdate on User.
    expect(existingB2CUser.save).not.toHaveBeenCalled();
    expect(mockUserFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateOne).not.toHaveBeenCalled();
    // Only the InstituteStudent row was written — the new context, added, not a replacement.
    expect(mockStudentCreate).toHaveBeenCalledTimes(1);
  });
});

describe('[32] Student in Institute A + Trainer in Institute B — the same email is independently usable for both without conflict', () => {
  beforeEach(() => jest.clearAllMocks());

  it('linking as Student in org A never queries/touches OrganizationMember at all', async () => {
    mockOrgFindById.mockResolvedValue(makeOrg(OrganizationType.INSTITUTE, 'orgA'));
    const user = { _id: { toString: () => 'u1' }, email: 'shared@example.com' };
    mockUserFindOne.mockResolvedValueOnce(user).mockResolvedValueOnce(user);

    const student = {
      _id: 'student1',
      organizationId: 'orgA',
      userId: undefined,
      save: jest.fn().mockResolvedValue(undefined),
      toObject: jest.fn().mockReturnValue({ _id: 'student1', organizationId: 'orgA' }),
    };
    mockStudentCreate.mockResolvedValue(student);
    mockStudentFindOne.mockResolvedValueOnce(student).mockReturnValueOnce({ select: jest.fn().mockResolvedValue(null) });

    await instituteStudentService.createStudentWithAccountLink('orgA', OrganizationMemberRole.OWNER, {
      firstName: 'Shared',
      email: 'shared@example.com',
    });

    // InstituteStudentService.createStudentWithAccountLink's whole call
    // graph never references OrganizationMember — the same email becoming
    // a Trainer in a DIFFERENT org (org B) is a completely independent
    // write path (OrganizationInvitationService/OrganizationMember),
    // never checked or blocked here.
    expect(OrganizationMember.findOne).not.toHaveBeenCalled();
  });

  it('inviting the same email as Trainer in org B never queries/touches InstituteStudent at all', async () => {
    mockOrgFindById.mockResolvedValue(makeOrg(OrganizationType.INSTITUTE, 'orgB'));
    mockCreateInvitation.mockResolvedValue({ invitation: { id: 'inv1' }, token: 'tok' });

    await instituteTrainerService.inviteTrainer('orgB', OrganizationMemberRole.OWNER, 'actor1', {
      name: 'Shared',
      email: 'shared@example.com',
    });

    expect(InstituteStudent.findOne).not.toHaveBeenCalled();
    expect(InstituteStudent.create).not.toHaveBeenCalled();
  });
});

describe('[33] Candidate in Employer A + Recruiter in Employer B — the same email is independently usable for both without conflict', () => {
  beforeEach(() => jest.clearAllMocks());

  it('inviting the same email as Recruiter in org B never queries/touches EmployerCandidate at all', async () => {
    mockOrgFindById.mockResolvedValue(makeOrg(OrganizationType.COMPANY, 'orgB'));
    mockCreateInvitation.mockResolvedValue({ invitation: { id: 'inv1' }, token: 'tok' });

    await employerRecruiterService.inviteRecruiter('orgB', OrganizationMemberRole.OWNER, 'actor1', {
      name: 'Shared',
      email: 'shared@example.com',
    });

    expect(EmployerCandidate.findOne).not.toHaveBeenCalled();
  });
});
