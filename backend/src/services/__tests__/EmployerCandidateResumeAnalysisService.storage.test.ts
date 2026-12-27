/**
 * Regression test for a bug found during the institute/employer journey
 * audit: PR-STORAGE-3 migrated candidate resume upload/download to object
 * storage (`fileStorageService`), and `EmployerCandidateResumeService`'s own
 * download path was updated to branch on `storageProvider` accordingly
 * (see `getResumeFileForDownload`) — but `EmployerCandidateResumeAnalysisService`
 * was never updated to match. It unconditionally read the file from the
 * legacy local-disk path, so analyzing ANY resume uploaded after the
 * migration (storageProvider set) failed with ENOENT, live-reproduced
 * end-to-end during the audit and permanently blocking
 * screening/shortlisting/interview-invitation for every such candidate.
 *
 * Every mongoose model / collaborating service is mocked — pure
 * business-logic test, no real database (matches this codebase's existing
 * __tests__ convention, e.g. OrganizationBillingCheckoutService.test.ts).
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidateResumeSource.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidateResumeAnalysis.model', () => ({
  __esModule: true,
  default: { create: jest.fn(), findOne: jest.fn() },
}));
jest.mock('../FileStorageService', () => ({
  __esModule: true,
  fileStorageService: { downloadFile: jest.fn() },
}));
jest.mock('../ResumeTextExtractionService', () => ({
  __esModule: true,
  resumeTextExtractionService: { extractText: jest.fn() },
}));
jest.mock('../../ai', () => ({
  __esModule: true,
  getAIService: jest.fn(),
}));
// EmployerCandidateService imports CandidateIdentityLinkService (QA-6B), whose import chain loads mammoth, which
// cannot initialise under the fs mock below. Its behaviour is irrelevant to storage, so it is stubbed.
jest.mock('../CandidateIdentityLinkService', () => ({
  __esModule: true,
  candidateIdentityLinkService: { unlinkAllForUser: jest.fn().mockResolvedValue(0) },
}));
jest.mock('fs', () => ({
  __esModule: true,
  default: { promises: { readFile: jest.fn() } },
  promises: { readFile: jest.fn() },
}));

import Organization from '../../models/Organization.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import EmployerCandidateResumeSource from '../../models/EmployerCandidateResumeSource.model';
import EmployerCandidateResumeAnalysis from '../../models/EmployerCandidateResumeAnalysis.model';
import { fileStorageService } from '../FileStorageService';
import { resumeTextExtractionService } from '../ResumeTextExtractionService';
import { getAIService } from '../../ai';
import fs from 'fs';
import { employerCandidateResumeAnalysisService } from '../EmployerCandidateResumeAnalysisService';
import { OrganizationMemberRole } from '../../constants/organizationMember';
import { EmployerCandidateStatus } from '../../constants/employerCandidate';
import { EmployerCandidateResumeAnalysisStatus } from '../../constants/employerCandidateResumeAnalysis';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockCandidateFindOne = EmployerCandidate.findOne as jest.Mock;
const mockResumeSourceFindOne = EmployerCandidateResumeSource.findOne as jest.Mock;
const mockAnalysisCreate = EmployerCandidateResumeAnalysis.create as jest.Mock;
const mockDownloadFile = fileStorageService.downloadFile as jest.Mock;
const mockExtractText = resumeTextExtractionService.extractText as jest.Mock;
const mockGetAIService = getAIService as jest.Mock;
const mockReadFile = fs.promises.readFile as jest.Mock;

function fakeOrg() {
  return { _id: 'org1', type: 'company', status: 'active' };
}

function fakeCandidate() {
  return { _id: 'cand1', status: EmployerCandidateStatus.ACTIVE };
}

function chainable(value: unknown) {
  return { sort: jest.fn().mockResolvedValue(value) };
}

describe('EmployerCandidateResumeAnalysisService.analyzeCurrentResume — storage read branch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOrgFindById.mockResolvedValue(fakeOrg());
    mockCandidateFindOne.mockReturnValue({ select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(fakeCandidate()) }) });
    const analysisRow: Record<string, unknown> = {
      _id: { toString: () => 'analysis1' },
      candidateId: { toString: () => 'cand1' },
      resumeSourceId: { toString: () => 'resume1' },
      resumeVersion: 1,
      status: EmployerCandidateResumeAnalysisStatus.PROCESSING,
      createdByMembershipId: { toString: () => '6aab07e4c7dea54f54955796' },
      save: jest.fn().mockResolvedValue(undefined),
    };
    analysisRow.toObject = jest.fn().mockReturnValue(analysisRow);
    mockAnalysisCreate.mockResolvedValue(analysisRow);
    mockExtractText.mockResolvedValue('extracted resume text');
    mockGetAIService.mockReturnValue({
      generateStructured: jest.fn().mockResolvedValue({
        data: { name: null, contact: null, skills: [], experience: [], education: [], toolsTechnologies: [], certifications: [], projects: [], languages: [], confidence: { overall: 0.5, ambiguousSections: [] } },
        metadata: { model: 'gpt-4o-mini', promptTokens: 10, completionTokens: 10 },
      }),
    });
  });

  it('reads via fileStorageService.downloadFile for a post-migration resume (storageProvider set)', async () => {
    mockResumeSourceFindOne.mockReturnValue(
      chainable({
        _id: 'resume1',
        version: 1,
        storedFileName: 'development/resume/org1/cand1/2026/09/uuid.txt',
        storageProvider: 'local',
        fileExtension: '.txt',
      })
    );
    mockDownloadFile.mockResolvedValue(Buffer.from('resume bytes'));

    await employerCandidateResumeAnalysisService.analyzeCurrentResume(
      'org1',
      OrganizationMemberRole.OWNER,
      '6aab07e4c7dea54f54955796',
      'cand1'
    );

    expect(mockDownloadFile).toHaveBeenCalledWith('development/resume/org1/cand1/2026/09/uuid.txt');
    expect(mockReadFile).not.toHaveBeenCalled();
    expect(mockExtractText).toHaveBeenCalledWith(Buffer.from('resume bytes'), '.txt');
  });

  it('still reads via the legacy local-disk resolver for a pre-migration resume (no storageProvider)', async () => {
    mockResumeSourceFindOne.mockReturnValue(
      chainable({
        _id: 'resume1',
        version: 1,
        storedFileName: 'org1/cand1/uuid.txt',
        storageProvider: undefined,
        fileExtension: '.txt',
      })
    );
    mockReadFile.mockResolvedValue(Buffer.from('legacy resume bytes'));

    await employerCandidateResumeAnalysisService.analyzeCurrentResume(
      'org1',
      OrganizationMemberRole.OWNER,
      '6aab07e4c7dea54f54955796',
      'cand1'
    );

    expect(mockDownloadFile).not.toHaveBeenCalled();
    expect(mockReadFile).toHaveBeenCalled();
    expect(mockExtractText).toHaveBeenCalledWith(Buffer.from('legacy resume bytes'), '.txt');
  });
});
