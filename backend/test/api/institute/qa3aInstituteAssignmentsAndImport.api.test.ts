/**
 * QA-3A institute regressions over real HTTP against the isolated in-memory database (module M07).
 *
 * QA-BL-140: GET /organizations/:id/interview-assignments returned only studentId/templateId, and the
 * Interview Assignments page resolved names from one roster lookup capped at 100 active students, so rows
 * for students beyond the first 100 (or inactive ones) showed raw IDs. Each row now carries studentName and
 * templateName, resolved with one organization-scoped query per collection for the whole page.
 *
 * QA-BL-160 (institute part): the institute client posted FormData on a JSON-default axios instance, so the
 * file never reached the server. These tests send the request body the fixed client produces: a WHATWG
 * FormData with the chosen file under the "file" field, serialized by the platform into
 * multipart/form-data with its own boundary, and assert the server parsed the file's actual rows.
 *
 * Emails are captured, never sent.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import ExcelJS from 'exceljs';
import { Types } from 'mongoose';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteInterviewTemplate from '../../../src/models/InstituteInterviewTemplate.model';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import { api } from '../helpers/app';
import { authHeader, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { as, assignInterview, createInstituteWorld, createStudent, createTemplate, InstituteWorld, Json } from './fixtures';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

describe('QA-BL-140 interview assignment rows carry student and template names', () => {
  const ROSTER = 105;
  let world: InstituteWorld;
  let templateId: string;
  let studentIds: string[];
  const nameOf = (i: number) => `Roster${String(i).padStart(3, '0')} Student`;

  beforeAll(async () => {
    world = await createInstituteWorld();
    const bulk = await as(world.owner.token).post(`${world.base}/students/bulk`, {
      students: Array.from({ length: ROSTER }, (_, i) => ({ firstName: `Roster${String(i).padStart(3, '0')}`, lastName: 'Student' })),
    });
    expect(bulk.status).toBe(200);
    expect(bulk.body.data.created).toBe(ROSTER);
    const rows = await InstituteStudent.find({ organizationId: world.organization._id }).lean();
    studentIds = rows.sort((a, b) => a.firstName.localeCompare(b.firstName)).map((s) => s._id.toString());
    ({ templateId } = await createTemplate(world, {}, { name: 'QA Org-wide Mock Round' }));
    await assignInterview(world, templateId, studentIds);
  });

  it('[TC-QA3A-INST-001] with more than 100 active students, every assignment row (pages 1 and 2) names its student and template, including students outside the first 100 of the roster lookup', async () => {
    const roster = await as(world.owner.token).get(`${world.base}/students?limit=100&status=active`);
    expect(roster.status).toBe(200);
    expect(roster.body.data.pagination.total).toBe(ROSTER);
    const inFirst100 = new Set<string>(roster.body.data.students.map((s: Json) => s.id));
    const beyond = studentIds.filter((id) => !inFirst100.has(id));
    expect(beyond).toHaveLength(ROSTER - 100);

    const rows: Json[] = [];
    for (const page of [1, 2]) {
      const res = await as(world.owner.token).get(`${world.base}/interview-assignments?page=${page}&limit=100`);
      expect(res.status).toBe(200);
      rows.push(...res.body.data.assignments);
    }
    expect(rows).toHaveLength(ROSTER);
    const expectedName = new Map(studentIds.map((id, i) => [id, nameOf(i)]));
    for (const row of rows) {
      expect(row.studentName).toBe(expectedName.get(row.studentId));
      expect(row.templateName).toBe('QA Org-wide Mock Round');
      // Existing fields are unchanged (additive response change).
      expect(row).toMatchObject({ studentId: expect.any(String), templateId, status: 'assigned', organizationId: world.orgId });
    }
    for (const id of beyond) {
      expect(rows.find((r) => r.studentId === id)!.studentName).toBe(expectedName.get(id));
    }
  });

  it('[TC-QA3A-INST-002] names are resolved with one batched student query and one template query per page (no per-row lookups), also for an inactive student and a student without a last name', async () => {
    const solo = await createStudent(world, { firstName: 'Kiran', lastName: undefined });
    await assignInterview(world, templateId, [solo.id]);
    const deactivated = await as(world.owner.token).del(`${world.base}/students/${studentIds[0]}`);
    expect(deactivated.status).toBe(200);

    const studentFind = jest.spyOn(InstituteStudent, 'find');
    const templateFind = jest.spyOn(InstituteInterviewTemplate, 'find');
    try {
      const res = await as(world.owner.token).get(`${world.base}/interview-assignments?page=1&limit=100`);
      expect(res.status).toBe(200);
      expect(res.body.data.assignments).toHaveLength(100);
      expect(studentFind).toHaveBeenCalledTimes(1);
      expect(templateFind).toHaveBeenCalledTimes(1);
    } finally {
      studentFind.mockRestore();
      templateFind.mockRestore();
    }

    const soloRow = await as(world.owner.token).get(`${world.base}/interview-assignments?studentId=${solo.id}`);
    expect(soloRow.body.data.assignments[0].studentName).toBe('Kiran');
    const inactiveRow = await as(world.owner.token).get(`${world.base}/interview-assignments?studentId=${studentIds[0]}`);
    expect(inactiveRow.body.data.assignments[0].studentName).toBe(nameOf(0));
  });

  it('[TC-QA3A-INST-003] tenant isolation: a row whose student or template id belongs to another institute never receives that institute\'s names, and each institute lists only its own rows', async () => {
    const other = await createInstituteWorld();
    const foreignStudent = await createStudent(other, { firstName: 'Foreign', lastName: 'Secret' });
    const { templateId: foreignTemplateId } = await createTemplate(other, {}, { name: 'Foreign Template Secret' });
    await assignInterview(other, foreignTemplateId, [foreignStudent.id]);

    // A cross-tenant reference cannot be created through the API (assign validates both ids against the
    // organization), so it is planted directly to prove the name lookup itself is tenant-scoped.
    const planted = await InstituteStudentInterviewAssignment.create({
      organizationId: world.organization._id,
      studentId: new Types.ObjectId(foreignStudent.id),
      templateId: new Types.ObjectId(foreignTemplateId),
      assignedByMembershipId: world.owner.membership!._id,
    });

    const res = await as(world.owner.token).get(`${world.base}/interview-assignments?studentId=${foreignStudent.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.assignments).toHaveLength(1);
    expect(res.body.data.assignments[0]).toMatchObject({ assignmentId: planted._id.toString(), studentName: null, templateName: null });
    expect(JSON.stringify(res.body)).not.toMatch(/Foreign|Secret/);

    const all = await as(world.owner.token).get(`${world.base}/interview-assignments?page=1&limit=100`);
    expect(JSON.stringify(all.body)).not.toMatch(/Foreign|Secret/);

    const theirs = await as(other.owner.token).get(`${other.base}/interview-assignments`);
    expect(theirs.body.data.assignments).toHaveLength(1);
    expect(theirs.body.data.assignments[0]).toMatchObject({ studentName: 'Foreign Secret', templateName: 'Foreign Template Secret' });
    expect(JSON.stringify(theirs.body)).not.toMatch(/Roster\d{3}/);

    expect((await as(world.outsider.token).get(`${world.base}/interview-assignments`)).status).toBe(403);
  });
});

describe('QA-BL-160 people import receives the file bytes the institute client sends', () => {
  const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  /** What instituteApi.previewPeopleImport/commitPeopleImport send: buildMultipartBody({ file }) with no hand-set Content-Type. */
  async function clientMultipart(bytes: Buffer, fileName: string, type: string): Promise<{ contentType: string; body: Buffer }> {
    const formData = new FormData();
    formData.append('file', new Blob([bytes], { type }), fileName);
    const encoded = new Request('http://client.invalid/', { method: 'POST', body: formData });
    return { contentType: encoded.headers.get('content-type') as string, body: Buffer.from(await encoded.arrayBuffer()) };
  }

  const post = async (world: InstituteWorld, step: 'preview' | 'commit', upload: { contentType: string; body: Buffer }) =>
    api().post(`${world.base}/people/import/${step}`).set(authHeader(world.owner.token)).set('Content-Type', upload.contentType).send(upload.body);

  it('[TC-QA3A-INST-004] preview parses the rows of a CSV sent as browser-encoded multipart/form-data under "file", and persists nothing', async () => {
    const world = await createInstituteWorld();
    const student = testEmail('qa3a-csv-student');
    const trainer = testEmail('qa3a-csv-trainer');
    const csv = Buffer.from(`name,email,userType\nRavi Kumar,${student},STUDENT\nTara Trainer,${trainer},TRAINER\nBroken,not-an-email,STUDENT\n`);
    const upload = await clientMultipart(csv, 'people.csv', 'text/csv');
    expect(upload.contentType).toMatch(/^multipart\/form-data; boundary=/);

    const res = await post(world, 'preview', upload);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ totalRows: 3, validRows: 2, invalidRows: 1, newUsers: 2 });
    expect(res.body.data.rows.map((r: Json) => [r.email, r.status])).toEqual([
      [student, 'valid_new_user'],
      [trainer, 'valid_new_user'],
      ['not-an-email', 'invalid'],
    ]);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);
    expect(mail.messages).toHaveLength(0);
  });

  it('[TC-QA3A-INST-005] commit imports exactly the rows of the re-sent CSV file; the pre-fix JSON body {"file":{}} carries no file and is refused', async () => {
    const world = await createInstituteWorld();
    const student = testEmail('qa3a-commit-student');
    const csv = Buffer.from(`name,email,userType\nAsha Import,${student},STUDENT\n`);

    const broken = await api()
      .post(`${world.base}/people/import/commit`)
      .set(authHeader(world.owner.token))
      .set('Content-Type', 'application/json')
      .send('{"file":{}}');
    expect(broken.status).toBe(400);
    expect(await InstituteStudent.countDocuments({ organizationId: world.organization._id })).toBe(0);

    const res = await post(world, 'commit', await clientMultipart(csv, 'people.csv', 'text/csv'));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ total: 1, created: 1, failed: 0 });
    const students = await InstituteStudent.find({ organizationId: world.organization._id }).lean();
    expect(students.map((s) => [s.firstName, s.email])).toEqual([['Asha', student]]);
    expect(mail.to(student)).toHaveLength(1);
  });

  it('[TC-QA3A-INST-006] an XLSX workbook sent the same way is parsed like CSV', async () => {
    const world = await createInstituteWorld();
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('People');
    const email = testEmail('qa3a-xlsx');
    ws.addRow(['name', 'email', 'userType']);
    ws.addRow(['Sheet Student', email, 'STUDENT']);
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer());

    const res = await post(world, 'preview', await clientMultipart(xlsx, 'people.xlsx', XLSX_TYPE));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ totalRows: 1, validRows: 1 });
    expect(res.body.data.rows[0]).toMatchObject({ email, status: 'valid_new_user' });
  });
});
