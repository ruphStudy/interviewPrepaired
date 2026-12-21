/**
 * PR-E2E-1 §28 — EmployerInterviewInvitationService.createInvitation now
 * audits every successfully created invitation (single-create AND, by
 * extension, each row of bulkCreateInvitations, which loops this same
 * method). Category: AUDIT [28].
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/EmployerJob.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerJobApplication.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerInterviewInvitation.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('../EmployerInterviewBlueprintService', () => ({
  __esModule: true,
  employerInterviewBlueprintService: { getCurrentBlueprint: jest.fn() },
}));
jest.mock('../EmployerInterviewCompetencyRubricService', () => ({
  __esModule: true,
  employerInterviewCompetencyRubricService: { getCurrentRubric: jest.fn() },
}));
jest.mock('../EmployerIntegrationEventService', () => ({
  __esModule: true,
  employerIntegrationEventService: { emitEvent: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../TransactionalEmailService', () => ({
  __esModule: true,
  transactionalEmailService: { sendTransactionalEmail: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('../../emails/templates', () => ({
  __esModule: true,
  renderEmployerInterviewInvitationEmail: jest.fn().mockReturnValue({ subject: 's', html: 'h', text: 't' }),
}));
jest.mock('../../models/EmailDelivery.model', () => ({
  __esModule: true,
  EmailDelivery: { findOne: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import EmployerJob from '../../models/EmployerJob.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import EmployerJobApplication from '../../models/EmployerJobApplication.model';
import EmployerInterviewInvitation from '../../models/EmployerInterviewInvitation.model';
import { employerInterviewBlueprintService } from '../EmployerInterviewBlueprintService';
import { employerInterviewCompetencyRubricService } from '../EmployerInterviewCompetencyRubricService';
import { organizationProvisioningAuditService } from '../OrganizationProvisioningAuditService';
import { employerInterviewInvitationService } from '../EmployerInterviewInvitationService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { EmployerJobApplicationStatus } from '../../constants/employerJobApplication';
import { EmployerJobStatus } from '../../constants/employerJob';
import { EmployerCandidateStatus } from '../../constants/employerCandidate';
import { EmployerInterviewBlueprintStatus } from '../../constants/employerInterviewBlueprint';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockJobFindOne = EmployerJob.findOne as jest.Mock;
const mockCandidateFindOne = EmployerCandidate.findOne as jest.Mock;
const mockApplicationFindOne = EmployerJobApplication.findOne as jest.Mock;
const mockInvitationFindOne = EmployerInterviewInvitation.findOne as jest.Mock;
const mockInvitationCreate = EmployerInterviewInvitation.create as jest.Mock;
const mockGetCurrentBlueprint = employerInterviewBlueprintService.getCurrentBlueprint as jest.Mock;
const mockGetCurrentRubric = employerInterviewCompetencyRubricService.getCurrentRubric as jest.Mock;
const mockAuditRecord = organizationProvisioningAuditService.record as jest.Mock;

/** A fake Mongoose query result: both directly awaitable (thenable) AND chainable via .select().lean() — assertReferencedEntitiesMutable uses the chained form, the plain candidate lookup awaits directly. */
function makeQueryMock(value: unknown) {
  return {
    select: () => ({ lean: () => Promise.resolve(value) }),
    then: (resolve: (v: unknown) => void) => resolve(value),
  };
}

describe('EmployerInterviewInvitationService.createInvitation — audit', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[28] records a bulk_assignment_created audit row on a successful invitation, with actor/org/metadata and never a secret', async () => {
    mockOrgFindById.mockResolvedValue({ _id: 'org1', type: OrganizationType.COMPANY, status: OrganizationStatus.ACTIVE });
    mockApplicationFindOne.mockResolvedValue({
      _id: 'app1',
      organizationId: 'org1',
      jobId: 'job1',
      candidateId: 'candidate1',
      status: EmployerJobApplicationStatus.SHORTLISTED,
    });
    const candidateDoc = { _id: 'candidate1', status: EmployerCandidateStatus.ACTIVE, firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com' };
    mockJobFindOne.mockReturnValue(makeQueryMock({ _id: 'job1', status: EmployerJobStatus.OPEN }));
    mockCandidateFindOne.mockImplementation(() => makeQueryMock(candidateDoc));
    mockGetCurrentBlueprint.mockResolvedValue({ id: '507f1f77bcf86cd799439101', status: EmployerInterviewBlueprintStatus.COMPLETED });
    mockGetCurrentRubric.mockResolvedValue({ id: '507f1f77bcf86cd799439102' });
    mockInvitationFindOne.mockResolvedValue(null);
    mockInvitationCreate.mockResolvedValue({
      _id: { toString: () => 'invitation1' },
      toObject: jest.fn().mockReturnValue({
        _id: 'invitation1',
        applicationId: 'app1',
        jobId: 'job1',
        candidateId: 'candidate1',
        blueprintId: '507f1f77bcf86cd799439101',
        rubricId: '507f1f77bcf86cd799439102',
        status: 'active',
        invitedEmail: 'jane@example.com',
        createdByMembershipId: '507f1f77bcf86cd799439103',
      }),
    });

    await employerInterviewInvitationService.createInvitation('org1', OrganizationMemberRole.OWNER, '507f1f77bcf86cd799439103', 'app1', {}, 'actor1');

    expect(mockAuditRecord).toHaveBeenCalledWith(
      'bulk_assignment_created',
      expect.objectContaining({
        actorUserId: 'actor1',
        organizationId: 'org1',
        metadata: expect.objectContaining({ applicationId: 'app1', candidateId: 'candidate1', invitationId: 'invitation1' }),
      })
    );
    const metadata = mockAuditRecord.mock.calls[0][1].metadata;
    expect(JSON.stringify(metadata)).not.toMatch(/token|password|secret/i);
  });
});
