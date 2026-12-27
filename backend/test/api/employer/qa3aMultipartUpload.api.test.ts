/**
 * QA-3A (QA-BL-160): the employer API client's uploads deliver the actual file bytes to the real backend.
 *
 * The request bodies here are built with the frontend client's own multipart helper
 * (frontend/src/api/multipart.ts: buildMultipartBody + multipartRequestConfig, used by
 * employerApi.previewPeopleImport / commitPeopleImport / uploadCandidateResume) with the same field names
 * ("file", "resume"). The helper clears the axios instance's JSON Content-Type, so the browser encodes the
 * FormData itself as multipart/form-data with its boundary; the WHATWG encoder (Node's undici Request, the
 * same algorithm a browser uses) produces that exact wire body here, which is then sent to the real Express
 * app (in process, in-memory MongoDB, local file storage under the QA guard; no network, no email, no AI).
 * A control case sends what the client sent before the fix (application/json {"file":{}}) and shows the
 * backend receives no file.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { createHash } from 'crypto';
import ExcelJS from 'exceljs';
import { api } from '../helpers/app';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import OrganizationInvitation from '../../../src/models/OrganizationInvitation.model';
import EmployerCandidateResumeSource from '../../../src/models/EmployerCandidateResumeSource.model';
import { as, companyWithStaff, createCandidateViaApi, CompanyContext, csv, testEmail } from './fixtures';
import { buildMultipartBody, multipartRequestConfig } from '../../../../frontend/src/api/multipart';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

interface WireRequest {
  contentType: string;
  body: Buffer;
}

/** Encodes a FormData body exactly as the browser does when the request leaves Content-Type unset. */
async function encodeLikeBrowser(form: FormData): Promise<WireRequest> {
  const config = multipartRequestConfig();
  // The client's request config must clear the JSON default, otherwise axios serialises FormData to JSON.
  expect(config.headers).toEqual({ 'Content-Type': undefined });
  const encoded = new Request('http://client.invalid/upload', { method: 'POST', body: form });
  return { contentType: encoded.headers.get('content-type') || '', body: Buffer.from(await encoded.arrayBuffer()) };
}

const postWire = (c: CompanyContext, path: string, wire: WireRequest) =>
  api().post(`${c.base}${path}`).set(as(c.staff.owner)).set('Content-Type', wire.contentType).send(wire.body);

const fileOf = (bytes: Buffer, name: string, type: string) => new File([new Uint8Array(bytes)], name, { type });
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('QA-BL-160 employer uploads built by the fixed client reach the backend with their bytes', () => {
  it('[TC-QA3A-UPL-001] people import preview and commit parse the rows of a CSV sent as the client\'s multipart "file" part', async () => {
    const c = await companyWithStaff();
    const recruiterEmail = testEmail('qa3a-upl-rec');
    const candidateEmail = testEmail('qa3a-upl-cand');
    const bytes = csv([
      ['name', 'email', 'userType'],
      ['Rhea Recruiter', recruiterEmail, 'RECRUITER'],
      ['Cyrus Candidate', candidateEmail, 'CANDIDATE'],
    ]);

    const previewWire = await encodeLikeBrowser(buildMultipartBody({ file: fileOf(bytes, 'people.csv', 'text/csv') }));
    expect(previewWire.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(previewWire.body.includes(bytes)).toBe(true);
    const preview = await postWire(c, '/employer-people/import/preview', previewWire);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ totalRows: 2, validRows: 2, userTypeCounts: { CANDIDATE: 1, RECRUITER: 1 } });
    expect(preview.body.data.rows.map((r: { email: string }) => r.email)).toEqual([recruiterEmail, candidateEmail]);
    // Preview persists nothing.
    expect(await EmployerCandidate.countDocuments({ organizationId: c.organization._id, email: candidateEmail })).toBe(0);

    const commitWire = await encodeLikeBrowser(buildMultipartBody({ file: fileOf(bytes, 'people.csv', 'text/csv') }));
    const commit = await postWire(c, '/employer-people/import/commit', commitWire);
    expect(commit.status).toBe(200);
    expect(commit.body.data).toMatchObject({ total: 2, created: 1, invited: 1, failed: 0 });
    const created = await EmployerCandidate.findOne({ organizationId: c.organization._id, email: candidateEmail }).lean();
    expect(created).toMatchObject({ firstName: 'Cyrus', lastName: 'Candidate', status: 'active' });
    expect(await OrganizationInvitation.countDocuments({ organizationId: c.organization._id, email: recruiterEmail })).toBe(1);
  });

  it('[TC-QA3A-UPL-002] people import preview parses an XLSX workbook sent as the client\'s multipart "file" part', async () => {
    const c = await companyWithStaff();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('People');
    const email = testEmail('qa3a-upl-xlsx');
    ws.addRow(['Name', 'Email', 'UserType']);
    ws.addRow(['Xavier Sheet', email, 'CANDIDATE']);
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    const wire = await encodeLikeBrowser(
      buildMultipartBody({ file: fileOf(bytes, 'people.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') })
    );
    const res = await postWire(c, '/employer-people/import/preview', wire);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ totalRows: 1, validRows: 1, userTypeCounts: { CANDIDATE: 1 } });
    expect(res.body.data.rows[0]).toMatchObject({ email, status: 'valid_new_user' });
  });

  it('[TC-QA3A-UPL-003] candidate resume upload stores the exact PDF bytes sent as the client\'s multipart "resume" part (size, SHA-256, type, download)', async () => {
    const c = await companyWithStaff();
    const candidateId = await createCandidateViaApi(c);
    // A small PDF-signed file that also carries every byte value, so any text re-encoding would change it.
    const bytes = Buffer.concat([Buffer.from('%PDF-1.4\n% QA-3A resume\n'), Buffer.from(Array.from({ length: 256 }, (_, i) => i)), Buffer.from('\n%%EOF\n')]);
    const wire = await encodeLikeBrowser(buildMultipartBody({ resume: fileOf(bytes, 'cv.pdf', 'application/pdf') }));
    const res = await postWire(c, `/candidates/${candidateId}/resumes`, wire);
    expect(res.status).toBe(201);
    const resume = res.body.data.resume;
    expect(resume).toMatchObject({ candidateId, version: 1, isCurrent: true, originalFileName: 'cv.pdf', mimeType: 'application/pdf', fileSize: bytes.length, fileExtension: '.pdf' });
    const stored = await EmployerCandidateResumeSource.findById(resume.id).lean();
    expect(stored?.checksumSha256).toBe(sha256(bytes));

    const download = await api()
      .get(`${c.base}/candidates/${candidateId}/resumes/${resume.id}/file`)
      .set(as(c.staff.owner))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (d: Buffer) => chunks.push(d));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toContain('application/pdf');
    expect(Buffer.compare(download.body as Buffer, bytes)).toBe(0);
  });

  it('[TC-QA3A-UPL-004] control: the pre-fix request (application/json {"file":{}} / {"resume":{}}) delivers no file and is refused', async () => {
    const c = await companyWithStaff();
    const candidateId = await createCandidateViaApi(c);
    const preview = await api().post(`${c.base}/employer-people/import/preview`).set(as(c.staff.owner)).send({ file: {} });
    expect({ status: preview.status, message: preview.body.message }).toEqual({ status: 400, message: 'A file is required' });
    const upload = await api().post(`${c.base}/candidates/${candidateId}/resumes`).set(as(c.staff.owner)).send({ resume: {} });
    expect({ status: upload.status, message: upload.body.message }).toEqual({ status: 400, message: 'A resume file is required (field name "resume")' });
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId })).toBe(0);
  });
});
