/**
 * QA-5C regression for QA-BL-139 item (7) only (approved; module M10/M19): personal data must never be written back
 * onto an anonymized candidate (anonymizedAt set, or full legacy evidence). updateCandidate already refused with
 * 409 CANDIDATE_ANONYMIZED (QA-BL-137). Now the other write paths do the same:
 *  - resume upload (a new resume file is personal data attached to the row): 409 CANDIDATE_ANONYMIZED, nothing stored;
 *  - resume re-parse (the parsed profile is personal data): 409 CANDIDATE_ANONYMIZED, no analysis row, no AI call;
 *  - people import: a row matching an anonymized candidate is skipped and reported as a conflict with a clear reason;
 *    the anonymized row is never updated and no candidate is created for it.
 * Reads stay allowed. A live candidate is unaffected.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { as, companyWithStaff, CompanyContext, createCandidateViaApi, csv, testEmail } from './fixtures';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerCandidateResumeSource from '../../../src/models/EmployerCandidateResumeSource.model';
import EmployerCandidateResumeAnalysis from '../../../src/models/EmployerCandidateResumeAnalysis.model';
import { fileStorageService } from '../../../src/services/FileStorageService';
import { ANONYMIZED_CANDIDATE_IMPORT_REASON } from '../../../src/services/EmployerPeopleImportService';
import { deletionPlaceholderEmail, LEGACY_DELETION_PLACEHOLDER_DOMAIN } from '../../../src/utils/deletionPlaceholder';

let mail: EmailSink;
let ctx: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
});
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
});

const RESUME = Buffer.from('Real Person\nreal.person@qa.example.com\n+1 555 010 7788\nBackend engineer.\n');
const upload = (candidateId: string, who = ctx.staff.owner) =>
  api().post(`${ctx.base}/candidates/${candidateId}/resumes`).set(as(who)).attach('resume', RESUME, { filename: 'real-person.txt', contentType: 'text/plain' });
const analyze = (candidateId: string, who = ctx.staff.owner) => api().post(`${ctx.base}/candidates/${candidateId}/resumes/analyze`).set(as(who));
const importFile = (kind: 'preview' | 'commit', rows: string[][]) =>
  api()
    .post(`${ctx.base}/employer-people/import/${kind}`)
    .set(as(ctx.staff.owner))
    .attach('file', csv([['name', 'email', 'userType'], ...rows]), { filename: 'people.csv', contentType: 'text/csv' });

async function anonymizedCandidate(label: string): Promise<string> {
  const id = await createCandidateViaApi(ctx, { firstName: 'Real', lastName: 'Person', email: testEmail(label), phone: '+1 555 010 7788' });
  const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
  expect(res.status).toBe(200);
  expect((await EmployerCandidate.findById(id).lean())!.anonymizedAt).toBeInstanceOf(Date);
  return id;
}

async function expectStillAnonymized(id: string): Promise<void> {
  const stored = (await EmployerCandidate.findById(id).lean())!;
  expect(stored).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate' });
  expect(stored.phone).toBeUndefined();
  expect(JSON.stringify(stored)).not.toMatch(/Real|Person|555 010 7788/);
}

describe('QA-BL-139 (7) resume writes on an anonymized candidate are refused', () => {
  it('[TC-QA5C-CAN-001] resume upload is 409 CANDIDATE_ANONYMIZED for every editor role; no file is stored and no resume row is created', async () => {
    const id = await anonymizedCandidate('qa5c-anon-upload');
    const store = jest.spyOn(fileStorageService, 'uploadFile');
    for (const who of [ctx.staff.owner, ctx.staff.admin, ctx.staff.recruiter]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await upload(id, who);
      expect({ status: res.status, code: res.body.code }).toEqual({ status: 409, code: 'CANDIDATE_ANONYMIZED' });
      expect(res.body.message).toMatch(/anonymized/);
    }
    expect(store).not.toHaveBeenCalled();
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: new Types.ObjectId(id) })).toBe(0);
    await expectStillAnonymized(id);
  });

  it('[TC-QA5C-CAN-002] resume re-parse is 409 CANDIDATE_ANONYMIZED even if a resume row is still present; no analysis is created', async () => {
    const id = await anonymizedCandidate('qa5c-anon-parse');
    // A resume row left behind (e.g. written by a request racing the anonymization) must still never be parsed.
    await EmployerCandidateResumeSource.collection.insertOne({
      organizationId: ctx.organization._id,
      candidateId: new Types.ObjectId(id),
      version: 1,
      isCurrent: true,
      originalFileName: 'left-behind.txt',
      storedFileName: 'qa5c/left-behind.txt',
      mimeType: 'text/plain',
      fileSize: RESUME.length,
      fileExtension: '.txt',
      sourceType: 'upload',
      uploadedByMembershipId: ctx.staff.owner.member._id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const download = jest.spyOn(fileStorageService, 'downloadFile');
    for (const who of [ctx.staff.owner, ctx.staff.recruiter]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await analyze(id, who);
      expect({ status: res.status, code: res.body.code }).toEqual({ status: 409, code: 'CANDIDATE_ANONYMIZED' });
    }
    expect(download).not.toHaveBeenCalled();
    expect(await EmployerCandidateResumeAnalysis.countDocuments({ candidateId: new Types.ObjectId(id) })).toBe(0);
  });

  it('[TC-QA5C-CAN-003] a legacy-anonymized row (no anonymizedAt, full legacy evidence) is refused the same way', async () => {
    const id = await anonymizedCandidate('qa5c-anon-legacy');
    await EmployerCandidate.collection.updateOne({ _id: new Types.ObjectId(id) }, { $unset: { anonymizedAt: 1 } });
    expect((await upload(id)).body.code).toBe('CANDIDATE_ANONYMIZED');
    expect((await analyze(id)).body.code).toBe('CANDIDATE_ANONYMIZED');
  });

  it('[TC-QA5C-CAN-004] reads stay allowed on an anonymized candidate (resume history and analysis reads are not refused)', async () => {
    const id = await anonymizedCandidate('qa5c-anon-read');
    const resumes = await api().get(`${ctx.base}/candidates/${id}/resumes`).set(as(ctx.staff.recruiter));
    expect(resumes.status).toBe(200);
    const analysis = await api().get(`${ctx.base}/candidates/${id}/resumes/analysis`).set(as(ctx.staff.recruiter));
    expect(analysis.body.code).not.toBe('CANDIDATE_ANONYMIZED');
  });

  it('[TC-QA5C-CAN-005] a live (never anonymized) candidate still accepts a resume upload', async () => {
    const id = await createCandidateViaApi(ctx, { email: testEmail('qa5c-live-upload') });
    const res = await upload(id, ctx.staff.recruiter);
    expect(res.status).toBe(201);
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: new Types.ObjectId(id) })).toBe(1);
  });
});

describe('QA-BL-139 (7) people import never re-fills an anonymized candidate', () => {
  /** An anonymized row whose placeholder is on the legacy domain, the only placeholder form the import's email check accepts. */
  async function legacyDomainAnonymized(label: string): Promise<{ id: string; email: string }> {
    const id = await anonymizedCandidate(label);
    const email = deletionPlaceholderEmail(id).replace(/@.*$/, `@${LEGACY_DELETION_PLACEHOLDER_DOMAIN}`);
    await EmployerCandidate.collection.updateOne({ _id: new Types.ObjectId(id) }, { $set: { email } });
    return { id, email };
  }

  it('[TC-QA5C-CAN-006] preview reports a row matching an anonymized candidate as a conflict with the anonymized reason and persists nothing', async () => {
    const { id, email } = await legacyDomainAnonymized('qa5c-imp-anon-preview');
    const res = await importFile('preview', [['Real Person', email, 'CANDIDATE']]);
    expect(res.status).toBe(200);
    expect(res.body.data.rows[0]).toMatchObject({ email, status: 'conflict', reason: ANONYMIZED_CANDIDATE_IMPORT_REASON });
    expect(res.body.data.validRows).toBe(0);
    await expectStillAnonymized(id);
  });

  it('[TC-QA5C-CAN-007] commit skips that row and reports it (outcome conflict), never updates the anonymized row and creates no candidate for it; other rows still import', async () => {
    const { id, email } = await legacyDomainAnonymized('qa5c-imp-anon-commit');
    const liveEmail = testEmail('qa5c-imp-live');
    const before = await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id });
    const res = await importFile('commit', [
      ['Real Person', email, 'CANDIDATE'],
      ['Nikhil Rao', liveEmail, 'CANDIDATE'],
    ]);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 2, created: 1, conflict: 1 });
    expect(res.body.data.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email, outcome: 'conflict', error: ANONYMIZED_CANDIDATE_IMPORT_REASON }),
        expect.objectContaining({ email: liveEmail, outcome: 'created' }),
      ])
    );
    expect(await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id })).toBe(before + 1);
    expect(await EmployerCandidate.countDocuments({ organizationId: ctx.organization._id, email })).toBe(1);
    await expectStillAnonymized(id);
  });

  it('[TC-QA5C-CAN-008] a row matching a live candidate is still reported as already existed (unchanged behaviour)', async () => {
    const liveEmail = testEmail('qa5c-imp-existing');
    await createCandidateViaApi(ctx, { email: liveEmail });
    const res = await importFile('preview', [['Quinn Applicant', liveEmail, 'CANDIDATE']]);
    expect(res.body.data.rows[0]).toMatchObject({ email: liveEmail, status: 'already_existed' });
  });
});
