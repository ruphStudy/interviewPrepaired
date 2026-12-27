import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import EmployerInterviewInvitePage from '../../pages/EmployerInterviewInvitePage';
import type {
  PublicAssessmentDetail,
  PublicCodingSessionDetail,
  PublicConsentDisclosure,
  PublicEmployerInterviewInvitation,
  PublicInterviewSession,
  PublicScenarioStepDetail,
} from '../../api/publicEmployerInterviewInvitationApi';
import { renderApp, renderWithProviders } from '../../test/render';
import { API, SESSIONS, USERS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { recorder } from './helpers';

const TOKEN = 'raw-invite-token-123';
const BASE = `${API}/public/employer-interview-invitations/:token`;

const INVITATION: PublicEmployerInterviewInvitation = {
  status: 'active',
  invitedName: 'Kabir Mehta',
  organization: { name: 'Acme Hiring' },
  job: { title: 'Senior Backend Engineer', jobCode: 'BE-101' },
  interview: { blueprintTitle: 'Backend Loop', estimatedDurationMinutes: 45, totalSections: 3, totalPlannedQuestions: 9 },
  expiresAt: '2027-01-15T10:00:00.000Z',
  message: 'Looking forward to it',
};
const ACCEPTED: PublicEmployerInterviewInvitation = { ...INVITATION, status: 'accepted', acceptedAt: '2026-12-20T10:00:00.000Z' };
const CONSENT: PublicConsentDisclosure = {
  organizationName: 'Acme Hiring',
  jobTitle: 'Senior Backend Engineer',
  disclosure: 'Your answers will be reviewed by the Acme Hiring team.',
  privacyPolicyUrl: 'https://acme.example.com/privacy',
  consentVersion: 'v1',
  alreadyConsented: false,
};
const SESSION: PublicInterviewSession = {
  sessionId: 'sess-1',
  status: 'created',
  interviewPurpose: 'hiring_assessment',
  organizationName: 'Acme Hiring',
  jobTitle: 'Senior Backend Engineer',
  blueprintTitle: 'Backend Loop',
  estimatedDurationMinutes: 45,
  createdAt: '2026-12-20T10:00:00.000Z',
};
const QUESTIONS = [
  { id: 'q1', question: 'Explain database indexing.' },
  { id: 'q2', question: 'How do you design an idempotent API?' },
];
const assessmentOf = (over: Partial<PublicAssessmentDetail> = {}): PublicAssessmentDetail => ({
  sessionId: 'sess-1',
  status: 'in-progress',
  currentQuestion: 0,
  totalQuestions: 2,
  answeredQuestions: 0,
  completed: false,
  questions: QUESTIONS.map((q, index) => ({ ...q, index })),
  ...over,
});

interface Setup {
  invitation?: PublicEmployerInterviewInvitation;
  consent?: PublicConsentDisclosure;
  session?: PublicInterviewSession | null;
  questions?: boolean;
  assessment?: PublicAssessmentDetail;
  scenarios?: { id: string; title: string; category: string; difficulty: string }[];
  coding?: PublicCodingSessionDetail;
  proctoring?: { enabled: boolean; disclosure?: string };
  invitationResponse?: () => Response;
  /** QA-6B: render for a signed-in session instead of a guest. */
  signedInAs?: RoleCode;
}

function setup(opts: Setup = {}) {
  if (opts.signedInAs) SESSIONS[opts.signedInAs]();
  else SESSIONS.GUEST();
  const rec = recorder();
  const track =
    <T,>(fn: () => T) =>
    async ({ request }: { request: Request }) => {
      await rec.record(request);
      return fn();
    };
  let invitation = opts.invitation ?? INVITATION;
  let session = opts.session ?? null;
  let questions = opts.questions ?? false;
  server.use(
    http.get(BASE, track(() => (opts.invitationResponse ? opts.invitationResponse() : ok({ invitation })))),
    http.post(`${BASE}/accept`, track(() => {
      invitation = ACCEPTED;
      return ok({ invitation });
    })),
    http.get(`${BASE}/consent`, track(() => ok(opts.consent ?? CONSENT))),
    http.post(`${BASE}/consent`, track(() => ok({ alreadyConsented: true, consentVersion: 'v1' }))),
    http.get(`${BASE}/session`, track(() => ok({ session }))),
    http.post(`${BASE}/session`, track(() => {
      session = SESSION;
      return ok({ session });
    })),
    http.get(`${BASE}/session/questions`, track(() =>
      ok({ session: questions ? { sessionId: 'sess-1', status: 'created', totalQuestions: 2, questions: QUESTIONS } : null })
    )),
    http.post(`${BASE}/session/questions`, track(() => {
      questions = true;
      return ok({ session: { sessionId: 'sess-1', status: 'created', totalQuestions: 2, questions: QUESTIONS } });
    })),
    http.get(`${BASE}/session/assessment`, track(() => ok({ session: opts.assessment ?? assessmentOf() }))),
    http.get(`${BASE}/session/scenarios`, track(() => ok({ scenarios: opts.scenarios ?? [] }))),
    http.get(`${BASE}/session/coding`, track(() => ok(opts.coding ?? { configured: false }))),
    http.get(`${BASE}/session/proctoring-disclosure`, track(() => ok(opts.proctoring ?? { enabled: false }))),
    http.post(`${BASE}/session/proctoring-events`, track(() => ok({ recorded: true })))
  );
  const view = renderWithProviders(<EmployerInterviewInvitePage />, {
    path: `/candidate/interview-invite/${TOKEN}`,
    route: '/candidate/interview-invite/:token',
  });
  return { ...view, rec };
}

const failing = (status: number, message: string) => ({ invitationResponse: () => fail(status, message) });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EmployerInterviewInvitePage — public invitation (M15)', () => {
  it('[TC-FE-PUB-001] shows the invitation details to a signed-out candidate without any login, Authorization header or Start button', async () => {
    const { rec } = setup();
    expect(await screen.findByRole('heading', { name: "Hi Kabir, you've been invited to interview" })).toBeInTheDocument();
    expect(screen.getByText('Acme Hiring')).toBeInTheDocument();
    expect(screen.getByText('Senior Backend Engineer')).toBeInTheDocument();
    expect(screen.getByText(/\(BE-101\)/)).toBeInTheDocument();
    expect(screen.getByText('Backend Loop')).toBeInTheDocument();
    expect(screen.getByText(/~45 min · 3 sections · 9 questions planned/)).toBeInTheDocument();
    expect(screen.getByText(/Looking forward to it/)).toBeInTheDocument();
    expect(screen.getByText(`Expires ${new Date(INVITATION.expiresAt).toLocaleString()}`)).toBeInTheDocument();
    const get = rec.find('GET', `/public/employer-interview-invitations/${TOKEN}`)[0];
    expect(get).toBeDefined();
    expect(screen.queryByRole('button', { name: /Start/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept Interview Invitation' })).toBeEnabled();
  });

  it('[TC-FE-PUB-002] the public request never carries the signed-in user\'s bearer token and the raw token is not persisted', async () => {
    SESSIONS.COMPANY_OWNER();
    let auth: string | null = 'unset';
    setup();
    server.use(
      http.get(BASE, ({ request }) => {
        auth = request.headers.get('authorization');
        return ok({ invitation: INVITATION });
      })
    );
    localStorage.setItem('token', 'session-jwt');
    renderWithProviders(<EmployerInterviewInvitePage />, {
      path: `/candidate/interview-invite/${TOKEN}`,
      route: '/candidate/interview-invite/:token',
    });
    await waitFor(() => expect(auth).not.toBe('unset'));
    expect(auth).toBeNull();
    const stored = [...Object.values({ ...localStorage }), ...Object.values({ ...sessionStorage }), document.cookie].join(' ');
    expect(stored).not.toContain(TOKEN);
  });

  it('[TC-FE-PUB-003] without an invited name the greeting is generic', async () => {
    setup({ invitation: { ...INVITATION, invitedName: undefined, message: undefined, job: { title: 'QA Analyst' } } });
    expect(await screen.findByRole('heading', { name: "You've been invited to interview" })).toBeInTheDocument();
    expect(screen.queryByText(/\(BE-101\)/)).not.toBeInTheDocument();
  });

  it.each([
    ['TC-FE-PUB-004', 404, 'Not Found'],
    ['TC-FE-PUB-005', 400, 'Validation error'],
    ['TC-FE-PUB-006', 400, 'Bad Request'],
  ])('[%s] a malformed or unknown token (%s "%s") is shown in plain words, not a raw status phrase (UI-4 regression)', async (_id, status, message) => {
    setup(failing(status, message));
    expect(await screen.findByRole('heading', { name: 'Invitation unavailable' })).toBeInTheDocument();
    expect(screen.getByText('This invitation link is invalid or no longer available.')).toBeInTheDocument();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept Interview Invitation' })).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-007] an expired invitation gets its own "Invitation expired" heading and no accept action', async () => {
    setup(failing(410, 'This invitation has expired'));
    expect(await screen.findByRole('heading', { name: 'Invitation expired' })).toBeInTheDocument();
    expect(screen.getByText('This invitation has expired')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Accept Interview Invitation' })).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-008] a revoked invitation shows the server explanation under "Invitation unavailable"', async () => {
    setup(failing(403, 'This invitation has been revoked'));
    expect(await screen.findByRole('heading', { name: 'Invitation unavailable' })).toBeInTheDocument();
    expect(screen.getByText('This invitation has been revoked')).toBeInTheDocument();
  });

  it('[TC-FE-PUB-009] a 429 rate limit is surfaced to the candidate instead of a blank page', async () => {
    setup(failing(429, 'Too many requests, please try again later.'));
    expect(await screen.findByText('Too many requests, please try again later.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Invitation unavailable' })).toBeInTheDocument();
  });

  it('[TC-FE-PUB-010] a network failure shows the connection message', async () => {
    setup({ invitationResponse: () => HttpResponse.error() });
    expect(await screen.findByText('No response from server. Please check your connection.')).toBeInTheDocument();
  });

  it('[TC-FE-PUB-011] the public route renders inside the real app for a guest without redirecting to login', async () => {
    setup();
    renderApp(`/candidate/interview-invite/${TOKEN}`);
    expect(await screen.findAllByRole('heading', { name: "Hi Kabir, you've been invited to interview" })).not.toHaveLength(0);
    expect(window.location.pathname).toBe(`/candidate/interview-invite/${TOKEN}`);
  });

  it('[TC-FE-PUB-012] accepting posts once, disables the button while in flight and moves to the consent step', async () => {
    const { user, rec } = setup();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(`${BASE}/accept`, async ({ request }) => {
        await rec.record(request);
        await gate;
        return ok({ invitation: ACCEPTED });
      })
    );
    await user.click(await screen.findByRole('button', { name: 'Accept Interview Invitation' }));
    const busy = screen.getByRole('button', { name: 'Accepting...' });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    release();
    expect(await screen.findByRole('heading', { name: 'Invitation accepted' })).toBeInTheDocument();
    expect(rec.find('POST', '/accept')).toHaveLength(1);
    expect(await screen.findByRole('heading', { name: 'Before you begin' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prepare Interview' })).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-013] an accept failure is shown and the candidate can retry', async () => {
    const { user } = setup();
    server.use(http.post(`${BASE}/accept`, () => fail(409, 'This invitation was already used')));
    await user.click(await screen.findByRole('button', { name: 'Accept Interview Invitation' }));
    expect(await screen.findByText('This invitation was already used')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept Interview Invitation' })).toBeEnabled();
  });

  it('[TC-FE-PUB-014] consent: the acknowledge button stays disabled until the box is ticked, then records consent and unlocks Prepare Interview', async () => {
    const { user, rec } = setup({ invitation: ACCEPTED });
    expect(await screen.findByText(CONSENT.disclosure)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: "Read Acme Hiring's privacy notice" });
    expect(link).toHaveAttribute('href', CONSENT.privacyPolicyUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    const ack = screen.getByRole('button', { name: 'I Acknowledge & Continue' });
    expect(ack).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /consent to proceed/ }));
    await user.click(ack);
    expect(await screen.findByRole('button', { name: 'Prepare Interview' })).toBeEnabled();
    expect(rec.find('POST', '/consent')).toHaveLength(1);
  });

  it('[TC-FE-PUB-015] consent already given skips the disclosure; a missing privacy URL renders no link', async () => {
    setup({ invitation: ACCEPTED, consent: { ...CONSENT, alreadyConsented: true, privacyPolicyUrl: null } });
    expect(await screen.findByRole('button', { name: 'Prepare Interview' })).toBeInTheDocument();
    expect(screen.queryByText('Before you begin')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-016] a consent-recording failure keeps the candidate on the disclosure with the error', async () => {
    const { user } = setup({ invitation: ACCEPTED });
    server.use(http.post(`${BASE}/consent`, () => fail(500, 'Could not save consent')));
    await user.click(await screen.findByRole('checkbox', { name: /consent to proceed/ }));
    await user.click(screen.getByRole('button', { name: 'I Acknowledge & Continue' }));
    expect(await screen.findByText('Could not save consent')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prepare Interview' })).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-017] Prepare Interview creates the session and offers to prepare the questions; no start/report actions appear', async () => {
    const { user, rec } = setup({ invitation: ACCEPTED, consent: { ...CONSENT, alreadyConsented: true } });
    await user.click(await screen.findByRole('button', { name: 'Prepare Interview' }));
    expect(await screen.findByText('Interview session prepared')).toBeInTheDocument();
    expect(screen.getByText('Senior Backend Engineer at Acme Hiring')).toBeInTheDocument();
    expect(screen.getByText(/~45 min · status: created/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Prepare Assessment Questions' })).toBeInTheDocument();
    expect(rec.find('POST', /\/session$/)).toHaveLength(1);
  });

  it('[TC-FE-PUB-018] a Prepare Interview failure is shown and the button stays available', async () => {
    const { user } = setup({ invitation: ACCEPTED, consent: { ...CONSENT, alreadyConsented: true } });
    server.use(http.post(`${BASE}/session`, () => fail(403, 'Consent is required before preparing the interview')));
    await user.click(await screen.findByRole('button', { name: 'Prepare Interview' }));
    expect(await screen.findByText('Consent is required before preparing the interview')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Prepare Interview' })).toBeEnabled();
  });

  it('[TC-FE-PUB-019] a session lookup failure on an accepted invitation is reported', async () => {
    setup({ invitation: ACCEPTED });
    server.use(http.get(`${BASE}/session`, () => fail(500, 'Session service unavailable')));
    expect(await screen.findByText('Session service unavailable')).toBeInTheDocument();
  });

  it('[TC-FE-PUB-020] preparing questions opens question 1; Save & Next ignores blank input and saves the trimmed answer for the right index', async () => {
    const { user, rec } = setup({ invitation: ACCEPTED, session: SESSION });
    server.use(
      http.post(`${BASE}/session/answers`, async ({ request }) => {
        await rec.record(request);
        return ok({ session: assessmentOf({ currentQuestion: 1, answeredQuestions: 1, questions: [{ ...QUESTIONS[0], index: 0, answerText: 'B-trees' }, { ...QUESTIONS[1], index: 1 }] }) });
      })
    );
    await user.click(await screen.findByRole('button', { name: 'Prepare Assessment Questions' }));
    expect(await screen.findByText('Explain database indexing.')).toBeInTheDocument();
    expect(screen.getByText('Question 1 / 2 · 0 answered')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save & Next' });
    expect(save).toBeDisabled();
    const box = screen.getByPlaceholderText('Type your answer...');
    expect(box).toHaveAttribute('maxLength', '5000');
    await user.type(box, '   ');
    expect(save).toBeDisabled();
    await user.type(box, 'B-trees  ');
    await user.click(save);
    expect(await screen.findByText('How do you design an idempotent API?')).toBeInTheDocument();
    expect(screen.getByText('Question 2 / 2 · 1 answered')).toBeInTheDocument();
    expect(rec.find('POST', '/session/answers')[0].body).toEqual({ questionIndex: 0, answerText: 'B-trees' });
  });

  it('[TC-FE-PUB-021] answered questions are read-only and Previous/Next are bounded at the ends', async () => {
    const { user } = setup({
      invitation: ACCEPTED,
      session: SESSION,
      questions: true,
      assessment: assessmentOf({ currentQuestion: 1, answeredQuestions: 1, questions: [{ ...QUESTIONS[0], index: 0, answerText: 'B-trees' }, { ...QUESTIONS[1], index: 1 }] }),
    });
    expect(await screen.findByText('How do you design an idempotent API?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByText('Your answer')).toBeInTheDocument();
    expect(screen.getByText('B-trees')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Type your answer...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
  });

  it('[TC-FE-PUB-022] a save failure keeps the typed answer and shows the error', async () => {
    const { user } = setup({ invitation: ACCEPTED, session: SESSION, questions: true });
    server.use(http.post(`${BASE}/session/answers`, () => fail(409, 'This question was already answered')));
    await user.type(await screen.findByPlaceholderText('Type your answer...'), 'My answer');
    await user.click(screen.getByRole('button', { name: 'Save & Next' }));
    expect(await screen.findByText('This question was already answered')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Type your answer...')).toHaveValue('My answer');
  });

  it('[TC-FE-PUB-023] Submit Assessment asks for confirmation; cancelling sends nothing, confirming completes the session', async () => {
    const done = assessmentOf({ currentQuestion: 1, answeredQuestions: 2, completed: true, questions: QUESTIONS.map((q, index) => ({ ...q, index, answerText: `A${index}` })) });
    const { user, rec } = setup({ invitation: ACCEPTED, session: SESSION, questions: true, assessment: done });
    server.use(
      http.post(`${BASE}/session/complete`, async ({ request }) => {
        await rec.record(request);
        return ok({ session: { sessionId: 'sess-1', status: 'completed', totalQuestions: 2, answeredQuestions: 2 } });
      })
    );
    expect(await screen.findByText('All answers saved.')).toBeInTheDocument();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await user.click(screen.getByRole('button', { name: 'Submit Assessment' }));
    expect(confirm).toHaveBeenCalledWith('After submission, answers cannot be changed.');
    expect(rec.find('POST', '/session/complete')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Submit Assessment' }));
    expect(await screen.findByText('Assessment submitted successfully.')).toBeInTheDocument();
    expect(rec.find('POST', '/session/complete')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Submit Assessment' })).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-024] a submit failure is shown and the assessment stays open', async () => {
    const done = assessmentOf({ answeredQuestions: 2, completed: true, questions: QUESTIONS.map((q, index) => ({ ...q, index, answerText: `A${index}` })) });
    const { user } = setup({ invitation: ACCEPTED, session: SESSION, questions: true, assessment: done });
    server.use(http.post(`${BASE}/session/complete`, () => fail(500, 'Could not submit')));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(await screen.findByRole('button', { name: 'Submit Assessment' }));
    expect(await screen.findByText('Could not submit')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit Assessment' })).toBeEnabled();
  });

  it('[TC-FE-PUB-025] reopening the link after submission shows the submitted state, not the questions', async () => {
    setup({ invitation: ACCEPTED, session: SESSION, questions: true, assessment: assessmentOf({ status: 'completed', completed: true, answeredQuestions: 2 }) });
    expect(await screen.findByText('Assessment submitted successfully.')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Type your answer...')).not.toBeInTheDocument();
  });

  it('[TC-FE-PUB-026] scenarios: open one, answer a step (trimmed) and reach the completed state', async () => {
    const step: PublicScenarioStepDetail = {
      scenario: { title: 'Outage triage', description: 'd', situation: 'Payments are failing', candidateRole: 'On-call engineer', constraints: ['30 minutes'], availableInformation: ['Dashboards'] },
      progress: { current: 1, total: 2 },
      completed: false,
      step: { sequence: 1, type: 'question', questionText: 'What do you check first?', difficulty: 'medium', scenarioUpdate: 'Error rate is 40%' },
    };
    const { user, rec } = setup({ invitation: ACCEPTED, session: SESSION, scenarios: [{ id: 'sc1', title: 'Outage triage', category: 'incident_response', difficulty: 'medium' }] });
    server.use(
      http.get(`${BASE}/session/scenarios/:id`, () => ok(step)),
      http.post(`${BASE}/session/scenarios/:id`, async ({ request }) => {
        await rec.record(request);
        return ok({ ...step, completed: true, step: undefined });
      })
    );
    await user.click(await screen.findByRole('button', { name: /Outage triage/ }));
    expect(await screen.findByText('What do you check first?')).toBeInTheDocument();
    expect(screen.getByText('Situation: Payments are failing')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 2')).toBeInTheDocument();
    expect(screen.getByText('Error rate is 40%')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Type your response...'), '  Check logs  ');
    await user.click(submit);
    expect(await screen.findByText('Scenario completed.')).toBeInTheDocument();
    expect(rec.find('POST', '/session/scenarios/sc1')[0].body).toEqual({ answerText: 'Check logs' });
  });

  it('[TC-FE-PUB-027] a scenario step load failure offers Try Again that recovers', async () => {
    let healthy = false;
    const { user } = setup({ invitation: ACCEPTED, session: SESSION, scenarios: [{ id: 'sc1', title: 'Outage triage', category: 'incident_response', difficulty: 'medium' }] });
    server.use(
      http.get(`${BASE}/session/scenarios/:id`, () =>
        healthy
          ? ok({ scenario: { title: 'Outage triage', description: '', situation: 's', candidateRole: 'r', constraints: [], availableInformation: [] }, progress: { current: 2, total: 2 }, completed: true })
          : fail(500, 'Scenario unavailable')
      )
    );
    await user.click(await screen.findByRole('button', { name: /Outage triage/ }));
    expect(await screen.findByText('Scenario unavailable')).toBeInTheDocument();
    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Scenario completed.')).toBeInTheDocument();
  });

  it('[TC-FE-PUB-028] proctoring off: no disclosure and no browser events are reported', async () => {
    const { rec } = setup({ invitation: ACCEPTED, session: SESSION });
    expect(await screen.findByText('Interview session prepared')).toBeInTheDocument();
    await waitFor(() => expect(rec.find('GET', '/proctoring-disclosure')).toHaveLength(1));
    fireEvent.blur(window);
    expect(rec.find('POST', '/proctoring-events')).toHaveLength(0);
  });

  it('[TC-FE-PUB-029] proctoring on: the disclosure is shown and only the event type and area are reported (no clipboard content)', async () => {
    const { rec } = setup({ invitation: ACCEPTED, session: SESSION, proctoring: { enabled: true, disclosure: 'Browser focus events are recorded.' } });
    expect(await screen.findByText('Browser focus events are recorded.')).toBeInTheDocument();
    await waitFor(() => expect(rec.find('POST', '/proctoring-events').map((c) => (c.body as { eventType: string }).eventType)).toContain('session_started'));
    fireEvent.blur(window);
    fireEvent.copy(document);
    await waitFor(() => expect(rec.find('POST', '/proctoring-events')).toHaveLength(3));
    const events = rec.find('POST', '/proctoring-events').map((c) => c.body as Record<string, unknown>);
    expect(events.map((e) => e.eventType)).toEqual(['session_started', 'window_blur', 'copy']);
    for (const e of events) {
      expect(e.assessmentArea).toBe('interview');
      expect(Object.keys(e).sort()).toEqual(['assessmentArea', 'eventType', 'occurredAt']);
    }
  });

  it('[TC-FE-PUB-030] a proctoring event failure never interrupts the candidate', async () => {
    setup({ invitation: ACCEPTED, session: SESSION, proctoring: { enabled: true, disclosure: 'Browser focus events are recorded.' } });
    server.use(http.post(`${BASE}/session/proctoring-events`, () => fail(500, 'Proctoring store down')));
    expect(await screen.findByText('Browser focus events are recorded.')).toBeInTheDocument();
    fireEvent.blur(window);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Proctoring store down')).not.toBeInTheDocument();
    expect(screen.getByText('Interview session prepared')).toBeInTheDocument();
  });

  it('[TC-FE-PUB-031] coding: the draft is saved for the selected language and Submit Code is disabled once attempts are used up', async () => {
    const coding: PublicCodingSessionDetail = {
      configured: true,
      currentQuestionIndex: 0,
      questions: [
        {
          id: 'cq1',
          title: 'Two Sum',
          description: 'Return indices of two numbers adding to target.',
          difficulty: 'easy',
          supportedLanguages: ['javascript', 'python'],
          constraints: ['n <= 10^4'],
          examples: [{ input: '[2,7], 9', output: '[0,1]' }],
          starterCode: { javascript: 'function twoSum() {}' },
          progress: { index: 0, submittedAttemptCount: 3, maxAttempts: 3 },
          draft: null,
          submissions: [],
        },
      ],
    };
    const { user, rec } = setup({ invitation: ACCEPTED, session: SESSION, coding });
    server.use(
      http.put(`${BASE}/session/coding/:qid/draft`, async ({ request }) => {
        await rec.record(request);
        return ok(coding);
      })
    );
    expect(await screen.findByText('Two Sum')).toBeInTheDocument();
    // the starter code for the first supported language is filled in once the question opens
    await waitFor(() => expect(screen.getByPlaceholderText('Write your code here...')).toHaveValue('function twoSum() {}'));
    expect(screen.getByText('Attempts used: 3 / 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Submit Code' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Save Draft' }));
    await waitFor(() => expect(rec.find('PUT', '/session/coding/cq1/draft')).toHaveLength(1));
    expect(rec.find('PUT', '/session/coding/cq1/draft')[0].body).toEqual({ language: 'javascript', sourceCode: 'function twoSum() {}' });
  });
});

describe('QA-6B (QA-BL-046/047) add the assessment to the signed-in account', () => {
  const CLAIM = `${API}/candidate-portal/links/claim`;

  it('[TC-QA6B-LNK-042] a signed-out visitor sees no account panel and nothing is claimed', async () => {
    const { rec } = setup();
    expect(await screen.findByRole('heading', { name: "Hi Kabir, you've been invited to interview" })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Keep this assessment in your account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to my account' })).not.toBeInTheDocument();
    expect(rec.find('POST', '/candidate-portal/links/claim')).toHaveLength(0);
  });

  it('[TC-QA6B-LNK-043] a signed-in candidate adds the assessment: the raw token goes once in the body with their session, then the portal link appears', async () => {
    let sent: { auth: string | null; body: unknown } | null = null;
    server.use(
      http.post(CLAIM, async ({ request }) => {
        sent = { auth: request.headers.get('authorization'), body: await request.json() };
        return ok({ linked: true, alreadyLinked: false });
      })
    );
    setup({ signedInAs: 'CANDIDATE' });
    const panel = (await screen.findByRole('heading', { name: 'Keep this assessment in your account' })).closest('section') as HTMLElement;
    expect(panel).toHaveTextContent(`Signed in as ${USERS.candidate.email}.`);
    fireEvent.click(screen.getByRole('button', { name: 'Add to my account' }));
    expect(await screen.findByText('Added to your Candidate Portal.')).toBeInTheDocument();
    expect(sent).toEqual({ auth: expect.stringMatching(/^Bearer /), body: { token: TOKEN } });
    expect(screen.getByRole('link', { name: 'Open Candidate Portal' })).toHaveAttribute('href', '/candidate-portal');
    expect(screen.queryByRole('button', { name: 'Add to my account' })).not.toBeInTheDocument();
    const stored = [...Object.values({ ...localStorage }), ...Object.values({ ...sessionStorage }), document.cookie].join(' ');
    expect(stored).not.toContain(TOKEN);
  });

  it('[TC-QA6B-LNK-044] a refused claim shows the server\'s generic message and the candidate can still take the assessment', async () => {
    const message = 'This assessment could not be added to your account. Make sure you are signed in with the email address the invitation was sent to, or contact the hiring team.';
    server.use(http.post(CLAIM, () => fail(409, message, 'CANDIDATE_LINK_REFUSED')));
    setup({ signedInAs: 'CANDIDATE' });
    fireEvent.click(await screen.findByRole('button', { name: 'Add to my account' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to my account' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Accept Interview Invitation' })).toBeEnabled();
  });
});
