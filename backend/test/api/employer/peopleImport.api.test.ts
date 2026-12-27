/**
 * Bulk people import over real HTTP + DB — QA Phase 2, group F.
 * Employer: /employer-people/import/{template,preview,commit} (RECRUITER + CANDIDATE rows).
 * Institute: /people/import/{template,preview,commit} (TRAINER + STUDENT rows).
 * Files are generated CSV/XLSX buffers; emails are captured, never sent.
 * A wrong file extension currently answers 500 (multer fileFilter error) — tracked as a defect in
 * backend/test/defects/phase2-F.defect.test.ts and deliberately not asserted here.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import ExcelJS from 'exceljs';
import { api } from '../helpers/app';
import { createUser, addMember } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import OrganizationProvisioningAudit from '../../../src/models/OrganizationProvisioningAudit.model';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import { User } from '../../../src/models/user.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { companyWithStaff, setOrgStatus, as, createCandidateViaApi, CompanyContext, csv, testEmail } from './fixtures';
import { OrganizationInvitationStatus } from '../../../src/constants/organizationInvitation';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const HEADER = ['name', 'email', 'userType'];
const send = (c: CompanyContext, kind: 'preview' | 'commit', file: Buffer, filename = 'people.csv', who = c.staff.owner, path = 'employer-people') =>
  api().post(`${c.base}/${path}/import/${kind}`).set(as(who)).attach('file', file, { filename, contentType: 'text/csv' });

interface PreviewRow {
  index: number;
  email: string;
  status: string;
  reason?: string;
  userType?: string;
}

describe('Employer people import', () => {
  it('[TC-PPL-001] template: CSV with the expected header and example rows; members:view roles can download it, member cannot', async () => {
    const c = await companyWithStaff();
    const res = await api().get(`${c.base}/employer-people/import/template`).set(as(c.staff.recruiter));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toBe('attachment; filename="employer-people-import-template.csv"');
    const lines = res.text.trim().split('\n');
    expect(lines[0]).toBe('name,email,userType');
    expect(lines.slice(1).map((l) => l.split(',')[2])).toEqual(['RECRUITER', 'CANDIDATE']);
    expect((await api().get(`${c.base}/employer-people/import/template`).set(as(c.staff.member))).status).toBe(403);
  });

  it('[TC-PPL-002] preview classifies every row (new, existing user, invalid, duplicate-in-file, already existed, conflicts) and persists nothing', async () => {
    const c = await companyWithStaff();
    const existingCandidateEmail = testEmail('f-imp-existing-cand');
    await createCandidateViaApi(c, { email: existingCandidateEmail });
    const knownUser = await createUser({ label: 'f-imp-known' });
    const newRec = testEmail('f-imp-newrec');
    const newCand = testEmail('f-imp-newcand');
    const file = csv([
      HEADER,
      ['New Recruiter', newRec, 'recruiter'],
      ['Known User', knownUser.email, ' Candidate '],
      ['Bad Email', 'not-an-email', 'CANDIDATE'],
      ['', testEmail('f-imp-noname'), 'CANDIDATE'],
      ['Wrong Type', testEmail('f-imp-admin'), 'ADMIN'],
      ['Mononym', testEmail('f-imp-mono'), 'CANDIDATE'],
      ['New Candidate', newCand, 'CANDIDATE'],
      ['New Candidate Again', newCand.toUpperCase(), 'CANDIDATE'],
      ['Existing Candidate', existingCandidateEmail, 'CANDIDATE'],
      ['The Owner', c.staff.owner.user.email, 'RECRUITER'],
      ['Active Member', c.staff.member.user.email, 'CANDIDATE'],
      ['Active Recruiter', c.staff.recruiter.user.email, 'RECRUITER'],
    ]);
    const res = await send(c, 'preview', file);
    expect(res.status).toBe(200);
    const d = res.body.data;
    const byIndex = Object.fromEntries((d.rows as PreviewRow[]).map((r) => [r.index, r]));
    expect(byIndex[0]).toMatchObject({ status: 'valid_new_user', userType: 'RECRUITER', email: newRec });
    expect(byIndex[1]).toMatchObject({ status: 'valid_existing_user', userType: 'CANDIDATE' });
    expect(byIndex[2]).toMatchObject({ status: 'invalid', reason: 'A valid email is required' });
    expect(byIndex[3]).toMatchObject({ status: 'invalid', reason: 'name is required' });
    expect(byIndex[4]).toMatchObject({ status: 'invalid', reason: 'userType must be exactly RECRUITER or CANDIDATE' });
    expect(byIndex[5]).toMatchObject({ status: 'invalid', reason: 'A full name (first and last) is required for candidates' });
    expect(byIndex[6]).toMatchObject({ status: 'valid_new_user' });
    expect(byIndex[7]).toMatchObject({ status: 'duplicate_in_file' });
    expect(byIndex[8]).toMatchObject({ status: 'already_existed' });
    expect(byIndex[9]).toMatchObject({ status: 'conflict', reason: 'This email is the organization owner' });
    expect(byIndex[10]).toMatchObject({ status: 'conflict', reason: 'This email is already an active member in this employer' });
    expect(byIndex[11]).toMatchObject({ status: 'already_existed' });
    expect(d).toMatchObject({ totalRows: 12, validRows: 3, invalidRows: 4, newUsers: 2, existingUsers: 1, duplicateRows: 1 });

    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id })).toBe(1);
    expect(await OrganizationInvitation.countDocuments({ organizationId: c.organization._id })).toBe(0);
    expect(await User.countDocuments({ email: { $in: [newRec, newCand] } })).toBe(0);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-PPL-003] commit imports valid rows and reports every other row with its reason (partial failure); counts match the database; audit recorded', async () => {
    const c = await companyWithStaff();
    const rec = testEmail('f-imp-c-rec');
    const cand1 = testEmail('f-imp-c-cand1');
    const cand2 = testEmail('f-imp-c-cand2');
    const file = csv([
      HEADER,
      ['Rita Recruiter', rec, 'RECRUITER'],
      ['Carl Candidate', cand1, 'CANDIDATE'],
      ['Cora Middle Candidate', cand2, 'candidate'],
      ['Bad', 'bad@', 'CANDIDATE'],
      ['Carl Again', cand1, 'CANDIDATE'],
      ['The Owner', c.staff.owner.user.email, 'CANDIDATE'],
    ]);
    const res = await send(c, 'commit', file);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 6, created: 2, invited: 1, alreadyExisted: 0, conflict: 1, failed: 2, linkedExisting: 0 });
    const outcomes = (res.body.data.results as Array<{ index: number; outcome: string; error?: string }>).map((r) => [r.index, r.outcome]);
    expect(outcomes).toEqual([
      [0, 'invited'],
      [1, 'created'],
      [2, 'created'],
      [3, 'failed'],
      [4, 'failed'],
      [5, 'conflict'],
    ]);
    const cands = await EmployerCandidate.find({ organizationId: c.organization._id }).sort({ email: 1 }).lean();
    expect(cands.map((x) => [x.email, x.firstName, x.lastName, x.status, x.createdByMembershipId.toString()])).toEqual(
      [
        [cand1, 'Carl', 'Candidate', 'active', c.staff.owner.member._id.toString()],
        [cand2, 'Cora', 'Middle Candidate', 'active', c.staff.owner.member._id.toString()],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    );
    expect(await OrganizationInvitation.findOne({ organizationId: c.organization._id, email: rec }).lean()).toMatchObject({ role: 'recruiter', status: 'pending' });
    // Only the invited recruiter is emailed; candidates are records, not accounts.
    expect(mail.to(rec)).toHaveLength(1);
    expect(mail.to(cand1)).toHaveLength(0);
    expect(await User.countDocuments({ email: cand1 })).toBe(0);
    const audit = await OrganizationProvisioningAudit.findOne({ action: 'people_import_completed', organizationId: c.organization._id }).lean();
    expect(audit?.metadata).toMatchObject({ total: 6, created: 2, invited: 1, conflict: 1, failed: 2 });
  });

  it('[TC-PPL-004] committing the same file again is idempotent: nothing new is created, rows report already_existed', async () => {
    const c = await companyWithStaff();
    const file = csv([HEADER, ['Rob Recruiter', testEmail('f-imp-r2'), 'RECRUITER'], ['Cat Candidate', testEmail('f-imp-c2'), 'CANDIDATE']]);
    await send(c, 'commit', file).expect(200);
    const again = await send(c, 'commit', file);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ total: 2, created: 0, invited: 0, alreadyExisted: 2, failed: 0 });
    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id })).toBe(1);
    expect(await OrganizationInvitation.countDocuments({ organizationId: c.organization._id, status: OrganizationInvitationStatus.PENDING })).toBe(1);
  });

  it('[TC-PPL-005] two concurrent commits of the same candidate file never create duplicate candidates', async () => {
    const c = await companyWithStaff();
    const emails = [testEmail('f-cc-1'), testEmail('f-cc-2'), testEmail('f-cc-3')];
    const file = csv([HEADER, ...emails.map((e, i) => [`Cand Number${i}`, e, 'CANDIDATE'])]);
    const [a, b] = await Promise.all([send(c, 'commit', file), send(c, 'commit', file)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    for (const e of emails) {
      // eslint-disable-next-line no-await-in-loop
      expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id, email: e })).toBe(1);
    }
    expect(a.body.data.created + b.body.data.created).toBe(3);
  });

  it('[TC-PPL-006] XLSX files are parsed like CSV (header row, blank rows skipped)', async () => {
    const c = await companyWithStaff();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('People');
    const email = testEmail('f-xlsx');
    ws.addRow(['Name', 'Email', 'UserType']);
    ws.addRow(['Xena Sheet', email, 'CANDIDATE']);
    ws.addRow([]);
    ws.addRow(['Yuri Sheet', testEmail('f-xlsx2'), 'RECRUITER']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const res = await api()
      .post(`${c.base}/employer-people/import/preview`)
      .set(as(c.staff.owner))
      .attach('file', buffer, { filename: 'people.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ totalRows: 2, validRows: 2, userTypeCounts: { CANDIDATE: 1, RECRUITER: 1 } });
    expect(res.body.data.rows[0]).toMatchObject({ email, status: 'valid_new_user' });
  });

  it('[TC-PPL-007] file-level failures are 400 and import nothing: no file, header-only, more than 200 rows, unparsable CSV, corrupt XLSX', async () => {
    const c = await companyWithStaff();
    const noFile = await api().post(`${c.base}/employer-people/import/preview`).set(as(c.staff.owner));
    expect({ status: noFile.status, message: noFile.body.message }).toEqual({ status: 400, message: 'A file is required' });
    const headerOnly = await send(c, 'commit', csv([HEADER]));
    expect({ status: headerOnly.status, message: headerOnly.body.message }).toEqual({ status: 400, message: 'The uploaded file has no rows' });
    const big = csv([HEADER, ...Array.from({ length: 201 }, (_, i) => [`Bulk Person${i}`, `bulk-${i}@qa.example.com`, 'CANDIDATE'])]);
    const tooMany = await send(c, 'commit', big);
    expect({ status: tooMany.status, message: tooMany.body.message }).toEqual({ status: 400, message: 'Import cannot exceed 200 rows per file' });
    const atLimit = await send(c, 'preview', csv([HEADER, ...Array.from({ length: 200 }, (_, i) => [`Edge Person${i}`, `edge-${i}@qa.example.com`, 'CANDIDATE'])]));
    expect(atLimit.status).toBe(200);
    expect(atLimit.body.data.totalRows).toBe(200);
    const broken = await send(c, 'preview', Buffer.from('name,email,userType\n"Unclosed,quote@qa.example.com,CANDIDATE\n'));
    expect(broken.status).toBe(400);
    const corrupt = await api().post(`${c.base}/employer-people/import/preview`).set(as(c.staff.owner)).attach('file', Buffer.from('not a zip'), { filename: 'x.xlsx' });
    expect({ status: corrupt.status, message: corrupt.body.message }).toEqual({ status: 400, message: 'Could not parse this XLSX file. Please check the file format.' });
    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id })).toBe(0);
  });

  it('[TC-PPL-008] only members:manage roles may preview/commit (recruiter, trainer, member, outsider 403); admin may', async () => {
    const c = await companyWithStaff();
    const file = csv([HEADER, ['Perm Check', testEmail('f-perm'), 'CANDIDATE']]);
    for (const who of ['recruiter', 'trainer', 'member'] as const) {
      expect({ who, status: (await send(c, 'commit', file, 'people.csv', c.staff[who])).status }).toEqual({ who, status: 403 });
    }
    const outsider = await api().post(`${c.base}/employer-people/import/commit`).set(as(c.outsider)).attach('file', file, 'people.csv');
    expect(outsider.status).toBe(403);
    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id })).toBe(0);
    expect((await send(c, 'commit', file, 'people.csv', c.staff.admin)).body.data.created).toBe(1);
  });

  it('[TC-PPL-009] suspended company: preview and commit 409, nothing imported; institute organization on the employer route: 400', async () => {
    const c = await companyWithStaff();
    await setOrgStatus(c, OrganizationStatus.SUSPENDED);
    const file = csv([HEADER, ['Sus Pended', testEmail('f-sus'), 'CANDIDATE']]);
    for (const kind of ['preview', 'commit'] as const) {
      const res = await send(c, kind, file);
      expect({ kind, status: res.status, message: res.body.message }).toEqual({ kind, status: 409, message: 'Organization is suspended' });
    }
    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id })).toBe(0);
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const res = await send(inst, 'preview', file);
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message: 'This organization is not a company' });
  });

  it('[TC-PPL-010] an import into company B never touches company A: same emails become separate records in each tenant', async () => {
    const a = await companyWithStaff();
    const b = await companyWithStaff();
    const email = testEmail('f-shared');
    await send(a, 'commit', csv([HEADER, ['Shared Person', email, 'CANDIDATE']])).expect(200);
    const res = await send(b, 'commit', csv([HEADER, ['Shared Person', email, 'CANDIDATE']]));
    expect(res.body.data.created).toBe(1);
    expect(await EmployerCandidate.countDocuments({ email })).toBe(2);
    expect(await EmployerCandidate.countDocuments({ email, organizationId: a.organization._id })).toBe(1);
  });
});

describe('Institute people import (/people/import)', () => {
  it('[TC-PPL-011] institute owner previews and commits TRAINER + STUDENT rows: trainer invited (email), student created and linked to a new account; template served', async () => {
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    const tpl = await api().get(`${inst.base}/people/import/template`).set(as(inst.staff.owner));
    expect(tpl.status).toBe(200);
    expect(tpl.text.split('\n')[0]).toBe('name,email,userType');

    const trainer = testEmail('f-inst-trainer');
    const student = testEmail('f-inst-student');
    const existingStudentUser = await createUser({ label: 'f-inst-existing' });
    const file = csv([
      HEADER,
      ['Tara Trainer', trainer, 'TRAINER'],
      ['Sam Student', student, 'student'],
      ['Eve Existing', existingStudentUser.email, 'STUDENT'],
      ['Rex Recruiter', testEmail('f-inst-rec'), 'RECRUITER'],
    ]);
    const preview = await send(inst, 'preview', file, 'people.csv', inst.staff.owner, 'people');
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ totalRows: 4, validRows: 3, invalidRows: 1, userTypeCounts: { TRAINER: 1, STUDENT: 2 } });
    expect(await InstituteStudent.countDocuments({ organizationId: inst.organization._id })).toBe(0);

    const commit = await send(inst, 'commit', file, 'people.csv', inst.staff.admin, 'people');
    expect(commit.status).toBe(200);
    // QA-5C (approved QA-BL-009): a person's own existing account is not linked (was created: 1, linkedExisting: 1).
    expect(commit.body.data).toMatchObject({ total: 4, invited: 1, created: 2, linkedExisting: 0, notLinked: 1, failed: 1 });
    expect(await InstituteStudent.countDocuments({ organizationId: inst.organization._id, email: existingStudentUser.email })).toBe(1);
    expect(await OrganizationInvitation.findOne({ organizationId: inst.organization._id, email: trainer }).lean()).toMatchObject({ role: OrganizationMemberRole.TRAINER, status: 'pending' });
    expect(mail.to(trainer)).toHaveLength(1);
    const students = await InstituteStudent.find({ organizationId: inst.organization._id }).lean();
    expect(students).toHaveLength(2);
    const linkedUser = await User.findOne({ email: student }).lean();
    expect(students.find((s) => s.email === student)?.userId?.toString()).toBe(linkedUser?._id.toString());
    expect(students.find((s) => s.email === existingStudentUser.email)?.userId).toBeUndefined();
  });

  it('[TC-PPL-012] the institute import route refuses a company (400) and trainers/members (403); an active member\'s email is a conflict', async () => {
    const company = await companyWithStaff();
    const file = csv([HEADER, ['Tom Trainer', testEmail('f-x'), 'TRAINER']]);
    const res = await send(company, 'preview', file, 'people.csv', company.staff.owner, 'people');
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message: 'This organization is not an institute' });
    const inst = await companyWithStaff({ type: OrganizationType.INSTITUTE });
    expect((await send(inst, 'commit', file, 'people.csv', inst.staff.trainer, 'people')).status).toBe(403);
    expect((await send(inst, 'commit', file, 'people.csv', inst.staff.member, 'people')).status).toBe(403);
    const memberUser = await createUser({ label: 'f-inst-mem' });
    await addMember(inst.organization, memberUser, OrganizationMemberRole.MEMBER);
    const conflict = await send(inst, 'preview', csv([HEADER, ['Mem Ber', memberUser.email, 'STUDENT']]), 'people.csv', inst.staff.owner, 'people');
    expect(conflict.body.data.rows[0]).toMatchObject({ status: 'conflict', reason: 'This email is already an active member in this institute' });
  });
});
