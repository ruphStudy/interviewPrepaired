import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerJobDescriptionPage from '../../pages/employer/EmployerJobDescriptionPage';
import type { EmployerJob, JobDescriptionAnalysisRecord, JobDescriptionSource } from '../../api/employerApi';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { ORG, orgPath, recorder, settle } from './helpers';
import { makeJob } from './fixtures';

const T = '2026-12-01T10:00:00.000Z';
const BASE = `/organizations/${ORG}/jobs/job-1`;
const LONG_JD = 'We are hiring a backend engineer to build reliable hiring APIs at scale.';

const source = (version: number, rawText = LONG_JD): JobDescriptionSource => ({
  id: `jd-${version}`,
  jobId: 'job-1',
  rawText,
  sourceType: 'pasted',
  version,
  isCurrent: true,
  createdByMembershipId: 'mem-owner',
  createdAt: T,
});

const analysisRecord = (status: JobDescriptionAnalysisRecord['status'], extra: Partial<JobDescriptionAnalysisRecord> = {}): JobDescriptionAnalysisRecord => ({
  id: 'an-1',
  jobId: 'job-1',
  jdSourceId: 'jd-1',
  jdVersion: 1,
  status,
  analysis:
    status === 'completed'
      ? {
          summary: 'Backend role focused on hiring APIs',
          responsibilities: ['Own services'],
          requirements: { mandatory: ['Node.js'], preferred: ['Kafka'] },
          experience: { minYears: 3 },
          education: [],
          domainKnowledge: [],
          technicalKeywords: ['REST'],
          toolsTechnologies: [],
          softSkillKeywords: [],
          confidence: { overall: 0.85, ambiguousSections: ['compensation'] },
        }
      : null,
  aiUsage:
    status === 'completed'
      ? { provider: 'fake', model: 'qa-fake-model', inputTokens: 1000, cachedInputTokens: 0, outputTokens: 234, totalTokens: 1234, inputCostUsd: 0, cachedInputCostUsd: 0, outputCostUsd: 0, totalCostUsd: 0.0123, pricingStatus: 'calculated' }
      : null,
  createdByMembershipId: 'mem-owner',
  createdAt: T,
  updatedAt: T,
  ...extra,
});

interface Opts {
  role?: RoleCode;
  job?: EmployerJob;
  current?: JobDescriptionSource | null;
  analysis?: JobDescriptionAnalysisRecord | null;
}

function renderJd({ role = 'COMPANY_OWNER', job = makeJob(), current = null, analysis = null }: Opts = {}) {
  SESSIONS[role]();
  const rec = recorder();
  let cur = current;
  let history = current ? [current] : [];
  server.use(
    http.get(`${API}${BASE}`, () => ok({ job })),
    http.get(`${API}${BASE}/jd`, () => ok({ current: cur, history })),
    http.post(`${API}${BASE}/jd`, async ({ request }) => {
      const c = await rec.record(request);
      const body = c.body as { rawText: string; sourceType: JobDescriptionSource['sourceType'] };
      cur = { ...source(history.length + 1, body.rawText), sourceType: body.sourceType };
      history = [cur, ...history];
      return ok({ source: cur }, 201);
    }),
    http.get(`${API}${BASE}/jd/analysis`, () => ok({ analysis })),
    http.get(`${API}${BASE}/jd/skills`, () => ok({ skills: null })),
    http.get(`${API}${BASE}/jd/competencies`, () => ok({ competencies: null })),
    http.get(`${API}${BASE}/jd/intelligence`, () =>
      ok({ snapshot: null, readiness: { jdExists: !!cur, analysisCompleted: analysis?.status === 'completed', skillsCompleted: false, competenciesCompleted: false, finalized: false } })
    ),
    http.post(`${API}${BASE}/jd/analyze`, async ({ request }) => {
      await rec.record(request);
      return ok({ analysis: analysisRecord('processing') });
    })
  );
  const view = renderWithProviders(<EmployerJobDescriptionPage />, {
    path: orgPath('/employer/jobs/job-1/jd'),
    route: '/organizations/:organizationId/employer/jobs/:jobId/jd',
  });
  return { ...view, rec };
}

const ready = async () => {
  await screen.findByPlaceholderText('Paste or write the full job description here...');
  await settle();
};
const analysisCard = () => screen.getByRole('heading', { name: 'Job Description Analysis' }).closest('.card') as HTMLElement;

describe('EmployerJobDescriptionPage (M09)', () => {
  it('[TC-FE-EMP-050] enforces the 50-character minimum (after trimming) and shows a live character count', async () => {
    const { user, rec } = renderJd();
    await ready();
    expect(screen.getByText('0 / 50000 characters (minimum 50)')).toBeInTheDocument();
    const text = '  ' + 'x'.repeat(49) + '  ';
    await user.type(screen.getByPlaceholderText('Paste or write the full job description here...'), text);
    expect(screen.getByText('49 / 50000 characters (minimum 50)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save New Version' }));
    expect(await screen.findByText('Job description must be at least 50 characters')).toBeInTheDocument();
    expect(rec.find('POST', '/jd')).toHaveLength(0);
  });

  it('[TC-FE-EMP-051] saving a pasted JD creates version 1 and opens an empty analysis section with an Analyze action', async () => {
    const { user, rec } = renderJd();
    await ready();
    await user.click(screen.getByPlaceholderText('Paste or write the full job description here...'));
    await user.paste(`  ${LONG_JD}  `);
    await user.selectOptions(screen.getByRole('combobox'), 'manual');
    await user.click(screen.getByRole('button', { name: 'Save New Version' }));
    expect(await screen.findByText('Saved as version 1.')).toBeInTheDocument();
    expect(rec.find('POST', '/jd')[0].body).toEqual({ rawText: LONG_JD, sourceType: 'manual' });
    expect(screen.getByText('Current: Version 1')).toBeInTheDocument();
    expect(within(analysisCard()).getByText('Not analyzed yet.')).toBeInTheDocument();
    expect(within(analysisCard()).getByRole('button', { name: 'Analyze Job Description' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-052] a completed analysis shows its sections, open-ended experience, confidence, ambiguity and AI usage', async () => {
    renderJd({ current: source(1), analysis: analysisRecord('completed') });
    await ready();
    const card = analysisCard();
    expect(within(card).getByText('Backend role focused on hiring APIs')).toBeInTheDocument();
    expect(within(card).getByText('Kafka')).toBeInTheDocument();
    expect(within(card).getByText('3 – ∞ years')).toBeInTheDocument();
    expect(within(card).getByText('Confidence: 85%')).toBeInTheDocument();
    expect(within(card).getByText('Ambiguous: compensation')).toBeInTheDocument();
    expect(within(card).getByText(/qa-fake-model · 1,234 tokens · ~\$0\.01/)).toBeInTheDocument();
    expect(within(card).queryByText('Education')).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Analyze/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-053] Analyze starts a (faked) analysis and shows the in-progress state with a Check Status action', async () => {
    const { user, rec } = renderJd({ current: source(1) });
    await ready();
    await user.click(within(analysisCard()).getByRole('button', { name: 'Analyze Job Description' }));
    expect(await within(analysisCard()).findByText('Analysis is in progress for this job description.')).toBeInTheDocument();
    expect(within(analysisCard()).getByRole('button', { name: /Check Status/ })).toBeInTheDocument();
    expect(rec.find('POST', '/jd/analyze')).toHaveLength(1);
  });

  it('[TC-FE-EMP-054] a failed analysis shows the reason and offers Retry Analysis', async () => {
    renderJd({ current: source(1), analysis: analysisRecord('failed', { errorMessage: 'The AI provider timed out.' }) });
    await ready();
    expect(within(analysisCard()).getByText('Analysis failed. The AI provider timed out.')).toBeInTheDocument();
    expect(within(analysisCard()).getByRole('button', { name: 'Retry Analysis' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-055] a rate-limited analyze request shows the backend message and re-reads the current analysis', async () => {
    const { user } = renderJd({ current: source(1) });
    await ready();
    let analysisReads = 0;
    server.use(
      http.post(`${API}${BASE}/jd/analyze`, () => fail(429, 'AI analysis limit reached. Try again in 60 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 60 })),
      http.get(`${API}${BASE}/jd/analysis`, () => {
        analysisReads += 1;
        return ok({ analysis: null });
      })
    );
    await user.click(within(analysisCard()).getByRole('button', { name: 'Analyze Job Description' }));
    expect(await screen.findByText('AI analysis limit reached. Try again in 60 seconds.')).toBeInTheDocument();
    await waitFor(() => expect(analysisReads).toBe(1));
  });

  it('[TC-FE-EMP-056] ORG_MEMBER sees the JD read-only: no save, no source type and no analyze action', async () => {
    renderJd({ role: 'ORG_MEMBER', current: source(1) });
    await ready();
    const textarea = screen.getByPlaceholderText('Paste or write the full job description here...');
    expect(textarea).toHaveAttribute('readonly');
    expect(textarea).toHaveValue(LONG_JD);
    expect(screen.queryByRole('button', { name: 'Save New Version' })).not.toBeInTheDocument();
    expect(within(analysisCard()).queryByRole('button', { name: 'Analyze Job Description' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-057] an archived job makes the JD read-only even for the owner', async () => {
    renderJd({ job: makeJob({ status: 'archived' }), current: source(1) });
    await ready();
    expect(screen.getByText('This job is archived. The job description is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save New Version' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-058] a failed JD load shows "Couldn\'t load job description" and Try Again reloads it', async () => {
    SESSIONS.COMPANY_OWNER();
    let healthy = false;
    server.use(
      http.get(`${API}${BASE}`, () => ok({ job: makeJob() })),
      http.get(`${API}${BASE}/jd`, () => (healthy ? ok({ current: source(1), history: [source(1)] }) : fail(500, 'JD store unavailable'))),
      http.get(`${API}${BASE}/jd/analysis`, () => ok({ analysis: null })),
      http.get(`${API}${BASE}/jd/skills`, () => ok({ skills: null })),
      http.get(`${API}${BASE}/jd/competencies`, () => ok({ competencies: null })),
      http.get(`${API}${BASE}/jd/intelligence`, () => ok({ snapshot: null, readiness: { jdExists: true, analysisCompleted: false, skillsCompleted: false, competenciesCompleted: false, finalized: false } }))
    );
    const { user } = renderWithProviders(<EmployerJobDescriptionPage />, { path: orgPath('/employer/jobs/job-1/jd'), route: '/organizations/:organizationId/employer/jobs/:jobId/jd' });
    expect(await screen.findByText("Couldn't load job description")).toBeInTheDocument();
    await settle();
    expect(screen.getByText('JD store unavailable')).toBeInTheDocument();
    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Current: Version 1')).toBeInTheDocument();
  });
});

describe('QA-BL-283 finalized JD intelligence names who finalized it', () => {
  it.each([
    ['Asha Owner', 'Finalized by Asha Owner'],
    [undefined, 'Finalized by Former member'],
  ])('[TC-QA5A-EMP-077] the snapshot summary shows "%s" as a name, never the membership id', async (finalizedByName, expected) => {
    renderJd({ current: source(1) });
    server.use(
      http.get(`${API}${BASE}/jd/intelligence`, () =>
        ok({
          snapshot: {
            id: 'snap-1',
            jobId: 'job-1',
            jdSourceId: 'jd-1',
            jdVersion: 1,
            analysisId: 'an-1',
            skillsId: 'sk-1',
            competenciesId: 'co-1',
            snapshot: {
              role: { summary: 'Builds hiring APIs', education: [], domainKnowledge: [] },
              skills: [],
              competencies: [],
              metadata: { sourceVersion: 1, skillCount: 0, competencyCount: 0, totalCompetencyWeight: 0 },
            },
            finalizedByMembershipId: 'mem-owner-4c1',
            finalizedByName,
            finalizedAt: T,
            createdAt: T,
          },
          readiness: { jdExists: true, analysisCompleted: true, skillsCompleted: true, competenciesCompleted: true, finalized: true },
        })
      )
    );
    expect(await screen.findByText(expected)).toBeInTheDocument();
    await settle();
    expect(document.body.textContent).not.toMatch(/mem-owner-4c1|by membership/);
  });
});

describe('QA-BL-340 the JD Intelligence readiness follows each completed step', () => {
  it('[TC-QA5E4-EMP-001] after Generate Competencies the checklist is re-read from the server and Finalize JD Intelligence is offered without a reload', async () => {
    const { user, rec } = renderJd({ current: source(1), analysis: analysisRecord('completed') });
    let competenciesDone = false;
    const skillsRecord = { id: 'sk-1', jdSourceId: 'jd-1', jdVersion: 1, analysisId: 'an-1', status: 'completed', skills: [], aiUsage: null, createdAt: T, updatedAt: T };
    const competenciesRecord = { id: 'co-1', jdSourceId: 'jd-1', jdVersion: 1, analysisId: 'an-1', skillsId: 'sk-1', status: 'completed', competencies: [], aiUsage: null, createdAt: T, updatedAt: T };
    server.use(
      http.get(`${API}${BASE}/jd/skills`, () => ok({ skills: skillsRecord })),
      http.get(`${API}${BASE}/jd/intelligence`, async ({ request }) => {
        await rec.record(request);
        return ok({ snapshot: null, readiness: { jdExists: true, analysisCompleted: true, skillsCompleted: true, competenciesCompleted: competenciesDone, finalized: false } });
      }),
      http.post(`${API}${BASE}/jd/competencies/generate`, async ({ request }) => {
        await rec.record(request);
        competenciesDone = true;
        return ok({ competencies: competenciesRecord });
      })
    );
    await ready();
    expect(screen.queryByRole('button', { name: 'Finalize JD Intelligence' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Generate Competencies' }));
    expect(await screen.findByRole('button', { name: 'Finalize JD Intelligence' })).toBeInTheDocument();
    expect(rec.find('POST', '/jd/competencies/generate')).toHaveLength(1);
    expect(rec.find('GET', '/jd/intelligence').length).toBeGreaterThanOrEqual(2);
  });
});
