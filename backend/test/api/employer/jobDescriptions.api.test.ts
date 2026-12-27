/**
 * Job descriptions (M09): JD versions and the AI JD pipeline (analysis -> skills -> competencies -> finalized
 * intelligence) over real HTTP + DB — QA Phase 2, group F.
 *
 * AI: the real AI gateway / OpenAIService / official SDK run unmodified against this file's OWN instance of the
 * deterministic local OpenAI mock (qa/mocks/openai-server.js) so replies and failures can be scripted per test.
 * No paid call is possible (loopback only, inert key). The OpenAIService singleton is created lazily on the first AI
 * call, after OPENAI_BASE_URL points at this file's mock.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import EmployerJobDescriptionSource from '../../../src/models/EmployerJobDescriptionSource.model';
import EmployerJobDescriptionAnalysis from '../../../src/models/EmployerJobDescriptionAnalysis.model';
import EmployerJobDescriptionSkills from '../../../src/models/EmployerJobDescriptionSkills.model';
import EmployerJobDescriptionCompetencies from '../../../src/models/EmployerJobDescriptionCompetencies.model';
import EmployerJobIntelligenceSnapshot from '../../../src/models/EmployerJobIntelligenceSnapshot.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { companyWithStaff, setOrgStatus, as, createJobViaApi, setJobStatus, CompanyContext, JD_TEXT } from './fixtures';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface MockCall {
  method: string;
  path: string;
  body: { messages?: Array<{ content: string }> } | null;
}
interface OpenAIMock {
  baseURL: string;
  calls: MockCall[];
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

const ANALYSIS = {
  jobTitle: 'Backend Engineer',
  summary: 'Builds Node.js services.',
  rolePurpose: 'Own the API platform.',
  responsibilities: ['Build APIs', 'Review code'],
  requirements: { mandatory: ['3+ years Node.js', 'MongoDB'], preferred: ['Kubernetes'] },
  experience: { minYears: 3, maxYears: null, description: '3+ years' },
  education: [],
  domainKnowledge: [],
  technicalKeywords: ['Node.js', 'TypeScript', 'MongoDB'],
  toolsTechnologies: ['Kubernetes', 'AWS'],
  softSkillKeywords: ['mentoring'],
  location: null,
  workplaceType: null,
  employmentType: null,
  compensation: null,
  confidence: { overall: 1.7, ambiguousSections: [] },
};
const SKILLS = {
  skills: [
    { name: 'Node.js', category: 'technical', requirement: 'mandatory', proficiency: 'unspecified', importance: 'critical', evidence: ['3+ years Node.js'], aliases: [], confidence: 0.9 },
    { name: 'NodeJS', category: 'technical', requirement: 'preferred', proficiency: 'unspecified', importance: 'high', evidence: ['Node'], aliases: [], confidence: 0.5 },
    { name: 'MongoDB', category: 'tool', requirement: 'mandatory', proficiency: 'intermediate', importance: 'high', evidence: ['MongoDB'], aliases: [], confidence: 0.8 },
    { name: 'Kubernetes', category: 'tool', requirement: 'preferred', proficiency: 'unspecified', importance: 'low', evidence: ['Kubernetes'], aliases: [], confidence: 0.7 },
    { name: 'Mentoring', category: 'magic', requirement: 'required!!', proficiency: 'guru', importance: 'top', evidence: [], aliases: [], confidence: 0.6 },
  ],
};
const COMPETENCIES = {
  competencies: [
    { name: 'Backend Engineering', description: 'Designs services.', category: 'technical', importance: 'critical', weight: 50, skillNames: ['node.js', 'MongoDB', 'Invented Skill'], evidence: ['Build APIs'], interviewSignals: ['Explains trade-offs'], confidence: 0.9 },
    { name: 'Operations', description: 'Runs workloads.', category: 'execution', importance: 'medium', weight: 30, skillNames: ['Kubernetes'], evidence: ['Kubernetes'], interviewSignals: ['Deploys safely'], confidence: 0.8 },
    { name: 'Mentorship', description: 'Grows engineers.', category: 'leadership', importance: 'low', weight: 10, skillNames: ['Mentoring'], evidence: ['mentor'], interviewSignals: ['Coaches'], confidence: 0.7 },
  ],
};

const isAnalysisPrompt = /job description analyst/;
const isSkillsPrompt = /extracting a normalized, de-duplicated list of skills/;
const isCompetencyPrompt = /defining the competency model/;

function scriptHappyPath(): void {
  mock.addFixture({ match: isAnalysisPrompt, content: ANALYSIS });
  mock.addFixture({ match: isSkillsPrompt, content: SKILLS });
  mock.addFixture({ match: isCompetencyPrompt, content: COMPETENCIES });
}
const aiCalls = () => mock.calls.filter((c) => c.path === '/v1/chat/completions').length;

let ctx: CompanyContext;
let other: CompanyContext;
beforeAll(async () => {
  ctx = await companyWithStaff();
  other = await companyWithStaff();
});
beforeEach(() => {
  mock.reset();
  scriptHappyPath();
});

async function jobWithJd(c: CompanyContext = ctx, text = JD_TEXT): Promise<{ jobId: string; jdId: string }> {
  const jobId = await createJobViaApi(c);
  const res = await api().post(`${c.base}/jobs/${jobId}/jd`).set(as(c.staff.owner)).send({ rawText: text, sourceType: 'pasted' });
  if (res.status !== 201) throw new Error(`jd create failed ${res.status}`);
  return { jobId, jdId: res.body.data.source.id };
}

describe('JD versions', () => {
  it('[TC-JD-001] each submission creates a new immutable version; the newest is current and the history is newest-first', async () => {
    const jobId = await createJobViaApi(ctx);
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    const v1 = await api().post(url).set(as(ctx.staff.owner)).send({ rawText: `  ${JD_TEXT}  `, sourceType: 'pasted' });
    expect(v1.status).toBe(201);
    expect(v1.body.data.source).toMatchObject({ jobId, rawText: JD_TEXT, sourceType: 'pasted', version: 1, isCurrent: true, createdByMembershipId: ctx.staff.owner.member._id.toString() });
    const v2 = await api().post(url).set(as(ctx.staff.recruiter)).send({ rawText: `${JD_TEXT} Updated.`, sourceType: 'manual' });
    expect(v2.status).toBe(201);
    expect(v2.body.data.source.version).toBe(2);

    const read = await api().get(url).set(as(ctx.staff.member));
    expect(read.status).toBe(200);
    expect(read.body.data.current.id).toBe(v2.body.data.source.id);
    expect(read.body.data.history.map((h: { version: number; isCurrent: boolean }) => [h.version, h.isCurrent])).toEqual([
      [2, true],
      [1, false],
    ]);
    const stored = await EmployerJobDescriptionSource.findById(v1.body.data.source.id).lean();
    expect(stored).toMatchObject({ rawText: JD_TEXT, version: 1, isCurrent: false });

    const one = await api().get(`${url}/${v1.body.data.source.id}`).set(as(ctx.staff.member));
    expect(one.status).toBe(200);
    expect(one.body.data.source).toMatchObject({ version: 1, rawText: JD_TEXT });
  });

  it.each([
    ['TC-JD-002', 'missing rawText', { sourceType: 'pasted' }, 'rawText is required'],
    ['TC-JD-003', 'text shorter than 50 characters', { rawText: 'Too short', sourceType: 'pasted' }, 'rawText must be between 50 and 50000 characters'],
    ['TC-JD-004', 'text longer than 50000 characters', { rawText: 'x'.repeat(50001), sourceType: 'pasted' }, 'rawText must be between 50 and 50000 characters'],
    ['TC-JD-005', 'unknown sourceType', { rawText: JD_TEXT, sourceType: 'upload' }, 'Invalid sourceType'],
    ['TC-JD-006', 'client-supplied version', { rawText: JD_TEXT, sourceType: 'pasted', version: 9 }, 'version cannot be set'],
    ['TC-JD-007', 'client-supplied isCurrent', { rawText: JD_TEXT, sourceType: 'pasted', isCurrent: false }, 'isCurrent cannot be set'],
    ['TC-JD-008', 'an unknown field', { rawText: JD_TEXT, sourceType: 'pasted', file: 'x' }, 'Unknown field(s): file'],
  ])('[%s] rejects %s with 400; no version is stored', async (_id, _label, body, message) => {
    const jobId = await createJobViaApi(ctx);
    const res = await api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner)).send(body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
    expect(await EmployerJobDescriptionSource.countDocuments({ jobId })).toBe(0);
  });

  it('[TC-JD-009] member cannot add a JD (403); an archived job\'s JD is read-only (409) but still readable', async () => {
    const { jobId } = await jobWithJd();
    expect((await api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.member)).send({ rawText: JD_TEXT, sourceType: 'pasted' })).status).toBe(403);
    await setJobStatus(ctx, jobId, 'archived');
    const res = await api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner)).send({ rawText: JD_TEXT, sourceType: 'pasted' });
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 409, message: 'Job is archived and its job description cannot be modified' });
    expect((await api().get(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner))).body.data.history).toHaveLength(1);
  });

  it('[TC-JD-010] a JD version is reachable only through its own organization and job (404 otherwise)', async () => {
    const { jobId, jdId } = await jobWithJd();
    const otherJob = await createJobViaApi(ctx);
    expect((await api().get(`${ctx.base}/jobs/${otherJob}/jd/${jdId}`).set(as(ctx.staff.owner))).status).toBe(404);
    expect((await api().get(`${other.base}/jobs/${jobId}/jd/${jdId}`).set(as(other.staff.owner))).status).toBe(404);
    expect((await api().get(`${other.base}/jobs/${jobId}/jd`).set(as(other.staff.owner))).status).toBe(404);
    expect((await api().post(`${other.base}/jobs/${jobId}/jd`).set(as(other.staff.owner)).send({ rawText: JD_TEXT, sourceType: 'pasted' })).status).toBe(404);
    expect((await api().get(`${ctx.base}/jobs/${jobId}/jd/${new Types.ObjectId()}`).set(as(ctx.staff.owner))).status).toBe(404);
    expect((await api().get(`${ctx.base}/jobs/${jobId}/jd/not-an-id`).set(as(ctx.staff.owner))).status).toBe(400);
    expect(await EmployerJobDescriptionSource.countDocuments({ jobId })).toBe(1);
  });

  it('[TC-JD-011] concurrent submissions never produce duplicate version numbers and the highest version is the current one', async () => {
    const jobId = await createJobViaApi(ctx);
    const results = await Promise.all(
      [1, 2, 3].map((n) => api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner)).send({ rawText: `${JD_TEXT} (draft ${n})`, sourceType: 'pasted' }))
    );
    const created = results.filter((r) => r.status === 201).length;
    const rows = await EmployerJobDescriptionSource.find({ jobId }).lean();
    expect(rows).toHaveLength(created);
    const versions = rows.map((r) => r.version).sort();
    expect(new Set(versions).size).toBe(versions.length);
    const read = await api().get(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner));
    expect(read.body.data.current.version).toBe(Math.max(...versions));
  });
});

describe('JD AI pipeline (local OpenAI mock)', () => {
  it('[TC-JD-012] recruiter runs analyze -> extract skills -> generate competencies -> finalize; each artifact is persisted, normalised and readable', async () => {
    const { jobId, jdId } = await jobWithJd();
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    const who = as(ctx.staff.recruiter);

    const analysis = await api().post(`${url}/analyze`).set(who);
    expect(analysis.status).toBe(200);
    expect(analysis.body.data.analysis).toMatchObject({ jdSourceId: jdId, jdVersion: 1, status: 'completed' });
    expect(analysis.body.data.analysis.analysis.requirements).toEqual({ mandatory: ['3+ years Node.js', 'MongoDB'], preferred: ['Kubernetes'] });
    expect(analysis.body.data.analysis.analysis.confidence.overall).toBe(1); // clamped from 1.7
    expect(analysis.body.data.analysis.aiUsage).toMatchObject({ provider: 'openai', pricingStatus: 'calculated' });
    expect(analysis.body.data.analysis.aiUsage.totalTokens).toBeGreaterThan(0);

    const skills = await api().post(`${url}/skills/extract`).set(who);
    expect(skills.status).toBe(200);
    const names = skills.body.data.skills.skills.map((s: { name: string }) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Node.js', 'MongoDB', 'Kubernetes', 'Mentoring']));
    expect(names).toHaveLength(4); // "NodeJS" merged into "Node.js"
    const mentoring = skills.body.data.skills.skills.find((s: { name: string }) => s.name === 'Mentoring');
    expect(mentoring).toMatchObject({ category: 'other', requirement: 'inferred', proficiency: 'unspecified', importance: 'medium' });

    const comps = await api().post(`${url}/competencies/generate`).set(who);
    expect(comps.status).toBe(200);
    const list = comps.body.data.competencies.competencies as Array<{ name: string; weight: number; skillNames: string[] }>;
    expect(list).toHaveLength(3);
    expect(list.reduce((s, c) => s + c.weight, 0)).toBe(100);
    expect(list.find((c) => c.name === 'Backend Engineering')?.skillNames).toEqual(['Node.js', 'MongoDB']); // invented skill dropped

    const fin = await api().post(`${url}/intelligence/finalize`).set(who);
    expect(fin.status).toBe(200);
    expect(fin.body.data.snapshot).toMatchObject({ jdSourceId: jdId, jdVersion: 1, finalizedByMembershipId: ctx.staff.recruiter.member._id.toString() });

    const intel = await api().get(`${url}/intelligence`).set(as(ctx.staff.member));
    expect(intel.status).toBe(200);
    expect(intel.body.data.readiness).toEqual({ jdExists: true, analysisCompleted: true, skillsCompleted: true, competenciesCompleted: true, finalized: true });

    for (const path of ['analysis', 'skills', 'competencies', 'intelligence']) {
      const perVersion = await api().get(`${url}/${jdId}/${path}`).set(as(ctx.staff.member));
      expect({ path, status: perVersion.status }).toEqual({ path, status: 200 });
    }
    for (const path of ['analysis', 'skills', 'competencies']) {
      const current = await api().get(`${url}/${path}`).set(as(ctx.staff.owner));
      expect({ path, status: current.status }).toEqual({ path, status: 200 });
    }
    expect(await EmployerJobIntelligenceSnapshot.countDocuments({ jobId })).toBe(1);
    expect(aiCalls()).toBe(3);
  });

  it('[TC-JD-013] repeating each step is idempotent: no further AI calls and no duplicate rows', async () => {
    const { jobId } = await jobWithJd();
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    for (const step of ['analyze', 'skills/extract', 'competencies/generate', 'intelligence/finalize']) {
      // eslint-disable-next-line no-await-in-loop
      expect((await api().post(`${url}/${step}`).set(as(ctx.staff.owner))).status).toBe(200);
    }
    const callsAfterFirstPass = aiCalls();
    for (const step of ['analyze', 'skills/extract', 'competencies/generate', 'intelligence/finalize']) {
      // eslint-disable-next-line no-await-in-loop
      expect((await api().post(`${url}/${step}`).set(as(ctx.staff.owner))).status).toBe(200);
    }
    expect(aiCalls()).toBe(callsAfterFirstPass);
    for (const Model of [EmployerJobDescriptionAnalysis, EmployerJobDescriptionSkills, EmployerJobDescriptionCompetencies, EmployerJobIntelligenceSnapshot] as const) {
      // eslint-disable-next-line no-await-in-loop
      expect(await (Model as typeof EmployerJobDescriptionAnalysis).countDocuments({ jobId })).toBe(1);
    }
  });

  it('[TC-JD-014] concurrent analyze requests make at most one AI call and leave one completed analysis', async () => {
    const { jobId } = await jobWithJd();
    const results = await Promise.all([1, 2, 3].map(() => api().post(`${ctx.base}/jobs/${jobId}/jd/analyze`).set(as(ctx.staff.owner))));
    const statuses = results.map((r) => r.status);
    expect(statuses.every((s) => s === 200 || s === 409)).toBe(true);
    expect(statuses).toContain(200);
    expect(aiCalls()).toBe(1);
    const rows = await EmployerJobDescriptionAnalysis.find({ jobId }).lean();
    expect(rows.map((r) => r.status)).toEqual(['completed']);
  });

  it('[TC-JD-015] each step refuses to run before its prerequisite (409) and makes no AI call', async () => {
    const jobId = await createJobViaApi(ctx);
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    const noJd = await api().post(`${url}/analyze`).set(as(ctx.staff.owner));
    expect({ status: noJd.status, message: noJd.body.message }).toEqual({ status: 409, message: 'This job has no job description to analyze yet' });
    await api().post(url).set(as(ctx.staff.owner)).send({ rawText: JD_TEXT, sourceType: 'pasted' }).expect(201);
    const skills = await api().post(`${url}/skills/extract`).set(as(ctx.staff.owner));
    expect({ status: skills.status, message: skills.body.message }).toEqual({ status: 409, message: 'Analyze the job description before extracting skills' });
    const comps = await api().post(`${url}/competencies/generate`).set(as(ctx.staff.owner));
    expect(comps.status).toBe(409);
    const fin = await api().post(`${url}/intelligence/finalize`).set(as(ctx.staff.owner));
    expect({ status: fin.status, message: fin.body.message }).toEqual({ status: 409, message: 'Analyze the job description before finalizing intelligence' });
    expect(aiCalls()).toBe(0);
    const readiness = await api().get(`${url}/intelligence`).set(as(ctx.staff.owner));
    expect(readiness.body.data).toEqual({ snapshot: null, readiness: { jdExists: true, analysisCompleted: false, skillsCompleted: false, competenciesCompleted: false, finalized: false } });
  });

  it('[TC-JD-016] AI provider failure: 502, analysis stored as failed with a safe message (no provider detail); a retry then succeeds on the same row', async () => {
    mock.reset();
    mock.addFixture({ match: 'QA-FORCE-FAIL', status: 400, error: 'upstream secret detail sk-should-not-leak' });
    scriptHappyPath();
    const { jobId } = await jobWithJd(ctx, `${JD_TEXT} QA-FORCE-FAIL`);
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    const failed = await api().post(`${url}/analyze`).set(as(ctx.staff.owner));
    expect({ status: failed.status, message: failed.body.message }).toEqual({ status: 502, message: 'Failed to analyze job description' });
    expect(JSON.stringify(failed.body)).not.toContain('sk-should-not-leak');
    const row = await EmployerJobDescriptionAnalysis.findOne({ jobId }).lean();
    expect(row).toMatchObject({ status: 'failed', errorMessage: 'Failed to analyze this job description. Please try again.' });
    const read = await api().get(`${url}/analysis`).set(as(ctx.staff.owner));
    expect(read.body.data.analysis).toMatchObject({ status: 'failed', analysis: null });

    mock.reset();
    scriptHappyPath();
    const retried = await api().post(`${url}/analyze`).set(as(ctx.staff.owner));
    expect(retried.status).toBe(200);
    expect(retried.body.data.analysis.status).toBe('completed');
    expect(retried.body.data.analysis.id).toBe(row!._id.toString());
    expect(await EmployerJobDescriptionAnalysis.countDocuments({ jobId })).toBe(1);
  });

  it('[TC-JD-017] too few valid competencies from the model: 502, nothing finalisable; a later good reply recovers', async () => {
    mock.reset();
    mock.addFixture({ match: isAnalysisPrompt, content: ANALYSIS });
    mock.addFixture({ match: isSkillsPrompt, content: SKILLS });
    mock.addFixture({ match: isCompetencyPrompt, content: { competencies: [COMPETENCIES.competencies[0]] } });
    const { jobId } = await jobWithJd();
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    await api().post(`${url}/analyze`).set(as(ctx.staff.owner)).expect(200);
    await api().post(`${url}/skills/extract`).set(as(ctx.staff.owner)).expect(200);
    const comps = await api().post(`${url}/competencies/generate`).set(as(ctx.staff.owner));
    expect(comps.status).toBe(502);
    expect((await EmployerJobDescriptionCompetencies.findOne({ jobId }).lean())?.status).toBe('failed');
    expect((await api().post(`${url}/intelligence/finalize`).set(as(ctx.staff.owner))).status).toBe(409);
    mock.reset();
    scriptHappyPath();
    expect((await api().post(`${url}/competencies/generate`).set(as(ctx.staff.owner))).status).toBe(200);
    expect((await api().post(`${url}/intelligence/finalize`).set(as(ctx.staff.owner))).status).toBe(200);
  });

  it('[TC-JD-018] a new JD version starts a fresh pipeline: current analysis is null again while the old version keeps its artifacts', async () => {
    const { jobId, jdId } = await jobWithJd();
    const url = `${ctx.base}/jobs/${jobId}/jd`;
    await api().post(`${url}/analyze`).set(as(ctx.staff.owner)).expect(200);
    await api().post(url).set(as(ctx.staff.owner)).send({ rawText: `${JD_TEXT} Version two.`, sourceType: 'manual' }).expect(201);
    const current = await api().get(`${url}/analysis`).set(as(ctx.staff.owner));
    expect(current.body.data.analysis).toBeNull();
    const old = await api().get(`${url}/${jdId}/analysis`).set(as(ctx.staff.owner));
    expect(old.body.data.analysis.status).toBe('completed');
    const intel = await api().get(`${url}/intelligence`).set(as(ctx.staff.owner));
    expect(intel.body.data.readiness).toMatchObject({ jdExists: true, analysisCompleted: false });
  });

  it('[TC-JD-019] permissions and state: member cannot trigger AI steps (403); archived job and suspended org block them (409) with no AI call', async () => {
    const c = await companyWithStaff();
    const { jobId } = await jobWithJd(c);
    const url = `${c.base}/jobs/${jobId}/jd`;
    for (const step of ['analyze', 'skills/extract', 'competencies/generate', 'intelligence/finalize']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().post(`${url}/${step}`).set(as(c.staff.member));
      expect({ step, status: res.status }).toEqual({ step, status: 403 });
    }
    await setJobStatus(c, jobId, 'archived');
    const archived = await api().post(`${url}/analyze`).set(as(c.staff.owner));
    expect({ status: archived.status, message: archived.body.message }).toEqual({ status: 409, message: 'Job is archived and its job description cannot be analyzed' });
    const { jobId: job2 } = await jobWithJd(c);
    await setOrgStatus(c, OrganizationStatus.SUSPENDED);
    const suspended = await api().post(`${c.base}/jobs/${job2}/jd/analyze`).set(as(c.staff.owner));
    expect({ status: suspended.status, message: suspended.body.message }).toEqual({ status: 409, message: 'Organization is suspended' });
    expect((await api().get(`${c.base}/jobs/${job2}/jd`).set(as(c.staff.owner))).status).toBe(200);
    expect(aiCalls()).toBe(0);
  });

  it('[TC-JD-020] another organization cannot run or read the AI pipeline for this job (404) and triggers no AI call', async () => {
    const { jobId, jdId } = await jobWithJd();
    for (const step of ['analyze', 'skills/extract', 'competencies/generate', 'intelligence/finalize']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().post(`${other.base}/jobs/${jobId}/jd/${step}`).set(as(other.staff.owner));
      expect({ step, status: res.status }).toEqual({ step, status: 404 });
    }
    for (const path of ['analysis', 'skills', 'competencies', 'intelligence', `${jdId}/analysis`, `${jdId}/intelligence`]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().get(`${other.base}/jobs/${jobId}/jd/${path}`).set(as(other.staff.owner));
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    expect(aiCalls()).toBe(0);
  });
});
