/**
 * QA-3 WS5: Employer application detail page — interview assessment chain
 * (result, evidence, follow-up, hiring report, review, finalization),
 * competency coverage, coding assessment report, decision log, internal notes
 * with mentions, and the collaboration team (M11/M12/M13).
 * Page: pages/employer/EmployerApplicationDetailPage.tsx
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerApplicationDetailPage from '../../pages/employer/EmployerApplicationDetailPage';
import { renderWithProviders } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import { API, ARCHIVED_COMPANY, NOW, answerConfirm, captureRequests, ok, server, settle, signInAs } from './helpers';
import {
  APP_PATH,
  APP_ROUTE,
  answers,
  appBackend,
  assessmentResult,
  blueprint,
  checklist,
  competencyCoverage,
  err,
  evidenceMatrix,
  finalization,
  followUpPlan,
  hiringReport,
  invitation,
  member,
  reportedInterview,
  reviewSummary,
  rubric,
  session,
  type Reply,
} from './appDetailBackend';

async function renderPage() {
  const r = renderWithProviders(<EmployerApplicationDetailPage />, { path: APP_PATH, route: APP_ROUTE });
  await settle();
  return r;
}

/** An h3 sub-section of the Interview Session card (its wrapping div). */
const section = (name: string) => screen.getByRole('heading', { level: 3, name }).parentElement as HTMLElement;
/** An h2 card. */
const card = (name: string) => screen.getByRole('heading', { level: 2, name }).closest('.card') as HTMLElement;

/** Candidate completed the interview and answers are evaluated; nothing generated after that. */
const EVALUATED: Record<string, Reply> = {
  'interview-blueprint': { blueprint: blueprint() },
  'interview-blueprint/rubric': { rubric: rubric() },
  'interview-invitation': { invitation: invitation({ status: 'accepted' }) },
  'interview-session': { session: session('completed') },
  'interview-session/answers': { session: answers('completed') },
};

const MEMBERS = [
  member('mem-owner', 'Cora Owner', 'owner'),
  member('mem-admin', 'Asha Admin', 'admin'),
  member('mem-trainer', 'Tara Trainer', 'trainer'),
  member('mem-rec', 'Ravi Recruiter', 'recruiter'),
  member('mem-member', 'Milo Member', 'member'),
];

const optionTexts = (select: HTMLElement) => within(select).getAllByRole('option').map((o) => o.textContent);

describe('EmployerApplicationDetailPage — assessment result, evidence and follow-up', () => {
  it('[TC-FE-HIRE-051] evaluated interview: Generate Assessment Result posts and renders scores, competencies, strengths and concerns', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: EVALUATED });
    const cap = captureRequests();
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/result`, () => ok({ result: assessmentResult() }, 201)));
    const { user } = await renderPage();
    expect(within(section('Evidence Intelligence')).getByText('Generate the assessment result first.')).toBeInTheDocument();
    await user.click(within(section('Employer Assessment Result')).getByRole('button', { name: 'Generate Assessment Result' }));
    await settle();
    const s = section('Employer Assessment Result');
    expect(cap.find('POST', '/interview-session/result')).toHaveLength(1);
    expect(within(s).getByText('72 / 100')).toBeInTheDocument();
    expect(within(s).getByText('3.6 / 5')).toBeInTheDocument();
    expect(within(s).getByText('90%')).toBeInTheDocument();
    expect(within(s).getByText('JD Weight: 40% · Score: 3/5 · Questions: 2')).toBeInTheDocument();
    expect(within(s).getByText('Missing: Capacity planning')).toBeInTheDocument();
    expect(within(s).getByText('Strengths: Clear trade-off reasoning')).toBeInTheDocument();
    expect(within(s).getByText('Concerns: Shallow on observability')).toBeInTheDocument();
    expect(within(section('Evidence Intelligence')).getByRole('button', { name: 'Generate Evidence Analysis' })).toBeInTheDocument();
    cap.stop();
  });

  it('[TC-FE-HIRE-052] assessment result generation failure is shown next to the button', async () => {
    signInAs('RECRUITER');
    appBackend({ app: { status: 'interview' }, get: EVALUATED });
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/result`, () => fail(409, 'Not all answers have been evaluated yet')));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Generate Assessment Result' }));
    await settle();
    expect(within(section('Employer Assessment Result')).getByText('Not all answers have been evaluated yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate Assessment Result' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-053] interview not yet evaluated: no result/evidence sections are offered', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: { ...EVALUATED, 'interview-session/answers': { session: answers('processing') } } });
    await renderPage();
    expect(screen.queryByRole('heading', { name: 'Employer Assessment Result' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate Assessment Result' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Hiring Assessment Report' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-054] Generate Evidence Analysis with gaps: follow-up is required and the hiring report is withheld', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: { ...EVALUATED, 'interview-session/result': { result: assessmentResult() } } });
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/evidence`, () => ok({ evidence: evidenceMatrix(1) }, 201)));
    const { user } = await renderPage();
    expect(screen.queryByRole('heading', { name: 'Follow-up Questions' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Generate Evidence Analysis' }));
    await settle();
    expect(within(section('Follow-up Questions')).getByRole('button', { name: 'Generate Follow-up Questions' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Hiring Assessment Report' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-055] evidence with no gaps: follow-up not required and the hiring report can be generated', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({
      app: { status: 'interview' },
      get: { ...EVALUATED, 'interview-session/result': { result: assessmentResult() }, 'interview-session/evidence': { evidence: evidenceMatrix(0) } },
    });
    await renderPage();
    expect(within(section('Follow-up Questions')).getByText('No additional evidence follow-up is currently required.')).toBeInTheDocument();
    expect(within(section('Hiring Assessment Report')).getByRole('button', { name: 'Generate Hiring Report' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-056] Generate Follow-up Questions renders the suggested questions and unlocks the hiring report', async () => {
    signInAs('RECRUITER');
    appBackend({
      app: { status: 'interview' },
      get: { ...EVALUATED, 'interview-session/result': { result: assessmentResult() }, 'interview-session/evidence': { evidence: evidenceMatrix(1) } },
    });
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/follow-up-plan`, () => ok({ followUpPlan: followUpPlan('completed') }, 201)));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Generate Follow-up Questions' }));
    await settle();
    const s = section('Follow-up Questions');
    expect(within(s).getByText('How would you capacity-plan the ledger?')).toBeInTheDocument();
    expect(within(s).getByText('Objective: Capacity planning · Difficulty: medium')).toBeInTheDocument();
    expect(within(s).getByText('Reasons: Critical competency below threshold')).toBeInTheDocument();
    expect(within(section('Hiring Assessment Report')).getByRole('button', { name: 'Generate Hiring Report' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-057] failed follow-up plan shows the failure and Retry re-posts; retry errors are surfaced', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({
      app: { status: 'interview' },
      get: {
        ...EVALUATED,
        'interview-session/result': { result: assessmentResult() },
        'interview-session/evidence': { evidence: evidenceMatrix(1) },
        'interview-session/follow-up-plan': { followUpPlan: followUpPlan('failed') },
      },
    });
    let posts = 0;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-session/follow-up-plan`, () => {
        posts += 1;
        return fail(429, 'AI generation limit reached. Try again later.');
      })
    );
    const { user } = await renderPage();
    const s = section('Follow-up Questions');
    expect(within(s).getByText('Follow-up generation failed.')).toBeInTheDocument();
    await user.click(within(s).getByRole('button', { name: 'Retry' }));
    await settle();
    expect(posts).toBe(1);
    expect(within(section('Follow-up Questions')).getByText('AI generation limit reached. Try again later.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-058] processing follow-up plan shows a generating state (no duplicate generate button)', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({
      app: { status: 'interview' },
      get: {
        ...EVALUATED,
        'interview-session/result': { result: assessmentResult() },
        'interview-session/evidence': { evidence: evidenceMatrix(1) },
        'interview-session/follow-up-plan': { followUpPlan: followUpPlan('processing') },
      },
    });
    await renderPage();
    expect(within(section('Follow-up Questions')).getByText('Generating follow-up questions...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate Follow-up Questions' })).not.toBeInTheDocument();
  });
});

describe('EmployerApplicationDetailPage — hiring report and employer review', () => {
  const READY_FOR_REPORT: Record<string, Reply> = {
    ...EVALUATED,
    'interview-session/result': { result: assessmentResult() },
    'interview-session/evidence': { evidence: evidenceMatrix(0) },
  };

  it('[TC-FE-HIRE-059] Generate Hiring Report renders the executive summary, scores and gaps, then the review and finalization sections', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ app: { status: 'interview' }, get: READY_FOR_REPORT });
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-session/report`, () => {
        appReplies['interview-session/report/reviews'] = { reviewSummary: reviewSummary(false) };
        return ok({ hiringReport: hiringReport('completed') }, 201);
      })
    );
    const { user } = await renderPage();
    expect(screen.queryByRole('heading', { name: 'Employer Review' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Generate Hiring Report' }));
    await settle();
    const s = section('Hiring Assessment Report');
    expect(within(s).getByText('Solid backend engineer with strong API design.')).toBeInTheDocument();
    expect(within(s).getByText('Demonstrated Strengths: API design')).toBeInTheDocument();
    expect(within(s).getByText('Evidence Gaps: Capacity planning')).toBeInTheDocument();
    expect(within(s).getByRole('button', { name: 'Download Report' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Employer Review' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Assessment Finalization' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-060] processing report shows "Generating hiring report..."; a failed report offers Retry with the error', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ app: { status: 'interview' }, get: { ...READY_FOR_REPORT, 'interview-session/report': { hiringReport: hiringReport('processing') } } });
    const first = await renderPage();
    expect(within(section('Hiring Assessment Report')).getByText('Generating hiring report...')).toBeInTheDocument();
    first.unmount();
    appReplies['interview-session/report'] = { hiringReport: hiringReport('failed') };
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/report`, () => fail(502, 'Report provider unavailable')));
    const { user } = await renderPage();
    expect(within(section('Hiring Assessment Report')).getByText('Report generation failed.')).toBeInTheDocument();
    await user.click(within(section('Hiring Assessment Report')).getByRole('button', { name: 'Retry' }));
    await settle();
    expect(within(section('Hiring Assessment Report')).getByText('Report provider unavailable')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-061] review summary shows reviewer counts and names, falling back to e-mail', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: reportedInterview() });
    await renderPage();
    const s = section('Employer Review');
    expect(within(s).getByText('0 reviewed · 2 pending · 2 total reviewers')).toBeInTheDocument();
    expect(within(s).getByText(/Cora Owner ·/)).toBeInTheDocument();
    expect(within(s).getByText(/recruiter@acme\.qa\.example\.com ·/)).toBeInTheDocument();
    expect(within(s).getByPlaceholderText('Internal notes about this assessment...')).toHaveAttribute('maxLength', '2000');
  });

  it('[TC-FE-HIRE-062] Mark as Reviewed posts the review notes and switches the button to Update Review', async () => {
    signInAs('RECRUITER');
    appBackend({ app: { status: 'interview' }, get: reportedInterview() });
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-session/report/reviews`, async ({ request }) => {
        sent = await request.json();
        return ok({ reviewSummary: reviewSummary(true) });
      })
    );
    const { user } = await renderPage();
    await user.type(within(section('Employer Review')).getByPlaceholderText('Internal notes about this assessment...'), 'Strong system design.');
    await user.click(within(section('Employer Review')).getByRole('button', { name: 'Mark as Reviewed' }));
    await settle();
    expect(sent).toEqual({ reviewNotes: 'Strong system design.' });
    expect(within(section('Employer Review')).getByText('1 reviewed · 1 pending · 2 total reviewers')).toBeInTheDocument();
    expect(within(section('Employer Review')).getByRole('button', { name: 'Update Review' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-063] review save failure is shown and the button stays available', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: reportedInterview() });
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/report/reviews`, () => fail(403, 'Only eligible reviewers can review this report')));
    const { user } = await renderPage();
    await user.click(within(section('Employer Review')).getByRole('button', { name: 'Mark as Reviewed' }));
    await settle();
    expect(within(section('Employer Review')).getByText('Only eligible reviewers can review this report')).toBeInTheDocument();
    expect(within(section('Employer Review')).getByRole('button', { name: 'Mark as Reviewed' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-064] review summary load error shows Try Again, which recovers', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ app: { status: 'interview' }, get: reportedInterview({ 'interview-session/report/reviews': err(500, 'Review service unavailable') }) });
    const { user } = await renderPage();
    expect(within(section('Employer Review')).getByText('Review service unavailable')).toBeInTheDocument();
    appReplies['interview-session/report/reviews'] = { reviewSummary: reviewSummary(true) };
    await user.click(within(section('Employer Review')).getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(within(section('Employer Review')).getByRole('button', { name: 'Update Review' })).toBeInTheDocument();
  });
});

describe('EmployerApplicationDetailPage — assessment finalization', () => {
  it('[TC-FE-HIRE-065] checklist items announce state to screen readers: "(done)" / "(not yet)" with decorative icons (UI-7)', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: reportedInterview() });
    await renderPage();
    const items = within(section('Assessment Finalization')).getAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual([
      'Assessment evaluated(done)',
      'Assessment result generated(done)',
      'Evidence analysis generated(done)',
      'Follow-up plan ready / not required(done)',
      'Hiring report generated(done)',
      'Your review completed(not yet)',
    ]);
    for (const li of items) {
      expect(li.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(within(li).getByText(/^\((done|not yet)\)$/)).toHaveClass('sr-only');
    }
  });

  it('[TC-FE-HIRE-066] Finalize is disabled until the backend says the package can be finalized', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: reportedInterview() });
    await renderPage();
    expect(within(section('Assessment Finalization')).getByRole('button', { name: 'Finalize Assessment Package' })).toBeDisabled();
  });

  it('[TC-FE-HIRE-067] finalize asks for confirmation; cancelling sends nothing', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({
      app: { status: 'interview' },
      get: reportedInterview({ 'interview-session/finalization': { finalization: null, checklist: checklist({ currentUserReviewed: true, canFinalize: true }) } }),
    });
    const confirm = answerConfirm(false);
    const cap = captureRequests();
    const { user } = await renderPage();
    await user.click(within(section('Assessment Finalization')).getByRole('button', { name: 'Finalize Assessment Package' }));
    await settle();
    expect(confirm).toHaveBeenCalledWith('Finalization locks this assessment package for downstream comparison. It does not make a hiring decision.');
    expect(cap.find('POST', '/interview-session/finalization')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-HIRE-068] confirmed finalize posts and replaces the checklist with the immutable snapshot', async () => {
    signInAs('RECRUITER');
    appBackend({
      app: { status: 'interview' },
      get: reportedInterview({ 'interview-session/finalization': { finalization: null, checklist: checklist({ currentUserReviewed: true, canFinalize: true }) } }),
    });
    answerConfirm(true);
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/finalization`, () => ok({ finalization: finalization() }, 201)));
    const { user } = await renderPage();
    await user.click(within(section('Assessment Finalization')).getByRole('button', { name: 'Finalize Assessment Package' }));
    await settle();
    const s = section('Assessment Finalization');
    expect(within(s).getByText(/^Finalized (?!Assessment Package)/)).toBeInTheDocument();
    expect(within(s).getByText('72 / 100')).toBeInTheDocument();
    expect(within(s).getByText('80%')).toBeInTheDocument();
    expect(within(s).getByText('Evidence: 1 strong · 2 sufficient · 1 partial · 0 insufficient')).toBeInTheDocument();
    expect(within(s).getByText('Reviewed: 2 / 2')).toBeInTheDocument();
    expect(within(s).queryByRole('button', { name: 'Finalize Assessment Package' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-069] finalize rejection (409 not ready) is shown and the button stays', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({
      app: { status: 'interview' },
      get: reportedInterview({ 'interview-session/finalization': { finalization: null, checklist: checklist({ currentUserReviewed: true, canFinalize: true }) } }),
    });
    answerConfirm(true);
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-session/finalization`, () => fail(409, 'Assessment package is not ready for finalization')));
    const { user } = await renderPage();
    await user.click(within(section('Assessment Finalization')).getByRole('button', { name: 'Finalize Assessment Package' }));
    await settle();
    expect(within(section('Assessment Finalization')).getByText('Assessment package is not ready for finalization')).toBeInTheDocument();
    expect(within(section('Assessment Finalization')).getByRole('button', { name: 'Finalize Assessment Package' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-070] an already-finalized package loads as the snapshot (no checklist, no finalize)', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: reportedInterview({ 'interview-session/finalization': { finalization: finalization(), checklist: checklist() } }) });
    await renderPage();
    expect(within(section('Assessment Finalization')).getByText('Reviewed: 2 / 2')).toBeInTheDocument();
    expect(within(section('Assessment Finalization')).queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-071] finalization readiness load error shows Try Again, which recovers', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ app: { status: 'interview' }, get: reportedInterview({ 'interview-session/finalization': err(500, 'Failed to load finalization readiness') }) });
    const { user } = await renderPage();
    expect(within(section('Assessment Finalization')).getByText('Failed to load finalization readiness')).toBeInTheDocument();
    appReplies['interview-session/finalization'] = { finalization: null, checklist: checklist() };
    await user.click(within(section('Assessment Finalization')).getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(within(section('Assessment Finalization')).getAllByRole('listitem')).toHaveLength(6);
  });
});

describe('EmployerApplicationDetailPage — competency coverage and coding report', () => {
  it('[TC-FE-HIRE-072] coverage not built: Build Competency Coverage is disabled until the interview graph is built', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: EVALUATED });
    await renderPage();
    const s = section('Competency Coverage');
    expect(within(s).getByText('Coverage not built yet. Requires the interview graph above to be built first.')).toBeInTheDocument();
    expect(within(s).getByRole('button', { name: 'Build Competency Coverage' })).toBeDisabled();
  });

  it('[TC-FE-HIRE-073] built coverage: summary counts and per-question badges (evaluated ✓, answered ●, not answered ○, dynamic) with titles', async () => {
    signInAs('RECRUITER');
    appBackend({ app: { status: 'interview' }, get: EVALUATED, interview: { 'competency-coverage': competencyCoverage() } });
    await renderPage();
    const s = section('Competency Coverage');
    expect(within(s).getByText('67%')).toBeInTheDocument();
    expect(within(s).getByText('2 planned · 1 answered · 0 evaluated · 1 dynamic follow-up')).toBeInTheDocument();
    expect(within(s).getByText('Q1 ✓')).toHaveAttribute('title', 'Evaluated');
    expect(within(s).getByText('Q2 ✓')).toHaveAttribute('title', 'Evaluated');
    expect(within(s).getByText('Q3 ●')).toHaveAttribute('title', 'Answered');
    expect(within(s).getByText('Q4 ○ ↳ Dynamic')).toHaveAttribute('title', 'Not answered');
    expect(within(s).getByText('Covered', { selector: '.badge' })).toBeInTheDocument();
    expect(within(s).getByText('Partial', { selector: '.badge' })).toBeInTheDocument();
    expect(within(s).getByRole('button', { name: 'Rebuild Competency Coverage' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-074] coverage load error shows Try Again', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: EVALUATED, interview: { 'competency-coverage': err(500, 'Coverage service unavailable') } });
    await renderPage();
    expect(within(section('Competency Coverage')).getByText('Coverage service unavailable')).toBeInTheDocument();
    expect(within(section('Competency Coverage')).getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it.each([
    ['TC-FE-HIRE-075', 'COMPANY_OWNER'],
    ['TC-FE-HIRE-076', 'RECRUITER'],
  ] as const)('[%s] %s sees the Coding Assessment Report card ("Not available." + Build Report) once a session exists (UI-4)', async (_id, role) => {
    signInAs(role);
    appBackend({ app: { status: 'interview' }, get: EVALUATED });
    await renderPage();
    const c = card('Coding Assessment Report');
    expect(within(c).getByText('Not available.')).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Build Report' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-077] no interview session yet: no Coding Assessment Report card and no coding-report request', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' } });
    const cap = captureRequests();
    await renderPage();
    expect(screen.queryByRole('heading', { name: 'Coding Assessment Report' })).not.toBeInTheDocument();
    expect(cap.find('GET', '/coding-report')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-HIRE-078] Build Report posts to the interview coding-report build endpoint; failures are shown', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'interview' }, get: EVALUATED });
    let builds = 0;
    server.use(
      http.post(`${API}/organizations/:o/interviews/:i/coding-report/build`, ({ params }) => {
        builds += 1;
        expect(params.i).toBe('iv-1');
        return fail(409, 'No coding questions were assigned to this interview');
      })
    );
    const { user } = await renderPage();
    await user.click(within(card('Coding Assessment Report')).getByRole('button', { name: 'Build Report' }));
    await settle();
    expect(builds).toBe(1);
    expect(within(card('Coding Assessment Report')).getByText('No coding questions were assigned to this interview')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-079] coding report load error shows Try Again, which re-reads it', async () => {
    signInAs('COMPANY_OWNER');
    const { interviewReplies } = appBackend({ app: { status: 'interview' }, get: EVALUATED, interview: { 'coding-report': err(500, 'Coding report unavailable') } });
    const { user } = await renderPage();
    expect(within(card('Coding Assessment Report')).getByText('Coding report unavailable')).toBeInTheDocument();
    interviewReplies['coding-report'] = { built: false };
    await user.click(within(card('Coding Assessment Report')).getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(within(card('Coding Assessment Report')).getByText('Not available.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-080] archived organization: coding report remains readable but cannot be built; coverage cannot be built', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    appBackend({ app: { status: 'interview' }, get: EVALUATED });
    await renderPage();
    expect(within(card('Coding Assessment Report')).getByText('Not available.')).toBeInTheDocument();
    expect(within(card('Coding Assessment Report')).queryByRole('button', { name: 'Build Report' })).not.toBeInTheDocument();
    expect(within(section('Competency Coverage')).queryByRole('button', { name: /Build Competency Coverage/ })).not.toBeInTheDocument();
  });
});

describe('EmployerApplicationDetailPage — decision log', () => {
  it('[TC-FE-HIRE-081] Record Decision defaults, posts the chosen decision/reason/notes and reloads the log', async () => {
    signInAs('RECRUITER');
    const { appReplies } = appBackend();
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/decisions`, async ({ request }) => {
        sent = await request.json();
        appReplies.decisions = {
          decisions: [
            { id: 'd-1', decisionType: 'advance_to_offer', reasonCode: 'skills_match', notes: 'Great fit', applicationStatusAtDecision: 'applied', createdAt: NOW, createdBy: { membershipId: 'mem-rec', displayName: 'Ravi Recruiter' } },
          ],
        };
        return ok({ decision: {} }, 201);
      })
    );
    const { user } = await renderPage();
    const c = card('Decision Log');
    expect(within(c).getByText('No decisions recorded yet.')).toBeInTheDocument();
    await user.click(within(c).getByRole('button', { name: 'Record Decision' }));
    expect(within(c).getByDisplayValue('Continue Process')).toBeInTheDocument();
    expect(within(c).getByDisplayValue('Skills Match')).toBeInTheDocument();
    await user.selectOptions(within(c).getByDisplayValue('Continue Process'), 'advance_to_offer');
    await user.type(within(c).getByPlaceholderText('Internal notes (optional)...'), '  Great fit  ');
    await user.click(within(c).getByRole('button', { name: 'Save Decision' }));
    await settle();
    expect(sent).toEqual({ decisionType: 'advance_to_offer', reasonCode: 'skills_match', notes: 'Great fit' });
    expect(within(card('Decision Log')).getByText('Advance To Offer · Skills Match')).toBeInTheDocument();
    expect(within(card('Decision Log')).getByText(/Ravi Recruiter · Status at decision: Applied/)).toBeInTheDocument();
    expect(within(card('Decision Log')).queryByRole('button', { name: 'Save Decision' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-082] a decision without notes omits the notes field; a failure keeps the form open with the error', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/decisions`, async ({ request }) => {
        sent = await request.json();
        return fail(400, 'reasonCode is not valid for this decision');
      })
    );
    const { user } = await renderPage();
    const c = card('Decision Log');
    await user.click(within(c).getByRole('button', { name: 'Record Decision' }));
    await user.type(within(c).getByPlaceholderText('Internal notes (optional)...'), '   ');
    await user.click(within(c).getByRole('button', { name: 'Save Decision' }));
    await settle();
    expect(sent).toEqual({ decisionType: 'continue_process', reasonCode: 'skills_match' });
    expect(within(card('Decision Log')).getByText('reasonCode is not valid for this decision')).toBeInTheDocument();
    expect(within(card('Decision Log')).getByRole('button', { name: 'Save Decision' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-083] decision log load error shows Try Again; Cancel closes the form without posting', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ get: { decisions: err(500, 'Failed to load decision log') } });
    const cap = captureRequests();
    const { user } = await renderPage();
    const c = card('Decision Log');
    expect(within(c).getByText('Failed to load decision log')).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
    await user.click(within(c).getByRole('button', { name: 'Record Decision' }));
    await user.click(within(c).getByRole('button', { name: 'Cancel' }));
    expect(within(c).getByRole('button', { name: 'Record Decision' })).toBeInTheDocument();
    expect(cap.find('POST', '/decisions')).toHaveLength(0);
    cap.stop();
  });
});

describe('EmployerApplicationDetailPage — internal notes, mentions and collaboration team', () => {
  it('[TC-FE-HIRE-084] mention and collaborator pickers list only members who can view candidates (QA-BL-135 / UI-4)', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ get: { collaborators: { collaborators: [], availableMembers: MEMBERS } } });
    await renderPage();
    const expected = ['Cora Owner', 'Asha Admin', 'Tara Trainer', 'Ravi Recruiter'];
    expect(optionTexts(screen.getByDisplayValue('Select a teammate to mention...'))).toEqual(['Select a teammate to mention...', ...expected]);
    expect(optionTexts(screen.getByDisplayValue('Select member...'))).toEqual(['Select member...', ...expected]);
  });

  it('[TC-FE-HIRE-085] Add Note is disabled for blank text; mentions become removable chips and are posted with the trimmed body', async () => {
    signInAs('RECRUITER');
    const { appReplies } = appBackend({ get: { collaborators: { collaborators: [], availableMembers: MEMBERS } } });
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/notes`, async ({ request }) => {
        sent = await request.json();
        appReplies.notes = {
          notes: [{ id: 'n-1', body: 'Please review the system design answer', createdAt: NOW, author: { membershipId: 'mem-rec', displayName: 'Ravi Recruiter' }, mentions: [{ membershipId: 'mem-admin', displayName: 'Asha Admin' }] }],
        };
        return ok({ note: {} }, 201);
      })
    );
    const { user } = await renderPage();
    const c = card('Internal Notes');
    const add = within(c).getByRole('button', { name: 'Add Note' });
    expect(add).toBeDisabled();
    const body = within(c).getByPlaceholderText('Add an internal note...');
    expect(body).toHaveAttribute('maxLength', '3000');
    await user.type(body, '   ');
    expect(add).toBeDisabled();
    await user.clear(body);
    await user.type(body, '  Please review the system design answer  ');
    const picker = within(c).getByDisplayValue('Select a teammate to mention...');
    await user.selectOptions(picker, 'mem-admin');
    await user.selectOptions(picker, 'mem-trainer');
    expect(within(c).getByText('@Asha Admin')).toBeInTheDocument();
    expect(within(c).getByText('@Tara Trainer')).toBeInTheDocument();
    expect(optionTexts(picker)).not.toContain('Asha Admin');
    await user.click(within(within(c).getByText('@Tara Trainer')).getByRole('button', { name: 'Remove mention' }));
    expect(within(c).queryByText('@Tara Trainer')).not.toBeInTheDocument();
    await user.click(add);
    await settle();
    expect(sent).toEqual({ body: 'Please review the system design answer', mentionMembershipIds: ['mem-admin'] });
    expect(within(card('Internal Notes')).getByText('Mentioned: @Asha Admin')).toBeInTheDocument();
    expect(within(card('Internal Notes')).getByPlaceholderText('Add an internal note...')).toHaveValue('');
  });

  it('[TC-FE-HIRE-086] a note without mentions sends no mentionMembershipIds; failures keep the draft and show the error', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/notes`, async ({ request }) => {
        sent = await request.json();
        return fail(400, 'Mentioned member cannot view candidates');
      })
    );
    const { user } = await renderPage();
    const c = card('Internal Notes');
    expect(within(c).queryByText('Mention teammates (max 10)')).not.toBeInTheDocument();
    await user.type(within(c).getByPlaceholderText('Add an internal note...'), 'Phone screen went well');
    await user.click(within(c).getByRole('button', { name: 'Add Note' }));
    await settle();
    expect(sent).toEqual({ body: 'Phone screen went well' });
    expect(within(card('Internal Notes')).getByText('Mentioned member cannot view candidates')).toBeInTheDocument();
    expect(within(card('Internal Notes')).getByPlaceholderText('Add an internal note...')).toHaveValue('Phone screen went well');
  });

  it('[TC-FE-HIRE-087] mention boundary: at most 10 teammates can be mentioned in one note', async () => {
    signInAs('COMPANY_OWNER');
    const many = Array.from({ length: 12 }, (_, i) => member(`mem-r${i + 1}`, `Recruiter ${i + 1}`, 'recruiter'));
    appBackend({ get: { collaborators: { collaborators: [], availableMembers: many } } });
    let sent: { mentionMembershipIds?: string[] } | null = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/notes`, async ({ request }) => {
        sent = (await request.json()) as { mentionMembershipIds?: string[] };
        return ok({ note: {} }, 201);
      })
    );
    const { user } = await renderPage();
    const c = card('Internal Notes');
    const picker = within(c).getByDisplayValue('Select a teammate to mention...');
    for (let i = 1; i <= 11; i += 1) await user.selectOptions(picker, `mem-r${i}`);
    expect(within(c).getAllByRole('button', { name: 'Remove mention' })).toHaveLength(10);
    expect(within(c).queryByText('@Recruiter 11')).not.toBeInTheDocument();
    await user.type(within(c).getByPlaceholderText('Add an internal note...'), 'Team review');
    await user.click(within(c).getByRole('button', { name: 'Add Note' }));
    await settle();
    expect(sent).not.toBeNull();
    expect((sent as unknown as { mentionMembershipIds: string[] }).mentionMembershipIds).toEqual(Array.from({ length: 10 }, (_, i) => `mem-r${i + 1}`));
  });

  it('[TC-FE-HIRE-088] notes list shows author fallback and empty state; load error offers Try Again', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ get: { notes: err(500, 'Failed to load notes') } });
    const { user } = await renderPage();
    expect(within(card('Internal Notes')).getByText('Failed to load notes')).toBeInTheDocument();
    appReplies.notes = { notes: [{ id: 'n-1', body: 'Line one\nLine two', createdAt: NOW, author: { membershipId: 'mem-x' }, mentions: [] }] };
    await user.click(within(card('Internal Notes')).getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(within(card('Internal Notes')).getByText(/^Member ·/)).toBeInTheDocument();
    expect(within(card('Internal Notes')).getByText((_, el) => el?.textContent === 'Line one\nLine two' && el.tagName === 'P')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-089] collaborators: Add disabled until a teammate is chosen; posts membership and role, then Remove deletes', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ get: { collaborators: { collaborators: [], availableMembers: MEMBERS } } });
    let assigned: unknown = null;
    let removed = '';
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/collaborators`, async ({ request }) => {
        assigned = await request.json();
        appReplies.collaborators = {
          collaborators: [{ membershipId: 'mem-trainer', collaborationRole: 'reviewer', displayName: 'Tara Trainer', assignedByMembershipId: 'mem-owner', createdAt: NOW, updatedAt: NOW }],
          availableMembers: MEMBERS,
        };
        return ok({ collaborator: {} }, 201);
      }),
      http.delete(`${API}/organizations/:o/applications/:a/collaborators/:m`, ({ params }) => {
        removed = String(params.m);
        appReplies.collaborators = { collaborators: [], availableMembers: MEMBERS };
        return ok({});
      })
    );
    const { user } = await renderPage();
    const c = card('Collaboration Team');
    expect(within(c).getByText('No collaborators assigned yet.')).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Add Collaborator' })).toBeDisabled();
    expect(within(c).getByDisplayValue('Interviewer')).toBeInTheDocument();
    await user.selectOptions(within(c).getByDisplayValue('Select member...'), 'mem-trainer');
    await user.selectOptions(within(c).getByDisplayValue('Interviewer'), 'reviewer');
    await user.click(within(c).getByRole('button', { name: 'Add Collaborator' }));
    await settle();
    expect(assigned).toEqual({ membershipId: 'mem-trainer', collaborationRole: 'reviewer' });
    expect(within(card('Collaboration Team')).getByText('Tara Trainer', { selector: 'p' })).toBeInTheDocument();
    expect(within(card('Collaboration Team')).getByText('reviewer')).toBeInTheDocument();
    await user.click(within(card('Collaboration Team')).getByRole('button', { name: 'Remove' }));
    await settle();
    expect(removed).toBe('mem-trainer');
    expect(within(card('Collaboration Team')).getByText('No collaborators assigned yet.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-091] collaborator assign/remove failures are shown', async () => {
    signInAs('RECRUITER');
    appBackend({
      get: {
        collaborators: {
          collaborators: [{ membershipId: 'mem-admin', collaborationRole: 'owner', displayName: 'Asha Admin', assignedByMembershipId: 'mem-owner', createdAt: NOW, updatedAt: NOW }],
          availableMembers: MEMBERS,
        },
      },
    });
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/collaborators`, () => fail(400, 'Member cannot view candidates')),
      http.delete(`${API}/organizations/:o/applications/:a/collaborators/:m`, () => fail(404, 'Collaborator not found'))
    );
    const { user } = await renderPage();
    const c = card('Collaboration Team');
    await user.selectOptions(within(c).getByDisplayValue('Select member...'), 'mem-rec');
    await user.click(within(c).getByRole('button', { name: 'Add Collaborator' }));
    await settle();
    expect(within(card('Collaboration Team')).getByText('Member cannot view candidates')).toBeInTheDocument();
    await user.click(within(card('Collaboration Team')).getByRole('button', { name: 'Remove' }));
    await settle();
    expect(within(card('Collaboration Team')).getByText('Collaborator not found')).toBeInTheDocument();
    expect(within(card('Collaboration Team')).getByText('Asha Admin', { selector: 'p' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-092] archived organization: notes, decisions and collaborators are readable but have no write controls', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    appBackend({
      get: {
        collaborators: {
          collaborators: [{ membershipId: 'mem-admin', collaborationRole: 'owner', displayName: 'Asha Admin', assignedByMembershipId: 'mem-owner', createdAt: NOW, updatedAt: NOW }],
          availableMembers: MEMBERS,
        },
        notes: { notes: [{ id: 'n-1', body: 'Historic note', createdAt: NOW, author: { membershipId: 'mem-owner', displayName: 'Cora Owner' }, mentions: [] }] },
      },
    });
    await renderPage();
    expect(within(card('Internal Notes')).getByText('Historic note')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Add an internal note...')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record Decision' })).not.toBeInTheDocument();
    expect(within(card('Collaboration Team')).getByText('Asha Admin', { selector: 'p' })).toBeInTheDocument();
    expect(within(card('Collaboration Team')).queryByRole('button', { name: /Remove|Add Collaborator/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-093] collaborators load error offers Try Again; mention picker is hidden when nobody is eligible', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ get: { collaborators: err(500, 'Failed to load collaborators') } });
    const { user } = await renderPage();
    expect(within(card('Collaboration Team')).getByText('Failed to load collaborators')).toBeInTheDocument();
    appReplies.collaborators = { collaborators: [], availableMembers: [member('mem-member', 'Milo Member', 'member')] };
    await user.click(within(card('Collaboration Team')).getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(within(card('Collaboration Team')).getByText('No collaborators assigned yet.')).toBeInTheDocument();
    expect(screen.queryByText('Mention teammates (max 10)')).not.toBeInTheDocument();
    expect(optionTexts(screen.getByDisplayValue('Select member...'))).toEqual(['Select member...']);
  });
});
