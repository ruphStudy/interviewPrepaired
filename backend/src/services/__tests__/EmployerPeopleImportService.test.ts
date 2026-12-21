/**
 * PR-PEOPLE-2 §5-11 — CSV/XLSX bulk Recruiter+Candidate import: parsing
 * (shared with Institute via PeopleImportFileParserService), validation,
 * preview (no persistence), commit (dispatches to already-tested
 * single-row primitives), conflict detection, idempotent re-upload.
 * Category: BULK PARSING [11-19], PREVIEW [20-21], IMPORT [22-29],
 * MULTI-CONTEXT [49-50].
 */

jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));
jest.mock('../../models/OrganizationMember.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/OrganizationInvitation.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../UserIdentityService', () => {
  const actual = jest.requireActual('../UserIdentityService');
  return { __esModule: true, userIdentityService: { findUserByEmail: jest.fn() }, normalizeEmail: actual.normalizeEmail };
});
jest.mock('../EmployerRecruiterService', () => ({
  __esModule: true,
  employerRecruiterService: { inviteRecruiter: jest.fn() },
}));
jest.mock('../EmployerCandidateService', () => ({
  __esModule: true,
  employerCandidateService: { createCandidate: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import OrganizationInvitation from '../../models/OrganizationInvitation.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import { userIdentityService } from '../UserIdentityService';
import { employerRecruiterService } from '../EmployerRecruiterService';
import { employerCandidateService } from '../EmployerCandidateService';
import { employerPeopleImportService } from '../EmployerPeopleImportService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';
import { PeopleImportRawRow } from '../../constants/institutePeopleImport';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;
const mockInviteFindOne = OrganizationInvitation.findOne as jest.Mock;
const mockCandidateFindOne = EmployerCandidate.findOne as jest.Mock;
const mockFindUserByEmail = userIdentityService.findUserByEmail as jest.Mock;
const mockInviteRecruiter = employerRecruiterService.inviteRecruiter as jest.Mock;
const mockCreateCandidate = employerCandidateService.createCandidate as jest.Mock;

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'org1' },
    type: OrganizationType.COMPANY,
    status: OrganizationStatus.ACTIVE,
    ownerUserId: { toString: () => 'owner1' },
    ...overrides,
  };
}

function row(name: string, email: string, userType: string): PeopleImportRawRow {
  return { name, email, userType };
}

function selectResolves(value: unknown) {
  return { select: jest.fn().mockResolvedValue(value) };
}

describe('EmployerPeopleImportService — parsing (shared PeopleImportFileParserService)', () => {
  it('[11] parses a valid CSV file', async () => {
    const csv = 'name,email,userType\nJane Recruiter,jane@example.com,RECRUITER\nJohn Candidate,john@example.com,CANDIDATE\n';
    const rows = await employerPeopleImportService.parseUploadedFile(Buffer.from(csv), 'people.csv');
    expect(rows).toEqual([
      { name: 'Jane Recruiter', email: 'jane@example.com', userType: 'RECRUITER' },
      { name: 'John Candidate', email: 'john@example.com', userType: 'CANDIDATE' },
    ]);
  });

  it('[13] rejects an unsupported file type', async () => {
    await expect(employerPeopleImportService.parseUploadedFile(Buffer.from('x'), 'people.pdf')).rejects.toThrow('Unsupported file type');
  });
});

describe('EmployerPeopleImportService.previewImport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMemberFindOne.mockResolvedValue(null);
    mockInviteFindOne.mockReturnValue(selectResolves(null));
    mockCandidateFindOne.mockReturnValue(selectResolves(null));
    mockFindUserByEmail.mockResolvedValue(null);
  });

  it('[21] reports correct counts for a mixed batch: new recruiter, new candidate, invalid row, duplicate-in-file, already-existing candidate', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockCandidateFindOne.mockImplementation(({ email }: any) => selectResolves(email === 'already@example.com' ? { _id: 'c1' } : null));

    const rows: PeopleImportRawRow[] = [
      row('Jane Recruiter', 'jane.recruiter@example.com', 'RECRUITER'),
      row('John Candidate', 'john.candidate@example.com', 'CANDIDATE'),
      row('', 'blank-name@example.com', 'CANDIDATE'), // invalid — no name
      row('Dup', 'jane.recruiter@example.com', 'RECRUITER'), // duplicate email within file
      row('Already Existing', 'already@example.com', 'CANDIDATE'), // already an Employer Candidate
    ];

    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, rows);

    expect(preview.totalRows).toBe(5);
    expect(preview.newUsers).toBe(2);
    expect(preview.duplicateRows).toBe(1);
    expect(preview.invalidRows).toBe(1);
    expect(preview.userTypeCounts.RECRUITER).toBe(2);
    expect(preview.userTypeCounts.CANDIDATE).toBe(2);
    expect(preview.rows.find((r) => r.email === 'already@example.com')?.status).toBe('already_existed');
  });

  it('[16/17] rejects OWNER/SUPER_ADMIN/TRAINER/STUDENT as userType — only RECRUITER/CANDIDATE are ever accepted', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());

    for (const bad of ['OWNER', 'SUPER_ADMIN', 'TRAINER', 'STUDENT', 'ADMIN', 'MEMBER', 'anything-else']) {
      const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
        row('Someone Full Name', `someone-${bad}@example.com`, bad),
      ]);
      expect(preview.rows[0].status).toBe('invalid');
      expect(preview.rows[0].reason).toMatch(/RECRUITER or CANDIDATE/);
    }
  });

  it('candidate rows require a full name (first and last) since EmployerCandidateService.createCandidate mandates both', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('OnlyFirstName', 'onlyfirst@example.com', 'CANDIDATE'),
    ]);
    expect(preview.rows[0].status).toBe('invalid');
    expect(preview.rows[0].reason).toMatch(/full name/i);
  });

  it('a single-word name IS valid for a RECRUITER row (User.name has no first/last split requirement)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Cher', 'cher@example.com', 'RECRUITER'),
    ]);
    expect(preview.rows[0].status).toBe('valid_new_user');
  });

  it('[18] normalizes email case/whitespace so the same person is never treated as two different rows', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Jane Recruiter', '  Jane@Example.com  ', 'RECRUITER'),
      row('Jane Again', 'jane@example.com', 'RECRUITER'),
    ]);
    expect(preview.rows[0].status).not.toBe('duplicate_in_file');
    expect(preview.rows[1].status).toBe('duplicate_in_file');
  });

  it('[19] enforces the same max-row limit reused from Institute', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const rows = Array.from({ length: 201 }, (_, i) => row(`Person Full${i}`, `p${i}@example.com`, 'CANDIDATE'));
    await expect(employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, rows)).rejects.toThrow(
      'cannot exceed 200 rows'
    );
  });

  it('[20] never creates/mutates anything — no service/model write method is ever called during preview', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Jane Recruiter', 'jane@example.com', 'RECRUITER'),
      row('John Candidate', 'john@example.com', 'CANDIDATE'),
    ]);
    expect(mockInviteRecruiter).not.toHaveBeenCalled();
    expect(mockCreateCandidate).not.toHaveBeenCalled();
  });

  it('9E — an existing active RECRUITER uploaded as CANDIDATE is flagged as a conflict, never silently converted', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue({ status: OrganizationMemberStatus.ACTIVE, role: OrganizationMemberRole.RECRUITER });

    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Existing Recruiter', 'recruiter@example.com', 'CANDIDATE'),
    ]);

    expect(preview.rows[0].status).toBe('conflict');
    expect(preview.rows[0].reason).toMatch(/already an active recruiter/i);
  });

  it('9F — an existing Candidate uploaded as RECRUITER is flagged as a conflict, never silently converted', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue(null);
    mockCandidateFindOne.mockReturnValue(selectResolves({ _id: 'c1' }));

    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Existing Candidate', 'candidate@example.com', 'RECRUITER'),
    ]);

    expect(preview.rows[0].status).toBe('conflict');
    expect(preview.rows[0].reason).toMatch(/already a Candidate/i);
  });

  it('[49] a Candidate row never checks/cares whether the email has a User in ANOTHER organization — same email can be Recruiter elsewhere without conflict here', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    // findUserByEmail is global (not org-scoped) but the ORG-scoped
    // membership/candidate lookups below are scoped to THIS org via the
    // mocked query args — a membership in a DIFFERENT org is simply never
    // returned by this org-scoped mock, exactly mirroring the real
    // OrganizationMember.findOne({organizationId, userId}) query shape.
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue(null); // no ACTIVE membership in THIS org
    mockCandidateFindOne.mockReturnValue(selectResolves(null));

    const preview = await employerPeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Cross Context Person', 'crosscontext@example.com', 'CANDIDATE'),
    ]);

    expect(preview.rows[0].status).toBe('valid_existing_user');
  });
});

describe('EmployerPeopleImportService.commitImport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMemberFindOne.mockResolvedValue(null);
    mockInviteFindOne.mockReturnValue(selectResolves(null));
    mockCandidateFindOne.mockReturnValue(selectResolves(null));
    mockFindUserByEmail.mockResolvedValue(null);
  });

  it('[22/25] valid rows are imported and partial success is reported when one row fails', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockInviteRecruiter.mockResolvedValueOnce({ id: 'inv1' }).mockRejectedValueOnce(new Error('boom'));
    mockCreateCandidate.mockResolvedValue({ id: 'c1' });

    const rows: PeopleImportRawRow[] = [
      row('Jane Recruiter', 'jane@example.com', 'RECRUITER'),
      row('Failing Recruiter', 'failing@example.com', 'RECRUITER'),
      row('John Candidate', 'john@example.com', 'CANDIDATE'),
    ];

    const result = await employerPeopleImportService.commitImport('org1', OrganizationMemberRole.OWNER, 'actor1', 'membership1', rows);

    expect(result.total).toBe(3);
    expect(result.invited).toBe(1);
    expect(result.created).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.results.find((r) => r.email === 'failing@example.com')?.outcome).toBe('failed');
    expect(mockCreateCandidate).toHaveBeenCalledWith(
      'org1',
      OrganizationMemberRole.OWNER,
      'membership1',
      { firstName: 'John', lastName: 'Candidate', email: 'john@example.com' },
      'actor1'
    );
  });

  it('[24/28] re-uploading a file whose candidate row already exists in this employer is idempotent — reported as already_existed, never creates a duplicate candidate row', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockCandidateFindOne.mockReturnValue(selectResolves({ _id: 'c1' })); // already exists

    const result = await employerPeopleImportService.commitImport(
      'org1',
      OrganizationMemberRole.OWNER,
      'actor1',
      'membership1',
      [row('John Candidate', 'john@example.com', 'CANDIDATE')]
    );

    expect(result.alreadyExisted).toBe(1);
    expect(mockCreateCandidate).not.toHaveBeenCalled();
  });

  it('[29] a conflict row (existing Recruiter uploaded as Candidate) is reported as conflict, never dispatched to either creation path', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue({ status: OrganizationMemberStatus.ACTIVE, role: OrganizationMemberRole.RECRUITER });

    const result = await employerPeopleImportService.commitImport(
      'org1',
      OrganizationMemberRole.OWNER,
      'actor1',
      'membership1',
      [row('Existing Recruiter', 'recruiter@example.com', 'CANDIDATE')]
    );

    expect(result.conflict).toBe(1);
    expect(mockCreateCandidate).not.toHaveBeenCalled();
    expect(mockInviteRecruiter).not.toHaveBeenCalled();
  });

  it('rejects for an INSTITUTE organization (Company-only)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ type: OrganizationType.INSTITUTE }));
    await expect(
      employerPeopleImportService.commitImport('org1', OrganizationMemberRole.OWNER, 'actor1', 'membership1', [
        row('A Full Name', 'a@example.com', 'CANDIDATE'),
      ])
    ).rejects.toThrow('This organization is not a company');
  });

  it('rejects mutation on a SUSPENDED organization', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ status: OrganizationStatus.SUSPENDED }));
    await expect(
      employerPeopleImportService.commitImport('org1', OrganizationMemberRole.OWNER, 'actor1', 'membership1', [
        row('A Full Name', 'a@example.com', 'CANDIDATE'),
      ])
    ).rejects.toThrow('Organization is suspended');
  });

  it('non-owner/non-manager role is rejected before any row is processed', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    await expect(
      employerPeopleImportService.commitImport('org1', OrganizationMemberRole.MEMBER, 'actor1', 'membership1', [
        row('A Full Name', 'a@example.com', 'CANDIDATE'),
      ])
    ).rejects.toThrow('You do not have permission');
    expect(mockCreateCandidate).not.toHaveBeenCalled();
  });
});

describe('EmployerPeopleImportService.buildTemplateCsv', () => {
  it('produces the minimum required columns and only the allowed userType values', () => {
    const csv = employerPeopleImportService.buildTemplateCsv();
    expect(csv.split('\n')[0]).toBe('name,email,userType');
    expect(csv).toMatch(/RECRUITER/);
    expect(csv).toMatch(/CANDIDATE/);
    expect(csv).not.toMatch(/OWNER|SUPER_ADMIN|TRAINER|STUDENT/);
  });
});
