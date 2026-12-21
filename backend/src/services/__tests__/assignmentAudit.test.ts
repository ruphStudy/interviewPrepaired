/**
 * PR-E2E-1 §28 — "Student assignment" and "Candidate assessment assignment"
 * were missing from the audit trail entirely; this prompt's final
 * verification found the gap. Category: AUDIT [28].
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/InstituteInterviewTemplate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/InstituteStudent.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/InstituteStudentInterviewAssignment.model', () => ({
  __esModule: true,
  default: { create: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import { Types } from 'mongoose';
import Organization from '../../models/Organization.model';
import InstituteInterviewTemplate from '../../models/InstituteInterviewTemplate.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import InstituteStudentInterviewAssignment from '../../models/InstituteStudentInterviewAssignment.model';
import { organizationProvisioningAuditService } from '../OrganizationProvisioningAuditService';
import { InstituteStudentInterviewAssignmentService } from '../InstituteStudentInterviewAssignmentService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { InstituteStudentStatus } from '../../constants/instituteStudent';
import { InstituteInterviewTemplateStatus } from '../../constants/instituteInterviewTemplate';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockTemplateFindOne = InstituteInterviewTemplate.findOne as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockAssignmentCreate = InstituteStudentInterviewAssignment.create as jest.Mock;
const mockAuditRecord = organizationProvisioningAuditService.record as jest.Mock;

const service = new InstituteStudentInterviewAssignmentService();

describe('InstituteStudentInterviewAssignmentService.assignInterview — audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[28] records one bulk_assignment_created audit row summarizing the whole call when at least one assignment succeeds', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'org1', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE });
    mockTemplateFindOne.mockResolvedValue({ _id: 'template1', status: InstituteInterviewTemplateStatus.ACTIVE, courseId: undefined, batchId: undefined });
    mockStudentFindOne.mockResolvedValue({ _id: 'student1', status: InstituteStudentStatus.ACTIVE, courseId: undefined, batchId: undefined });
    mockAssignmentCreate.mockResolvedValue({ _id: 'assignment1' });

    await service.assignInterview(
      'org1',
      OrganizationMemberRole.OWNER,
      new Types.ObjectId(),
      { templateId: 'template1', studentIds: ['student1'] },
      'actor1'
    );

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'bulk_assignment_created',
      expect.objectContaining({ actorUserId: 'actor1', organizationId: 'org1', metadata: expect.objectContaining({ templateId: 'template1', assigned: 1 }) })
    );
  });

  it('never audits when every row fails (nothing was actually assigned)', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'org1', type: OrganizationType.INSTITUTE, status: OrganizationStatus.ACTIVE });
    mockTemplateFindOne.mockResolvedValue({ _id: 'template1', status: InstituteInterviewTemplateStatus.ACTIVE, courseId: undefined, batchId: undefined });
    mockStudentFindOne.mockResolvedValue(null); // student not found -> every row fails

    await service.assignInterview(
      'org1',
      OrganizationMemberRole.OWNER,
      new Types.ObjectId(),
      { templateId: 'template1', studentIds: ['nonexistent'] },
      'actor1'
    );

    expect(mockAuditRecord).not.toHaveBeenCalled();
  });
});
