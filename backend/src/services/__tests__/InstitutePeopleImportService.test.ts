/**
 * PR-PEOPLE-1 §5-11 — CSV/XLSX bulk Trainer+Student import: parsing,
 * validation, preview (no persistence), commit (dispatches to
 * already-tested single-row primitives), conflict detection, idempotent
 * re-upload. Category: BULK PARSING [11-19], PREVIEW [20-21], IMPORT
 * [22-29].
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
jest.mock('../../models/InstituteStudent.model', () => ({
  __esModule: true,
  default: { findOne: jest.fn() },
}));
jest.mock('../UserIdentityService', () => {
  const actual = jest.requireActual('../UserIdentityService');
  return { __esModule: true, userIdentityService: { findUserByEmail: jest.fn() }, normalizeEmail: actual.normalizeEmail };
});
jest.mock('../InstituteTrainerService', () => ({
  __esModule: true,
  instituteTrainerService: { inviteTrainer: jest.fn() },
}));
jest.mock('../InstituteStudentService', () => ({
  __esModule: true,
  instituteStudentService: { createStudentWithAccountLink: jest.fn() },
}));
jest.mock('../OrganizationProvisioningAuditService', () => ({
  __esModule: true,
  organizationProvisioningAuditService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import Organization from '../../models/Organization.model';
import OrganizationMember from '../../models/OrganizationMember.model';
import OrganizationInvitation from '../../models/OrganizationInvitation.model';
import InstituteStudent from '../../models/InstituteStudent.model';
import { userIdentityService } from '../UserIdentityService';
import { instituteTrainerService } from '../InstituteTrainerService';
import { instituteStudentService } from '../InstituteStudentService';
import { institutePeopleImportService } from '../InstitutePeopleImportService';
import { OrganizationType, OrganizationStatus } from '../../constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../constants/organizationMember';
import { PeopleImportRawRow } from '../../constants/institutePeopleImport';

const mockOrgFindById = Organization.findById as jest.Mock;
const mockMemberFindOne = OrganizationMember.findOne as jest.Mock;
const mockInviteFindOne = OrganizationInvitation.findOne as jest.Mock;
const mockStudentFindOne = InstituteStudent.findOne as jest.Mock;
const mockFindUserByEmail = userIdentityService.findUserByEmail as jest.Mock;
const mockInviteTrainer = instituteTrainerService.inviteTrainer as jest.Mock;
const mockCreateStudentWithAccountLink = instituteStudentService.createStudentWithAccountLink as jest.Mock;

function makeOrganization(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'org1' },
    type: OrganizationType.INSTITUTE,
    status: OrganizationStatus.ACTIVE,
    ownerUserId: { toString: () => 'owner1' },
    ...overrides,
  };
}

function row(name: string, email: string, userType: string): PeopleImportRawRow {
  return { name, email, userType };
}

/** Both InstituteStudent.findOne(...).select(...) and OrganizationInvitation.findOne(...).select(...) are chainable Mongoose queries — mock the chain, not a bare resolved value. */
function selectResolves(value: unknown) {
  return { select: jest.fn().mockResolvedValue(value) };
}

describe('InstitutePeopleImportService — parsing', () => {
  it('[11] parses a valid CSV file', async () => {
    const csv = 'name,email,userType\nJane Trainer,jane@example.com,TRAINER\nJohn Student,john@example.com,STUDENT\n';
    const rows = await institutePeopleImportService.parseUploadedFile(Buffer.from(csv), 'people.csv');
    expect(rows).toEqual([
      { name: 'Jane Trainer', email: 'jane@example.com', userType: 'TRAINER' },
      { name: 'John Student', email: 'john@example.com', userType: 'STUDENT' },
    ]);
  });

  it('[13] rejects an unsupported file type', async () => {
    await expect(institutePeopleImportService.parseUploadedFile(Buffer.from('x'), 'people.pdf')).rejects.toThrow(
      'Unsupported file type'
    );
  });

  it('[14] a header-only CSV (no data rows) parses to an empty array', async () => {
    const rows = await institutePeopleImportService.parseUploadedFile(Buffer.from('name,email,userType\n'), 'people.csv');
    expect(rows).toEqual([]);
  });
});

describe('InstitutePeopleImportService.previewImport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMemberFindOne.mockResolvedValue(null);
    mockInviteFindOne.mockReturnValue(selectResolves(null));
    mockStudentFindOne.mockReturnValue(selectResolves(null));
    mockFindUserByEmail.mockResolvedValue(null);
  });

  it('[21] reports correct counts for a mixed batch: new trainer, new student, invalid row, duplicate-in-file, already-existing student', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockStudentFindOne.mockImplementation(({ email }: any) => selectResolves(email === 'already@example.com' ? { _id: 's1' } : null));

    const rows: PeopleImportRawRow[] = [
      row('Jane Trainer', 'jane.trainer@example.com', 'TRAINER'),
      row('John Student', 'john.student@example.com', 'STUDENT'),
      row('', 'blank-name@example.com', 'STUDENT'), // invalid — no name
      row('Dup', 'jane.trainer@example.com', 'TRAINER'), // duplicate email within file
      row('Already', 'already@example.com', 'STUDENT'), // already an Institute Student
    ];

    const preview = await institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, rows);

    expect(preview.totalRows).toBe(5);
    expect(preview.newUsers).toBe(2); // jane.trainer + john.student
    expect(preview.duplicateRows).toBe(1);
    expect(preview.invalidRows).toBe(1);
    expect(preview.userTypeCounts.TRAINER).toBe(2); // both TRAINER rows (dup counted by userType regardless of status)
    expect(preview.userTypeCounts.STUDENT).toBe(2);
    expect(preview.rows.find((r) => r.email === 'already@example.com')?.status).toBe('already_existed');
  });

  it('[16/17] rejects OWNER/SUPER_ADMIN/RECRUITER/ADMIN as userType — only TRAINER/STUDENT are ever accepted', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());

    for (const bad of ['OWNER', 'SUPER_ADMIN', 'RECRUITER', 'ADMIN', 'MEMBER', 'anything-else']) {
      const preview = await institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
        row('Someone', `someone-${bad}@example.com`, bad),
      ]);
      expect(preview.rows[0].status).toBe('invalid');
      expect(preview.rows[0].reason).toMatch(/TRAINER or STUDENT/);
    }
  });

  it('[18] normalizes email case/whitespace so the same person is never treated as two different rows', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const preview = await institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Jane', '  Jane@Example.com  ', 'TRAINER'),
      row('Jane Again', 'jane@example.com', 'TRAINER'),
    ]);
    expect(preview.rows[0].status).not.toBe('duplicate_in_file');
    expect(preview.rows[1].status).toBe('duplicate_in_file');
  });

  it('[19] enforces the max-row limit', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    const rows = Array.from({ length: 201 }, (_, i) => row(`Person ${i}`, `p${i}@example.com`, 'STUDENT'));
    await expect(institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, rows)).rejects.toThrow(
      'cannot exceed 200 rows'
    );
  });

  it('[20] never creates/mutates anything — no service/model write method is ever called during preview', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    await institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Jane', 'jane@example.com', 'TRAINER'),
      row('John', 'john@example.com', 'STUDENT'),
    ]);
    expect(mockInviteTrainer).not.toHaveBeenCalled();
    expect(mockCreateStudentWithAccountLink).not.toHaveBeenCalled();
  });

  it('9E — an existing active TRAINER uploaded as STUDENT is flagged as a conflict, never silently converted', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue({ status: OrganizationMemberStatus.ACTIVE, role: OrganizationMemberRole.TRAINER });

    const preview = await institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Existing Trainer', 'trainer@example.com', 'STUDENT'),
    ]);

    expect(preview.rows[0].status).toBe('conflict');
    expect(preview.rows[0].reason).toMatch(/already an active trainer/i);
  });

  it('9F — an existing linked STUDENT uploaded as TRAINER is flagged as a conflict, never silently converted', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue(null);
    mockStudentFindOne.mockImplementation((query: any) => selectResolves(query.userId ? { _id: 's1' } : null));

    const preview = await institutePeopleImportService.previewImport('org1', OrganizationMemberRole.OWNER, [
      row('Existing Student', 'student@example.com', 'TRAINER'),
    ]);

    expect(preview.rows[0].status).toBe('conflict');
    expect(preview.rows[0].reason).toMatch(/already linked as a Student/i);
  });
});

describe('InstitutePeopleImportService.commitImport', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMemberFindOne.mockResolvedValue(null);
    mockInviteFindOne.mockReturnValue(selectResolves(null));
    mockStudentFindOne.mockReturnValue(selectResolves(null));
    mockFindUserByEmail.mockResolvedValue(null);
  });

  it('[22/25] valid rows are imported and partial success is reported when one row fails', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockInviteTrainer.mockResolvedValueOnce({ id: 'inv1' }).mockRejectedValueOnce(new Error('boom'));
    mockCreateStudentWithAccountLink.mockResolvedValue({ student: { id: 's1' }, accountLinkStatus: 'linked_new_user' });

    const rows: PeopleImportRawRow[] = [
      row('Jane Trainer', 'jane@example.com', 'TRAINER'),
      row('Failing Trainer', 'failing@example.com', 'TRAINER'),
      row('John Student', 'john@example.com', 'STUDENT'),
    ];

    const result = await institutePeopleImportService.commitImport('org1', OrganizationMemberRole.OWNER, 'actor1', rows);

    expect(result.total).toBe(3);
    expect(result.invited).toBe(1);
    expect(result.created).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.results.find((r) => r.email === 'failing@example.com')?.outcome).toBe('failed');
  });

  it('[23] an existing user resolved for a STUDENT row is reported as linked_existing, not created', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockCreateStudentWithAccountLink.mockResolvedValue({ student: { id: 's1' }, accountLinkStatus: 'linked_existing_user' });

    const result = await institutePeopleImportService.commitImport(
      'org1',
      OrganizationMemberRole.OWNER,
      'actor1',
      [row('John', 'john@example.com', 'STUDENT')]
    );

    expect(result.linkedExisting).toBe(1);
    expect(result.created).toBe(0);
  });

  it('[24/28] re-uploading a file whose student row already exists in this institute is idempotent — reported as already_existed, never creates a duplicate roster row', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockStudentFindOne.mockReturnValue(selectResolves({ _id: 's1' })); // already exists

    const result = await institutePeopleImportService.commitImport(
      'org1',
      OrganizationMemberRole.OWNER,
      'actor1',
      [row('John', 'john@example.com', 'STUDENT')]
    );

    expect(result.alreadyExisted).toBe(1);
    expect(mockCreateStudentWithAccountLink).not.toHaveBeenCalled();
  });

  it('[29] a conflict row (existing Trainer uploaded as Student) is reported as conflict, never dispatched to either creation path', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    mockFindUserByEmail.mockResolvedValue({ _id: { toString: () => 'u1' } });
    mockMemberFindOne.mockResolvedValue({ status: OrganizationMemberStatus.ACTIVE, role: OrganizationMemberRole.TRAINER });

    const result = await institutePeopleImportService.commitImport(
      'org1',
      OrganizationMemberRole.OWNER,
      'actor1',
      [row('Existing Trainer', 'trainer@example.com', 'STUDENT')]
    );

    expect(result.conflict).toBe(1);
    expect(mockCreateStudentWithAccountLink).not.toHaveBeenCalled();
    expect(mockInviteTrainer).not.toHaveBeenCalled();
  });

  it('rejects for a COMPANY organization (Institute-only)', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ type: OrganizationType.COMPANY }));
    await expect(
      institutePeopleImportService.commitImport('org1', OrganizationMemberRole.OWNER, 'actor1', [row('A', 'a@example.com', 'STUDENT')])
    ).rejects.toThrow('This organization is not an institute');
  });

  it('rejects mutation on a SUSPENDED organization', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization({ status: OrganizationStatus.SUSPENDED }));
    await expect(
      institutePeopleImportService.commitImport('org1', OrganizationMemberRole.OWNER, 'actor1', [row('A', 'a@example.com', 'STUDENT')])
    ).rejects.toThrow('Organization is suspended');
  });

  it('non-owner/non-manager role is rejected before any row is processed', async () => {
    mockOrgFindById.mockResolvedValue(makeOrganization());
    await expect(
      institutePeopleImportService.commitImport('org1', OrganizationMemberRole.MEMBER, 'actor1', [row('A', 'a@example.com', 'STUDENT')])
    ).rejects.toThrow('You do not have permission');
    expect(mockCreateStudentWithAccountLink).not.toHaveBeenCalled();
  });
});

describe('InstitutePeopleImportService.buildTemplateCsv', () => {
  it('produces the minimum required columns and only the allowed userType values', () => {
    const csv = institutePeopleImportService.buildTemplateCsv();
    expect(csv.split('\n')[0]).toBe('name,email,userType');
    expect(csv).toMatch(/TRAINER/);
    expect(csv).toMatch(/STUDENT/);
    expect(csv).not.toMatch(/OWNER|SUPER_ADMIN|RECRUITER/);
  });
});
