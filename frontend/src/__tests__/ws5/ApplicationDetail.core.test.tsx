/**
 * QA-3 WS5: Employer application detail page — load, permissions, pipeline
 * status, details, screening, shortlist and interview invitation (M11).
 * Page: pages/employer/EmployerApplicationDetailPage.tsx
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerApplicationDetailPage from '../../pages/employer/EmployerApplicationDetailPage';
import { renderWithProviders } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import { API, ARCHIVED_COMPANY, INSTITUTE, NOW, answerConfirm, captureRequests, ok, server, settle, signInAs, signInInstituteOwner } from './helpers';
import {
  APP_PATH,
  APP_ROUTE,
  appBackend,
  application,
  blueprint,
  err,
  invitation,
  rubric,
  screening,
} from './appDetailBackend';

async function renderPage(path = APP_PATH) {
  const r = renderWithProviders(<EmployerApplicationDetailPage />, { path, route: APP_ROUTE });
  await settle();
  return r;
}

const card = (heading: string | RegExp) => screen.getByRole('heading', { name: heading }).closest('.card') as HTMLElement;
const statusCard = () => screen.getByText('Status Actions').closest('.card') as HTMLElement;

const READY_FOR_INVITE = {
  'interview-blueprint': { blueprint: blueprint() },
  'interview-blueprint/rubric': { rubric: rubric() },
};

describe('EmployerApplicationDetailPage — load and permissions', () => {
  it('[TC-FE-HIRE-001] loads the application: candidate name, status badge, job, links, applied date and source', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Kabir Khan' })).toBeInTheDocument();
    expect(screen.getByText('Application to Backend Engineer')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Kabir Khan' })).toHaveAttribute('href', '/organizations/org-company/employer/candidates/cand-1');
    expect(screen.getByRole('link', { name: 'Backend Engineer' })).toHaveAttribute('href', '/organizations/org-company/employer/jobs/job-1');
    expect(screen.getByText('BE-42')).toBeInTheDocument();
    expect(screen.getByText('kabir@candidates.qa.example.com')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Referral')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-002] 404 shows "Couldn\'t load application" with the server message; Try Again reloads', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ get: { '': err(404, 'Application not found') } });
    const { user } = await renderPage();
    expect(screen.getByText("Couldn't load application")).toBeInTheDocument();
    expect(screen.getByText('Application not found')).toBeInTheDocument();
    appReplies[''] = { application: application() };
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: 'Kabir Khan' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-003] 403 from the backend is shown as an error state, not a blank page', async () => {
    signInAs('RECRUITER');
    appBackend({ get: { '': err(403, 'You do not have permission to view candidates') } });
    await renderPage();
    expect(screen.getByText("Couldn't load application")).toBeInTheDocument();
    expect(screen.getByText('You do not have permission to view candidates')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-004] ORG_MEMBER (no candidates:view) sees "No access" and no candidate data is requested (QA-BL-006)', async () => {
    signInAs('ORG_MEMBER');
    appBackend();
    const cap = captureRequests();
    await renderPage();
    expect(screen.getByText("You don't have permission to view this application.")).toBeInTheDocument();
    expect(cap.calls.filter((c) => c.path.includes('/applications/') || c.path.includes('/interviews/'))).toEqual([]);
    expect(screen.queryByText('Kabir Khan')).not.toBeInTheDocument();
    cap.stop();
  });

  it.each([
    ['TC-FE-HIRE-005', 'COMPANY_OWNER'],
    ['TC-FE-HIRE-006', 'COMPANY_ADMIN'],
    ['TC-FE-HIRE-007', 'RECRUITER'],
    ['TC-FE-HIRE-008', 'COMPANY_TRAINER'],
  ] as const)('[%s] %s (candidates:view + interviews:manage) can view and edit: status actions and editable details', async (_id, role) => {
    signInAs(role);
    appBackend();
    await renderPage();
    expect(within(statusCard()).getByRole('button', { name: 'Start Screening' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-009] institute organizations are told applications are company-only', async () => {
    signInInstituteOwner();
    appBackend();
    await renderPage(`/organizations/${INSTITUTE.id}/employer/applications/app-1`);
    expect(screen.getByText('Applications are only available for company organizations.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-010] archived organization: read-only banner, no status actions, details shown as text', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    appBackend();
    await renderPage();
    expect(screen.getByText('This organization is archived. This application is read-only.')).toBeInTheDocument();
    expect(screen.queryByText('Status Actions')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
    expect(screen.getByText('Referred by the platform team.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-011] archived job: banner explains read-only and status buttons are disabled', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { job: { id: 'job-1', title: 'Backend Engineer', status: 'archived' } } });
    await renderPage();
    expect(screen.getByText("This application's job is archived — this application is read-only.")).toBeInTheDocument();
    for (const b of within(statusCard()).getAllByRole('button')) expect(b).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Run Screening' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-012] archived candidate: banner explains read-only', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { candidate: { id: 'cand-1', firstName: 'Kabir', lastName: 'Khan', email: 'k@qa.example.com', status: 'archived' } } });
    await renderPage();
    expect(screen.getByText("This application's candidate is archived — this application is read-only.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-013] missing candidate/job references fall back to "Unknown candidate" / "Unknown job"', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { candidate: null, job: null } });
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Unknown candidate' })).toBeInTheDocument();
    expect(screen.getByText('Application to Unknown job')).toBeInTheDocument();
  });
});

describe('EmployerApplicationDetailPage — pipeline status', () => {
  it.each([
    ['TC-FE-HIRE-014', 'applied', ['Start Screening', 'Reject', 'Withdraw', 'Archive']],
    ['TC-FE-HIRE-015', 'screening', ['Shortlist', 'Reject', 'Withdraw', 'Archive']],
    ['TC-FE-HIRE-016', 'interview', ['Make Offer', 'Reject', 'Withdraw', 'Archive']],
    ['TC-FE-HIRE-017', 'offer', ['Mark Hired', 'Reject', 'Withdraw', 'Archive']],
    ['TC-FE-HIRE-018', 'hired', ['Archive']],
  ] as const)('[%s] status "%s" offers exactly the allowed transitions', async (_id, status, labels) => {
    signInAs('RECRUITER');
    appBackend({ app: { status } });
    await renderPage();
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual([...labels]);
  });

  it('[TC-FE-HIRE-019] an archived application has no status actions (terminal state)', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'archived' } });
    await renderPage();
    expect(screen.queryByText('Status Actions')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-020] Start Screening posts the transition and shows the server-confirmed status', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/status`, async ({ request }) => {
        sent = await request.json();
        return ok({ application: application({ status: 'screening' }) });
      })
    );
    const { user } = await renderPage();
    await user.click(within(statusCard()).getByRole('button', { name: 'Start Screening' }));
    await settle();
    expect(sent).toEqual({ status: 'screening' });
    expect(screen.getByText('Status updated to Screening.')).toBeInTheDocument();
    expect(within(statusCard()).getByRole('button', { name: 'Shortlist' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-021] Reject asks for confirmation; cancelling sends nothing', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    const confirm = answerConfirm(false);
    const cap = captureRequests();
    const { user } = await renderPage();
    await user.click(within(statusCard()).getByRole('button', { name: 'Reject' }));
    await settle();
    expect(confirm).toHaveBeenCalledWith('Are you sure you want to reject this application?');
    expect(cap.find('POST', '/status')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-HIRE-022] Withdraw when confirmed posts and hides further non-archive actions', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    answerConfirm(true);
    server.use(http.post(`${API}/organizations/:o/applications/:a/status`, () => ok({ application: application({ status: 'withdrawn' }) })));
    const { user } = await renderPage();
    await user.click(within(statusCard()).getByRole('button', { name: 'Withdraw' }));
    await settle();
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Archive']);
  });

  it('[TC-FE-HIRE-023] Shortlist uses the dedicated shortlist workflow, then reloads application and shortlist status', async () => {
    signInAs('RECRUITER');
    const { appReplies } = appBackend({ app: { status: 'screening' } });
    const cap = captureRequests();
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/shortlist`, () => {
        appReplies[''] = { application: application({ status: 'shortlisted' }) };
        appReplies.shortlist = {
          decision: { id: 'sd-1', jobId: 'job-1', applicationId: 'app-1', candidateId: 'cand-1', screeningId: 'scr-1', screeningScoreId: 'ss-1', explainableScore: 81, decision: 'shortlisted', decidedByMembershipId: 'mem-rec', decidedAt: NOW, createdAt: NOW },
        };
        return ok({ decision: {} });
      })
    );
    const { user } = await renderPage();
    expect(within(card(/Shortlist Status/)).getByText('Not shortlisted.')).toBeInTheDocument();
    await user.click(within(statusCard()).getByRole('button', { name: 'Shortlist' }));
    await settle();
    expect(cap.find('POST', '/status')).toHaveLength(0);
    expect(cap.find('POST', '/shortlist')).toHaveLength(1);
    expect(within(card(/Shortlist Status/)).getByText(/score 81\/100/)).toBeInTheDocument();
    expect(screen.getByText('Status updated to Shortlisted.')).toBeInTheDocument();
    cap.stop();
  });

  it.each([
    ['Asha Recruiter', 'by Asha Recruiter'],
    [undefined, 'by Former member'],
  ])('[TC-QA5A-EMP-076] QA-BL-283: the shortlist status names who decided (%s), never the membership id', async (decidedByName, expected) => {
    signInAs('RECRUITER');
    appBackend({
      app: { status: 'shortlisted' },
      get: {
        shortlist: {
          decision: { id: 'sd-1', jobId: 'job-1', applicationId: 'app-1', candidateId: 'cand-1', screeningId: 'scr-1', screeningScoreId: 'ss-1', explainableScore: 81, decision: 'shortlisted', decidedByMembershipId: 'mem-rec-7f3', decidedByName, decidedAt: NOW, createdAt: NOW },
        },
      },
    });
    await renderPage();
    const shortlist = card(/Shortlist Status/);
    expect(await within(shortlist).findByText(new RegExp(expected))).toBeInTheDocument();
    expect(shortlist.textContent).not.toMatch(/mem-rec|membership/);
  });

  it('[TC-FE-HIRE-024] a rejected transition (409 eligibility) shows the backend reason and leaves the status unchanged', async () => {
    signInAs('RECRUITER');
    appBackend({ app: { status: 'screening' } });
    server.use(http.post(`${API}/organizations/:o/applications/:a/shortlist`, () => fail(409, 'Calculate the explainable score before shortlisting')));
    const { user } = await renderPage();
    await user.click(within(statusCard()).getByRole('button', { name: 'Shortlist' }));
    await settle();
    expect(within(statusCard()).getByText('Calculate the explainable score before shortlisting')).toBeInTheDocument();
    expect(within(statusCard()).getByRole('button', { name: 'Shortlist' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-025] while a transition is pending every status button is disabled and shows "Updating..."', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    let release: () => void = () => undefined;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/status`, async () => {
        await new Promise<void>((r) => (release = r));
        return ok({ application: application({ status: 'screening' }) });
      })
    );
    const { user } = await renderPage();
    await user.click(within(statusCard()).getByRole('button', { name: 'Start Screening' }));
    expect(await within(statusCard()).findByRole('button', { name: 'Updating...' })).toBeDisabled();
    expect(within(statusCard()).getByRole('button', { name: 'Reject' })).toBeDisabled();
    release();
    await settle();
  });
});

describe('EmployerApplicationDetailPage — details form', () => {
  it('[TC-FE-HIRE-026] Save Changes PUTs notes and source and confirms "Application saved."', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    let sent: unknown = null;
    server.use(
      http.put(`${API}/organizations/:o/applications/:a`, async ({ request }) => {
        sent = await request.json();
        return ok({ application: application({ source: 'agency', notes: 'Agency: TalentCo' }) });
      })
    );
    const { user } = await renderPage();
    await user.selectOptions(screen.getByDisplayValue('Referral'), 'agency');
    const notes = screen.getByDisplayValue('Referred by the platform team.');
    await user.clear(notes);
    await user.type(notes, 'Agency: TalentCo');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await settle();
    expect(sent).toEqual({ notes: 'Agency: TalentCo', source: 'agency' });
    expect(screen.getByText('Application saved.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-027] save failure shows the backend message', async () => {
    signInAs('COMPANY_OWNER');
    appBackend();
    server.use(http.put(`${API}/organizations/:o/applications/:a`, () => fail(400, 'notes must be at most 2000 characters')));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await settle();
    expect(screen.getByText('notes must be at most 2000 characters')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Referred by the platform team.')).toHaveAttribute('maxLength', '2000');
  });
});

describe('EmployerApplicationDetailPage — screening', () => {
  it('[TC-FE-HIRE-028] prerequisite hint: JD intelligence not finalized', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ jdFinalized: false });
    await renderPage();
    expect(within(card('Screening')).getByText("Finalize this job's JD Intelligence before screening candidates.")).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-029] prerequisite hint: resume not analyzed', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ resumeAnalyzed: false });
    await renderPage();
    expect(within(card('Screening')).getByText("Analyze the candidate's resume before screening.")).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-030] prerequisite lookups failing are non-fatal: "Ready to screen" with Run Screening available', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ jdFinalized: err(500, 'JD service down') });
    await renderPage();
    expect(within(card('Screening')).getByText('Ready to screen this application.')).toBeInTheDocument();
    expect(within(card('Screening')).getByRole('button', { name: 'Run Screening' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-031] Run Screening renders the AI result: score, recommendation, confidence, matched/partial/missing skills', async () => {
    signInAs('RECRUITER');
    appBackend();
    server.use(http.post(`${API}/organizations/:o/applications/:a/screening`, () => ok({ screening: screening() })));
    const { user } = await renderPage();
    await user.click(within(card('Screening')).getByRole('button', { name: 'Run Screening' }));
    await settle();
    const c = card('Screening');
    expect(within(c).getByText('78')).toBeInTheDocument();
    expect(within(c).getByText('Strong Match')).toBeInTheDocument();
    expect(within(c).getByText('Confidence: 82%')).toBeInTheDocument();
    expect(within(c).getByText('Node.js')).toBeInTheDocument();
    expect(within(c).getByText('Kubernetes')).toBeInTheDocument();
    expect(within(c).getByText('Go')).toBeInTheDocument();
    expect(within(c).getByText('Limited Go exposure')).toBeInTheDocument();
    expect(card('Explainable Score')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-032] Run Screening failure shows the backend reason and re-reads persisted screening state', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend();
    const cap = captureRequests();
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/screening`, () => {
        appReplies.screening = { screening: screening({ status: 'failed', result: null, errorMessage: 'AI provider timeout' }) };
        return fail(502, 'Screening failed: AI provider timeout');
      })
    );
    const { user } = await renderPage();
    const before = cap.find('GET', '/applications/app-1/screening').length;
    await user.click(within(card('Screening')).getByRole('button', { name: 'Run Screening' }));
    await settle();
    expect(within(card('Screening')).getByText('Screening failed: AI provider timeout')).toBeInTheDocument();
    expect(within(card('Screening')).getByText('AI provider timeout')).toBeInTheDocument();
    expect(within(card('Screening')).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(cap.find('GET', '/applications/app-1/screening').length).toBe(before + 1);
    cap.stop();
  });

  it('[TC-FE-HIRE-033] processing screening shows "in progress" and Check Status re-reads it', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ get: { screening: { screening: screening({ status: 'processing', result: null }) } } });
    const { user } = await renderPage();
    expect(within(card('Screening')).getByText(/Screening is in progress/)).toBeInTheDocument();
    appReplies.screening = { screening: screening() };
    await user.click(within(card('Screening')).getByRole('button', { name: 'Check Status' }));
    await settle();
    expect(within(card('Screening')).getByText('Strong Match')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-034] screening load error shows the message with Try Again', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ get: { screening: err(500, 'Screening service unavailable') } });
    await renderPage();
    expect(within(card('Screening')).getByText('Screening service unavailable')).toBeInTheDocument();
    expect(within(card('Screening')).getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-035] Explainable Score: calculate posts and shows calculated vs AI score; Gap Analysis waits for the score', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ get: { screening: { screening: screening() } } });
    const component = { score: 80, weight: 0.25, contribution: 20 };
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/screening/score`, () =>
        ok({
          score: {
            id: 'ss-1',
            screeningId: 'scr-1',
            applicationId: 'app-1',
            jobId: 'job-1',
            candidateId: 'cand-1',
            jdSnapshotId: 'jd-1',
            resumeAnalysisId: 'ra-1',
            score: { overallScore: 74, components: { skills: component, competencies: component, experience: component, education: component }, competencyBreakdown: [], calculationVersion: 'calc-v1' },
            createdAt: NOW,
          },
        })
      )
    );
    const { user } = await renderPage();
    expect(within(card('Gap Analysis')).getByText('Calculate Explainable Score first.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Calculate Explainable Score' }));
    await settle();
    expect(within(card('Explainable Score')).getByText('74/100')).toBeInTheDocument();
    expect(within(card('Explainable Score')).getByText('78/100')).toBeInTheDocument();
    expect(within(card('Gap Analysis')).getByRole('button', { name: 'Generate Gap Analysis' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-036] explainable score calculation error is shown', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ get: { screening: { screening: screening() } } });
    server.use(http.post(`${API}/organizations/:o/applications/:a/screening/score`, () => fail(409, 'Screening is stale; re-run screening')));
    const { user } = await renderPage();
    await user.click(screen.getByRole('button', { name: 'Calculate Explainable Score' }));
    await settle();
    expect(within(card('Explainable Score')).getByText('Screening is stale; re-run screening')).toBeInTheDocument();
  });
});

describe('EmployerApplicationDetailPage — interview invitation', () => {
  it('[TC-FE-HIRE-037] invitation requires a shortlisted application even when blueprint and rubric exist', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'screening' }, get: READY_FOR_INVITE });
    await renderPage();
    expect(within(card('Interview Invitation')).getByText('Shortlist candidate first.')).toBeInTheDocument();
    expect(within(card('Interview Invitation')).queryByRole('button', { name: 'Create Invitation' })).not.toBeInTheDocument();
  });

  it('[TC-FE-HIRE-038] shortlisted without a completed blueprint asks for the blueprint first', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { 'interview-blueprint': { blueprint: blueprint('processing') } } });
    await renderPage();
    expect(within(card('Interview Invitation')).getByText('Generate Interview Blueprint first.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-039] blueprint without rubric asks for the evaluation rubric first', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { 'interview-blueprint': { blueprint: blueprint() } } });
    await renderPage();
    expect(within(card('Interview Invitation')).getByText('Generate Evaluation Rubric first.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-040] create invitation sends expiry days and trimmed message, then shows status and the dev-only link', async () => {
    signInAs('RECRUITER');
    answerConfirm(true); // QA-6B (QA-BL-046): the recipient address is confirmed before the invitation is sent
    appBackend({ app: { status: 'shortlisted' }, get: READY_FOR_INVITE });
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-invitation`, async ({ request }) => {
        sent = await request.json();
        return ok({ invitation: invitation({ emailDeliveryStatus: 'queued' }), token: 'tok-qa-123' }, 201);
      })
    );
    const { user } = await renderPage();
    const c = card('Interview Invitation');
    const days = within(c).getByRole('spinbutton');
    expect(days).toHaveValue(7);
    expect(days).toHaveAttribute('min', '1');
    expect(days).toHaveAttribute('max', '30');
    await user.clear(days);
    await user.type(days, '14');
    await user.type(within(c).getByRole('textbox'), '  Looking forward to it  ');
    await user.click(within(c).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    expect(sent).toEqual({ expiresInDays: 14, message: 'Looking forward to it' });
    expect(within(card('Interview Invitation')).getByText('Active')).toBeInTheDocument();
    expect(within(card('Interview Invitation')).getByDisplayValue(`${window.location.origin}/candidate/interview-invite/tok-qa-123`)).toBeInTheDocument();
    expect(within(card('Interview Invitation')).getByRole('button', { name: 'Retry Email' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-041] create invitation with a blank expiry omits expiresInDays (server default) and no message', async () => {
    signInAs('COMPANY_OWNER');
    answerConfirm(true); // QA-6B (QA-BL-046): the recipient address is confirmed before the invitation is sent
    appBackend({ app: { status: 'shortlisted' }, get: READY_FOR_INVITE });
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-invitation`, async ({ request }) => {
        sent = await request.json();
        return ok({ invitation: invitation() }, 201);
      })
    );
    const { user } = await renderPage();
    await user.clear(within(card('Interview Invitation')).getByRole('spinbutton'));
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    expect(sent).toEqual({});
  });

  it('[TC-FE-HIRE-042] expiry above 30 days is blocked client-side (no request); a backend rejection is shown and the form stays', async () => {
    signInAs('COMPANY_OWNER');
    answerConfirm(true); // QA-6B (QA-BL-046): the recipient address is confirmed before the invitation is sent
    appBackend({ app: { status: 'shortlisted' }, get: READY_FOR_INVITE });
    let posts = 0;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-invitation`, () => {
        posts += 1;
        return fail(409, 'An active invitation already exists for this application');
      })
    );
    const { user } = await renderPage();
    const days = within(card('Interview Invitation')).getByRole('spinbutton') as HTMLInputElement;
    await user.clear(days);
    await user.type(days, '31');
    expect(days.validity.rangeOverflow).toBe(true);
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    expect(posts).toBe(0);
    await user.clear(days);
    await user.type(days, '30');
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    expect(posts).toBe(1);
    expect(within(card('Interview Invitation')).getByText('An active invitation already exists for this application')).toBeInTheDocument();
    expect(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' })).toBeEnabled();
  });

  it('[TC-FE-HIRE-043] Copy Link writes the invitation URL to the clipboard and confirms', async () => {
    signInAs('COMPANY_OWNER');
    answerConfirm(true); // QA-6B (QA-BL-046): the recipient address is confirmed before the invitation is sent
    appBackend({ app: { status: 'shortlisted' }, get: READY_FOR_INVITE });
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-invitation`, () => ok({ invitation: invitation(), token: 'tok-copy' }, 201)));
    const { user } = await renderPage();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Copy Link' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/candidate/interview-invite/tok-copy`);
    expect(within(card('Interview Invitation')).getByRole('button', { name: 'Copied!' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-044] an existing active invitation never re-displays the link; Retry Email only for queued/failed delivery', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { ...READY_FOR_INVITE, 'interview-invitation': { invitation: invitation({ emailDeliveryStatus: 'delivered' }) } } });
    await renderPage();
    const c = card('Interview Invitation');
    expect(within(c).getByText(/cannot be re-displayed here for security reasons/)).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'Copy Link' })).not.toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: 'Retry Email' })).not.toBeInTheDocument();
    expect(within(c).getByText('delivered')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-045] Retry Email posts retry-email and re-reads the invitation; failures are shown', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({
      app: { status: 'shortlisted' },
      get: { ...READY_FOR_INVITE, 'interview-invitation': { invitation: invitation({ emailDeliveryStatus: 'failed' }) } },
    });
    let retries = 0;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-invitation/retry-email`, () => {
        retries += 1;
        if (retries === 1) return fail(429, 'Too many email retries. Try again later.', 'RATE_LIMITED', { retryAfterSeconds: 60 });
        appReplies['interview-invitation'] = { invitation: invitation({ emailDeliveryStatus: 'queued' }) };
        return ok({});
      })
    );
    const { user } = await renderPage();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Retry Email' }));
    await settle();
    expect(within(card('Interview Invitation')).getByText('Too many email retries. Try again later.')).toBeInTheDocument();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Retry Email' }));
    await settle();
    expect(retries).toBe(2);
    expect(within(card('Interview Invitation')).getByText('queued')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-046] Revoke requires confirmation; confirmed revoke shows Revoked and offers Regenerate', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { ...READY_FOR_INVITE, 'interview-invitation': { invitation: invitation() } } });
    const confirm = answerConfirm(false);
    let revoked = 0;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-invitation/revoke`, () => {
        revoked += 1;
        return ok({ invitation: invitation({ status: 'revoked', revokedAt: NOW }) });
      })
    );
    const { user } = await renderPage();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Revoke' }));
    expect(confirm).toHaveBeenCalledWith('Revoke this interview invitation? The candidate will no longer be able to use it.');
    expect(revoked).toBe(0);
    confirm.mockImplementation(() => true);
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Revoke' }));
    await settle();
    expect(revoked).toBe(1);
    expect(within(card('Interview Invitation')).getByText('Revoked')).toBeInTheDocument();
    expect(within(card('Interview Invitation')).getByRole('button', { name: 'Regenerate Invitation' })).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-047] revoke failure is shown and the invitation stays active', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { ...READY_FOR_INVITE, 'interview-invitation': { invitation: invitation() } } });
    answerConfirm(true);
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-invitation/revoke`, () => fail(409, 'Invitation already accepted')));
    const { user } = await renderPage();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Revoke' }));
    await settle();
    expect(within(card('Interview Invitation')).getByText('Invitation already accepted')).toBeInTheDocument();
    expect(within(card('Interview Invitation')).getByText('Active')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-048] expired invitation: Regenerate (confirmed) issues a new link shown once', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { ...READY_FOR_INVITE, 'interview-invitation': { invitation: invitation({ status: 'expired' }) } } });
    const confirm = answerConfirm(true);
    server.use(http.post(`${API}/organizations/:o/applications/:a/interview-invitation/regenerate`, () => ok({ invitation: invitation(), token: 'tok-new' })));
    const { user } = await renderPage();
    expect(within(card('Interview Invitation')).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Regenerate Invitation' }));
    await settle();
    // QA-6B (QA-BL-046, design 13.1.5, approved): the confirmation now also shows the recipient address.
    expect(confirm).toHaveBeenCalledWith(
      'Regenerate the interview invitation? The previous link will no longer work.\n\nThe invitation link will be emailed to: kabir@candidates.qa.example.com\n\nCheck this address is correct. Anyone who can read this mailbox can open the assessment.'
    );
    expect(within(card('Interview Invitation')).getByDisplayValue(/\/candidate\/interview-invite\/tok-new$/)).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-049] accepted invitation is read-only (no revoke/regenerate)', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { ...READY_FOR_INVITE, 'interview-invitation': { invitation: invitation({ status: 'accepted' }) } } });
    await renderPage();
    const c = card('Interview Invitation');
    expect(within(c).getByText('This invitation has been accepted and is now read-only.')).toBeInTheDocument();
    expect(within(c).queryByRole('button', { name: /Revoke|Regenerate/ })).not.toBeInTheDocument();
    expect(within(card('Interview Session')).getByText('Candidate has accepted; session not prepared yet.')).toBeInTheDocument();
  });

  it('[TC-FE-HIRE-050] invitation load error shows the message with Try Again', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: { ...READY_FOR_INVITE, 'interview-invitation': err(500, 'Invitation service unavailable') } });
    await renderPage();
    expect(within(card('Interview Invitation')).getByText('Invitation service unavailable')).toBeInTheDocument();
    expect(within(card('Interview Session')).getByText('Waiting for the candidate to accept the interview invitation.')).toBeInTheDocument();
  });
});

describe('QA-6B (QA-BL-046, design 13.1.5) invitation recipient confirmation', () => {
  it('[TC-QA6B-LNK-041] Create Invitation shows the candidate\'s email back for confirmation; declining sends nothing, confirming sends the invitation', async () => {
    signInAs('COMPANY_OWNER');
    appBackend({ app: { status: 'shortlisted' }, get: READY_FOR_INVITE });
    let posts = 0;
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-invitation`, () => {
        posts += 1;
        return ok({ invitation: invitation() }, 201);
      })
    );
    const confirm = answerConfirm(false);
    const { user } = await renderPage();
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    expect(confirm).toHaveBeenCalledWith(
      'Send the interview invitation?\n\nThe invitation link will be emailed to: kabir@candidates.qa.example.com\n\nCheck this address is correct. Anyone who can read this mailbox can open the assessment.'
    );
    expect(posts).toBe(0);
    confirm.mockImplementation(() => true);
    await user.click(within(card('Interview Invitation')).getByRole('button', { name: 'Create Invitation' }));
    await settle();
    expect(posts).toBe(1);
    expect(within(card('Interview Invitation')).getByText('Active')).toBeInTheDocument();
  });
});
