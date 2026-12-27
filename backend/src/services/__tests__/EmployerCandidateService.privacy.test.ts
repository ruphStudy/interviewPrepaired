/**
 * Unit tests for EmployerCandidateService.deleteCandidatePrivacy
 * (PR-PRIVACY-3/5): cross-tenant access must be a 404 (never confirming
 * the candidate exists in a different organization), a successful
 * deletion must anonymize identifying fields, delete every resume file
 * version, and clean every related record (QA-BL-053, delegated to
 * CandidateAnonymizationService and covered end to end by
 * test/api/employer/candidateAnonymization.api.test.ts) BEFORE the
 * candidate row is anonymized. Interview rows are retained (the
 * organization's business record) and only lose the candidate's
 * identifiers; this service never deletes them.
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn(), find: jest.fn(), countDocuments: jest.fn() },
}));
jest.mock('../../models/EmployerCandidateResumeSource.model', () => ({
  __esModule: true,
  default: { find: jest.fn(), deleteMany: jest.fn() },
}));
jest.mock('../../models/PrivacyActionAudit.model', () => ({
  __esModule: true,
  PrivacyActionAudit: { create: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('../FileStorageService', () => ({
  __esModule: true,
  fileStorageService: { deleteFileOrScheduleRetry: jest.fn() },
}));
// Related-record clean-up is a collaborator here; its own behaviour is
// tested against a real database in the API suite.
jest.mock('../CandidateAnonymizationService', () => ({
  ...jest.requireActual('../CandidateAnonymizationService'),
  candidateAnonymizationService: { anonymizeRelatedRecords: jest.fn() },
}));

import Organization from '../../models/Organization.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import EmployerCandidateResumeSource from '../../models/EmployerCandidateResumeSource.model';
import { PrivacyActionAudit } from '../../models/PrivacyActionAudit.model';
import { fileStorageService } from '../FileStorageService';
import { employerCandidateService } from '../EmployerCandidateService';
import { candidateAnonymizationService } from '../CandidateAnonymizationService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole } from '../../constants/organizationMember';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockCandidateFindOne = EmployerCandidate.findOne as jest.Mock;
const mockResumeFind = EmployerCandidateResumeSource.find as jest.Mock;
const mockResumeDeleteMany = EmployerCandidateResumeSource.deleteMany as jest.Mock;
const mockDeleteFileBestEffort = fileStorageService.deleteFileOrScheduleRetry as jest.Mock;
const mockAuditCreate = PrivacyActionAudit.create as jest.Mock;
const mockAuditUpdateOne = PrivacyActionAudit.updateOne as jest.Mock;
const mockAnonymizeRelated = candidateAnonymizationService.anonymizeRelatedRecords as jest.Mock;

function makeOrg(overrides: Partial<Record<string, any>> = {}) {
  return { _id: 'org-a', type: OrganizationType.COMPANY, status: OrganizationStatus.ACTIVE, ...overrides };
}

function makeCandidate(overrides: Partial<Record<string, any>> = {}) {
  const candidate: any = {
    _id: { toString: () => 'candidate-1' },
    organizationId: 'org-a',
    firstName: 'John',
    lastName: 'Smith',
    email: 'john@example.com',
    phone: '+1-555-0100',
    notes: 'Great candidate',
    linkedinUrl: 'https://linkedin.com/in/john',
    portfolioUrl: 'https://john.dev',
    githubUrl: 'https://github.com/john',
    tags: ['senior'],
    status: 'active',
    createdByMembershipId: { toString: () => 'membership-1' },
    createdAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-01-01'),
    save: jest.fn().mockResolvedValue(undefined),
    toObject: function () {
      return { ...this };
    },
    ...overrides,
  };
  return candidate;
}

describe('EmployerCandidateService.deleteCandidatePrivacy', () => {
  beforeEach(() => jest.clearAllMocks());

  it("returns 404 for a candidate belonging to a DIFFERENT organization (cross-tenant), never leaking existence", async () => {
    mockOrgFindById.mockResolvedValue(makeOrg());
    // The candidate lookup is always scoped to {_id, organizationId} — a
    // cross-org id simply matches nothing.
    mockCandidateFindOne.mockResolvedValue(null);

    await expect(
      employerCandidateService.deleteCandidatePrivacy('org-a', OrganizationMemberRole.ADMIN, 'actor-1', 'candidate-1')
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(mockCandidateFindOne).toHaveBeenCalledWith({ _id: 'candidate-1', organizationId: 'org-a' });
    expect(mockResumeFind).not.toHaveBeenCalled();
  });

  it('denies a member without INTERVIEWS_MANAGE before ever touching the database', async () => {
    await expect(
      employerCandidateService.deleteCandidatePrivacy('org-a', OrganizationMemberRole.MEMBER, 'actor-1', 'candidate-1')
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(mockOrgFindById).not.toHaveBeenCalled();
  });

  it('anonymizes identifying fields, deletes every resume version, and cleans related records before the candidate row', async () => {
    mockOrgFindById.mockResolvedValue(makeOrg());
    const candidate = makeCandidate();
    mockCandidateFindOne.mockResolvedValue(candidate);
    mockResumeFind.mockReturnValue({
      select: jest.fn().mockResolvedValue([
        { _id: 'r1', storedFileName: 'object/key/1.pdf', storageProvider: 's3' },
        { _id: 'r2', storedFileName: 'object/key/2.pdf', storageProvider: 's3' },
      ]),
    });
    mockDeleteFileBestEffort.mockResolvedValue('deleted');
    mockResumeDeleteMany.mockResolvedValue({ deletedCount: 2 });
    mockAuditCreate.mockResolvedValue(undefined);
    mockAuditUpdateOne.mockResolvedValue({ acknowledged: true });
    // Records the candidate's identity at the moment the related clean-up runs.
    let seenByRelatedCleanup: { firstName?: string; email?: string } = {};
    mockAnonymizeRelated.mockImplementation(async (c: { firstName: string; email: string }) => {
      seenByRelatedCleanup = { firstName: c.firstName, email: c.email };
      return { redactedDocuments: 3 };
    });

    const result = await employerCandidateService.deleteCandidatePrivacy(
      'org-a',
      OrganizationMemberRole.ADMIN,
      'actor-1',
      'candidate-1'
    );

    expect(mockDeleteFileBestEffort).toHaveBeenCalledTimes(2);
    expect(mockDeleteFileBestEffort).toHaveBeenCalledWith('object/key/1.pdf', expect.any(String));
    expect(mockDeleteFileBestEffort).toHaveBeenCalledWith('object/key/2.pdf', expect.any(String));
    expect(mockResumeDeleteMany).toHaveBeenCalledWith({ organizationId: 'org-a', candidateId: candidate._id });

    expect(candidate.firstName).toBe('Deleted');
    expect(candidate.lastName).toBe('Candidate');
    expect(candidate.email).toBe('deleted.candidate-1@deleted.invalid');
    expect(candidate.phone).toBeUndefined();
    expect(candidate.notes).toBeUndefined();
    expect(candidate.linkedinUrl).toBeUndefined();
    expect(candidate.portfolioUrl).toBeUndefined();
    expect(candidate.githubUrl).toBeUndefined();
    expect(candidate.tags).toBeUndefined();
    expect(candidate.save).toHaveBeenCalled();

    // Related records are cleaned first, while the original identifiers are still known.
    expect(mockAnonymizeRelated).toHaveBeenCalledWith(candidate);
    expect(seenByRelatedCleanup).toEqual({ firstName: 'John', email: 'john@example.com' });
    expect(mockAnonymizeRelated.mock.invocationCallOrder[0]).toBeLessThan(candidate.save.mock.invocationCallOrder[0]);
    expect(mockAuditUpdateOne).toHaveBeenCalledWith(
      expect.objectContaining({ candidateId: candidate._id, action: 'candidate_anonymized' }),
      { $set: expect.objectContaining({ status: 'completed', metadata: { redactedDocuments: 3, resumeFilesDeleted: 2, storageDeletionsPending: 0, storageDeletionsFailed: 0 } }) }
    );

    expect((result as any).email).toBe('deleted.candidate-1@deleted.invalid');
    expect((result as any).privacyCleanup).toEqual({ status: 'completed', storageDeletionsPending: 0, storageDeletionsFailed: 0 });

    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'candidate_anonymized', organizationId: 'org-a', candidateId: candidate._id })
    );
  });
});
