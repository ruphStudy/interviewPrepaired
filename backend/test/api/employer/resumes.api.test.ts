/**
 * Candidate resumes and resume analysis (M10) over real HTTP + DB — QA Phase 2, group F.
 * Upload validation, versioning, download, file-name sanitisation, AI parsing through this file's own local
 * OpenAI mock, failure/retry, permissions and isolation. Files are tiny generated buffers; storage is the local
 * provider under the QA guard's temporary storage path (no S3).
 * Upload rejections by the multer layer (wrong type, too large) currently answer 500 — that defect is tracked in
 * backend/test/defects/phase2-F.defect.test.ts and deliberately not asserted here.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import EmployerCandidateResumeSource from '../../../src/models/EmployerCandidateResumeSource.model';
import EmployerCandidateResumeAnalysis from '../../../src/models/EmployerCandidateResumeAnalysis.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import { fileStorageService } from '../../../src/services/FileStorageService';
import { OrganizationStatus } from '../../../src/constants/organization';
import { companyWithStaff, setOrgStatus, as, createCandidateViaApi, CompanyContext } from './fixtures';
import { EmployerCandidateResumeAnalysisStatus } from '../../../src/constants/employerCandidateResumeAnalysis';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface OpenAIMock {
  baseURL: string;
  calls: Array<{ path: string }>;
  addFixture(f: { match?: RegExp | string; content?: unknown; status?: number; error?: string }): void;
  reset(): void;
  close(): Promise<void>;
}
let mock: OpenAIMock;
let previousBase: string | undefined;
beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});

const PROFILE = {
  name: { fullName: 'Pat Resume', firstName: 'Pat', lastName: 'Resume' },
  contact: { email: 'pat.resume@qa.example.com', phone: '+1 555 0100', location: 'Pune', linkedinUrl: null, githubUrl: null, portfolioUrl: null },
  headline: 'Backend engineer',
  summary: null,
  totalExperienceYears: 5,
  experience: [{ company: 'Globex', title: 'SDE', location: null, startDate: '2020', endDate: null, isCurrent: true, durationMonths: 60, responsibilities: ['APIs'], achievements: [], technologies: ['Node.js'] }],
  education: [{ institution: 'QA University', degree: 'BTech', field: 'CS', startYear: 2014, endYear: 2018 }],
  skills: ['Node.js', 'MongoDB'],
  toolsTechnologies: ['Docker'],
  certifications: [],
  projects: [],
  languages: ['English'],
  confidence: { overall: 0.9, ambiguousSections: [] },
};
const isResumePrompt = /expert resume\/CV parser/;
const aiCalls = () => mock.calls.filter((c) => c.path === '/v1/chat/completions').length;

let ctx: CompanyContext;
let other: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
  other = await companyWithStaff();
});
beforeEach(() => {
  mock.reset();
  mock.addFixture({ match: isResumePrompt, content: PROFILE });
});

const RESUME_TEXT = 'Pat Resume\npat.resume@qa.example.com\nBackend engineer, 5 years of Node.js and MongoDB at Globex.\n';
const upload = (c: CompanyContext, candidateId: string, buffer: Buffer, filename: string, contentType: string, who = c.staff.owner) =>
  api().post(`${c.base}/candidates/${candidateId}/resumes`).set(as(who)).attach('resume', buffer, { filename, contentType });

describe('Resume upload and versions', () => {
  it('[TC-RES-001] recruiter uploads a TXT resume: version 1 is current, metadata persisted, the stored bytes download back identically', async () => {
    const id = await createCandidateViaApi(ctx);
    const res = await upload(ctx, id, Buffer.from(RESUME_TEXT), 'pat-resume.txt', 'text/plain', ctx.staff.recruiter);
    expect(res.status).toBe(201);
    const resume = res.body.data.resume;
    expect(resume).toMatchObject({ candidateId: id, version: 1, isCurrent: true, originalFileName: 'pat-resume.txt', mimeType: 'text/plain', fileSize: RESUME_TEXT.length, fileExtension: '.txt', sourceType: 'upload', uploadedByMembershipId: ctx.staff.recruiter.member._id.toString() });
    const stored = await EmployerCandidateResumeSource.findById(resume.id).lean();
    expect(stored?.storageProvider).toBeTruthy();
    expect(stored?.checksumSha256).toMatch(/^[0-9a-f]{64}$/);
    // The response never exposes the internal storage key.
    expect(JSON.stringify(res.body)).not.toContain(stored!.storedFileName);

    const file = await api().get(`${ctx.base}/candidates/${id}/resumes/${resume.id}/file`).set(as(ctx.staff.owner)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (d: Buffer) => chunks.push(d));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('text/plain');
    expect(file.headers['content-disposition']).toBe('attachment; filename="pat-resume.txt"');
    expect((file.body as Buffer).toString('utf8')).toBe(RESUME_TEXT);
  });

  it('[TC-RES-002] a second upload is version 2 and becomes current; history keeps both, newest first; each version is readable by id', async () => {
    const id = await createCandidateViaApi(ctx);
    const v1 = await upload(ctx, id, Buffer.from('first resume'), 'v1.txt', 'text/plain');
    const v2 = await upload(ctx, id, Buffer.from('%PDF-1.4 qa'), 'v2.pdf', 'application/pdf');
    expect([v1.status, v2.status]).toEqual([201, 201]);
    const list = await api().get(`${ctx.base}/candidates/${id}/resumes`).set(as(ctx.staff.owner));
    expect(list.status).toBe(200);
    expect(list.body.data.current.id).toBe(v2.body.data.resume.id);
    expect(list.body.data.history.map((h: { version: number; isCurrent: boolean }) => [h.version, h.isCurrent])).toEqual([
      [2, true],
      [1, false],
    ]);
    const one = await api().get(`${ctx.base}/candidates/${id}/resumes/${v1.body.data.resume.id}`).set(as(ctx.staff.owner));
    expect(one.body.data.resume).toMatchObject({ version: 1, originalFileName: 'v1.txt' });
  });

  it('[TC-RES-003] concurrent uploads for one candidate get distinct version numbers', async () => {
    const id = await createCandidateViaApi(ctx);
    const results = await Promise.all([1, 2, 3].map((n) => upload(ctx, id, Buffer.from(`resume ${n}`), `r${n}.txt`, 'text/plain')));
    const created = results.filter((r) => r.status === 201).length;
    const versions = (await EmployerCandidateResumeSource.find({ candidateId: id }).lean()).map((r) => r.version);
    expect(versions).toHaveLength(created);
    expect(new Set(versions).size).toBe(versions.length);
    expect(created).toBeGreaterThanOrEqual(1);
  });

  it('[TC-RES-004] path-traversal and markup in the file name are neutralised to a safe base name', async () => {
    const id = await createCandidateViaApi(ctx);
    const res = await upload(ctx, id, Buffer.from('cv'), '../../etc/<script>pass"wd.txt', 'text/plain');
    expect(res.status).toBe(201);
    expect(res.body.data.resume.originalFileName).toBe('_script_pass_wd.txt');
    const stored = await EmployerCandidateResumeSource.findById(res.body.data.resume.id).lean();
    expect(stored?.storedFileName).not.toContain('..');
    expect(stored?.storedFileName).not.toContain('etc');
  });

  it('[TC-RES-005] missing file part and an empty file are 400s; nothing is stored', async () => {
    const id = await createCandidateViaApi(ctx);
    const none = await api().post(`${ctx.base}/candidates/${id}/resumes`).set(as(ctx.staff.owner)).field('note', 'no file');
    expect({ status: none.status, message: none.body.message }).toEqual({ status: 400, message: 'A resume file is required (field name "resume")' });
    const empty = await upload(ctx, id, Buffer.alloc(0), 'empty.txt', 'text/plain');
    expect({ status: empty.status, message: empty.body.message }).toEqual({ status: 400, message: 'Uploaded file is empty' });
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: id })).toBe(0);
  });

  it('[TC-RES-006] upload is blocked for an archived candidate (409) and for members (403); resumes stay readable', async () => {
    const id = await createCandidateViaApi(ctx);
    await upload(ctx, id, Buffer.from('cv'), 'cv.txt', 'text/plain').expect(201);
    expect((await upload(ctx, id, Buffer.from('cv2'), 'cv2.txt', 'text/plain', ctx.staff.member)).status).toBe(403);
    await api().post(`${ctx.base}/candidates/${id}/status`).set(as(ctx.staff.owner)).send({ status: 'archived' }).expect(200);
    const res = await upload(ctx, id, Buffer.from('cv3'), 'cv3.txt', 'text/plain');
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 409, message: 'This candidate is archived — uploading a resume is disabled' });
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes`).set(as(ctx.staff.owner))).body.data.history).toHaveLength(1);
  });

  it('[TC-RES-007] another company cannot list, read, download, upload or analyse this company\'s resumes (404), even with valid ids', async () => {
    const id = await createCandidateViaApi(ctx);
    const up = await upload(ctx, id, Buffer.from('secret resume'), 'secret.txt', 'text/plain');
    const resumeId = up.body.data.resume.id;
    for (const res of await Promise.all([
      api().get(`${other.base}/candidates/${id}/resumes`).set(as(other.staff.owner)),
      api().get(`${other.base}/candidates/${id}/resumes/${resumeId}`).set(as(other.staff.owner)),
      api().get(`${other.base}/candidates/${id}/resumes/${resumeId}/file`).set(as(other.staff.owner)),
      api().get(`${other.base}/candidates/${id}/resumes/${resumeId}/analysis`).set(as(other.staff.owner)),
      api().post(`${other.base}/candidates/${id}/resumes/analyze`).set(as(other.staff.owner)),
      upload(other, id, Buffer.from('planted'), 'planted.txt', 'text/plain'),
    ])) {
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('secret resume');
    }
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes/${resumeId}`).set(as(other.staff.owner))).status).toBe(403);
    // Another candidate's id in the path cannot reach this resume either.
    const otherCandidate = await createCandidateViaApi(ctx);
    expect((await api().get(`${ctx.base}/candidates/${otherCandidate}/resumes/${resumeId}/file`).set(as(ctx.staff.owner))).status).toBe(404);
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: id })).toBe(1);
    expect(aiCalls()).toBe(0);
  });

  it('[TC-RES-008] suspended company: resume upload and analysis are 409, reads still work', async () => {
    const c = await companyWithStaff();
    const id = await createCandidateViaApi(c);
    await upload(c, id, Buffer.from('cv'), 'cv.txt', 'text/plain').expect(201);
    await setOrgStatus(c, OrganizationStatus.SUSPENDED);
    expect((await upload(c, id, Buffer.from('cv2'), 'cv2.txt', 'text/plain')).status).toBe(409);
    expect((await api().post(`${c.base}/candidates/${id}/resumes/analyze`).set(as(c.staff.owner))).status).toBe(409);
    expect((await api().get(`${c.base}/candidates/${id}/resumes`).set(as(c.staff.owner))).status).toBe(200);
  });

  it('[TC-RES-009] unknown resume id is 404 and malformed id is 400', async () => {
    const id = await createCandidateViaApi(ctx);
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes/${new Types.ObjectId()}`).set(as(ctx.staff.owner))).status).toBe(404);
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes/bad/file`).set(as(ctx.staff.owner))).status).toBe(400);
  });
});

describe('Resume analysis (local OpenAI mock)', () => {
  it('[TC-RES-010] analysing the current TXT resume persists a normalised profile with AI usage; it is readable as current and per version; the candidate row is not modified', async () => {
    const id = await createCandidateViaApi(ctx, { firstName: 'Original' });
    const up = await upload(ctx, id, Buffer.from(RESUME_TEXT), 'cv.txt', 'text/plain');
    const res = await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.recruiter));
    expect(res.status).toBe(200);
    const analysis = res.body.data.analysis;
    expect(analysis).toMatchObject({ candidateId: id, resumeSourceId: up.body.data.resume.id, resumeVersion: 1, status: 'completed' });
    expect(analysis.profile.skills).toEqual(['Node.js', 'MongoDB']);
    expect(analysis.profile.experience[0]).toMatchObject({ company: 'Globex', title: 'SDE' });
    expect(analysis.aiUsage.totalTokens).toBeGreaterThan(0);
    expect(await EmployerCandidateResumeAnalysis.countDocuments({ candidateId: id, status: EmployerCandidateResumeAnalysisStatus.COMPLETED })).toBe(1);
    // The extracted resume text reached the model (the prompt carried it).
    expect(JSON.stringify(mock.calls)).toContain('5 years of Node.js and MongoDB at Globex');

    const current = await api().get(`${ctx.base}/candidates/${id}/resumes/analysis`).set(as(ctx.staff.owner));
    expect(current.body.data.analysis.id).toBe(analysis.id);
    const perVersion = await api().get(`${ctx.base}/candidates/${id}/resumes/${up.body.data.resume.id}/analysis`).set(as(ctx.staff.owner));
    expect(perVersion.body.data.analysis.id).toBe(analysis.id);
    expect((await EmployerCandidate.findById(id).lean())?.firstName).toBe('Original');
  });

  it('[TC-RES-011] re-analysing the same version makes no new AI call; a new upload resets current analysis to null', async () => {
    const id = await createCandidateViaApi(ctx);
    await upload(ctx, id, Buffer.from(RESUME_TEXT), 'cv.txt', 'text/plain').expect(201);
    await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner)).expect(200);
    await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner)).expect(200);
    expect(aiCalls()).toBe(1);
    await upload(ctx, id, Buffer.from(`${RESUME_TEXT} Updated.`), 'cv2.txt', 'text/plain').expect(201);
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes/analysis`).set(as(ctx.staff.owner))).body.data.analysis).toBeNull();
  });

  it('[TC-RES-012] no resume yet: analyse is 409 with no AI call; a legacy .doc resume is 422 and the failure is recorded', async () => {
    const id = await createCandidateViaApi(ctx);
    const none = await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner));
    expect({ status: none.status, message: none.body.message }).toEqual({ status: 409, message: 'This candidate has no resume to analyze yet' });
    await upload(ctx, id, Buffer.from('legacy word bytes'), 'old.doc', 'application/msword').expect(201);
    const doc = await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner));
    expect(doc.status).toBe(422);
    expect(doc.body.message).toContain('Legacy .doc resumes are not supported');
    expect(await EmployerCandidateResumeAnalysis.findOne({ candidateId: id }).lean()).toMatchObject({ status: 'failed' });
    expect(aiCalls()).toBe(0);
  });

  it('[TC-RES-013] provider failure: 502 with a safe message, analysis marked failed; retry after recovery completes on the same row', async () => {
    mock.reset();
    mock.addFixture({ match: 'QA-RESUME-FAIL', status: 400, error: 'provider detail must not leak' });
    mock.addFixture({ match: isResumePrompt, content: PROFILE });
    const id = await createCandidateViaApi(ctx);
    await upload(ctx, id, Buffer.from(`${RESUME_TEXT} QA-RESUME-FAIL`), 'cv.txt', 'text/plain').expect(201);
    const failed = await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner));
    expect({ status: failed.status, message: failed.body.message }).toEqual({ status: 502, message: 'Failed to analyze resume' });
    expect(JSON.stringify(failed.body)).not.toContain('provider detail');
    const row = await EmployerCandidateResumeAnalysis.findOne({ candidateId: id }).lean();
    expect(row).toMatchObject({ status: 'failed', errorMessage: 'Failed to analyze this resume. Please try again.' });
    mock.reset();
    mock.addFixture({ match: isResumePrompt, content: PROFILE });
    const ok = await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner));
    expect(ok.status).toBe(200);
    expect(ok.body.data.analysis.id).toBe(row!._id.toString());
  });

  it('[TC-RES-014] member cannot trigger analysis (403); archived candidate analysis is 409', async () => {
    const id = await createCandidateViaApi(ctx);
    await upload(ctx, id, Buffer.from(RESUME_TEXT), 'cv.txt', 'text/plain').expect(201);
    expect((await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.member))).status).toBe(403);
    await api().post(`${ctx.base}/candidates/${id}/status`).set(as(ctx.staff.owner)).send({ status: 'archived' }).expect(200);
    expect((await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner))).status).toBe(409);
    expect(aiCalls()).toBe(0);
  });
});

describe('Privacy deletion and resume files', () => {
  it('[TC-RES-015] anonymising a candidate deletes every resume version record and its stored file', async () => {
    const id = await createCandidateViaApi(ctx);
    const v1 = await upload(ctx, id, Buffer.from('one'), 'one.txt', 'text/plain');
    await upload(ctx, id, Buffer.from('two'), 'two.txt', 'text/plain').expect(201);
    const keys = (await EmployerCandidateResumeSource.find({ candidateId: id }).lean()).map((r) => r.storedFileName);
    expect(keys).toHaveLength(2);
    await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner)).expect(200);
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: id })).toBe(0);
    for (const key of keys) {
      // eslint-disable-next-line no-await-in-loop
      await expect(fileStorageService.downloadFile(key)).rejects.toBeDefined();
    }
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes/${v1.body.data.resume.id}/file`).set(as(ctx.staff.owner))).status).toBe(404);
    expect((await api().get(`${ctx.base}/candidates/${id}/resumes`).set(as(ctx.staff.owner))).body.data).toEqual({ current: null, history: [] });
  });
});

describe('QA-BL-341 small PDF résumés parse (same pooled-Buffer root cause as QA-BL-075)', () => {
  it('[TC-QA5E4-RES-001] a valid one-page PDF résumé under 4 KB is analysed (200, completed) on every attempt, never 502 "bad XRef entry"', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { pdfWithText } = require('../questions/fixtures') as { pdfWithText: (lines: string[], padBytes?: number) => Buffer };
    for (let attempt = 0; attempt < 3; attempt++) {
      // eslint-disable-next-line no-await-in-loop
      const id = await createCandidateViaApi(ctx);
      const pdf = pdfWithText(['Aarav Mehta', 'Senior Software Engineer, Globex Payments', 'TypeScript, REST, MongoDB'], 0);
      expect(pdf.length).toBeLessThan(4096);
      // eslint-disable-next-line no-await-in-loop
      await upload(ctx, id, pdf, 'aarav-resume.pdf', 'application/pdf').expect(201);
      // eslint-disable-next-line no-await-in-loop
      const res = await api().post(`${ctx.base}/candidates/${id}/resumes/analyze`).set(as(ctx.staff.owner));
      expect(res.status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      expect(await EmployerCandidateResumeAnalysis.findOne({ candidateId: id }).lean()).toMatchObject({ status: 'completed' });
    }
  });
});
