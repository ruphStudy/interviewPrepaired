// QA-BL-164 — Public interview invitation: when the assessment-disclosure (consent) request
//   fails, the error is never shown and the page falls through to "Prepare Interview" as if
//   consent were not needed (consentError is rendered only inside the disclosure block, which
//   needs a loaded disclosure). The candidate then hits a server-side consent refusal with no
//   way to reload the disclosure.
// QA-BL-165 — The coding section tells candidates 'Execution is not available yet — your code
//   is saved for review. No fake "Run" button.' while the same section offers a working
//   "Run Tests" button (Sprint 30C); the stale developer copy contradicts the UI.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import EmployerInterviewInvitePage from '../../pages/EmployerInterviewInvitePage';
import type { PublicCodingSessionDetail, PublicEmployerInterviewInvitation } from '../../api/publicEmployerInterviewInvitationApi';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, fail, ok, server } from '../../test/fakeBackend';

const BASE = `${API}/public/employer-interview-invitations/:token`;
const ACCEPTED: PublicEmployerInterviewInvitation = {
  status: 'accepted',
  organization: { name: 'Acme Hiring' },
  job: { title: 'Senior Backend Engineer' },
  interview: { blueprintTitle: 'Backend Loop', estimatedDurationMinutes: 45, totalSections: 3, totalPlannedQuestions: 9 },
  expiresAt: '2027-01-15T10:00:00.000Z',
};

function render(extra: Parameters<typeof server.use>) {
  SESSIONS.GUEST();
  server.use(
    ...extra,
    http.get(BASE, () => ok({ invitation: ACCEPTED })),
    http.get(`${BASE}/session/scenarios`, () => ok({ scenarios: [] })),
    http.get(`${BASE}/session/coding`, () => ok({ configured: false })),
    http.get(`${BASE}/session/proctoring-disclosure`, () => ok({ enabled: false }))
  );
  return renderWithProviders(<EmployerInterviewInvitePage />, {
    path: '/candidate/interview-invite/tok-1',
    route: '/candidate/interview-invite/:token',
  });
}

describe('QA-BL-164 consent disclosure load failure', () => {
  it('[TC-FE-PUB-032] a failed disclosure load is reported and Prepare Interview is not offered without consent', async () => {
    render([
      http.get(`${BASE}/session`, () => ok({ session: null })),
      http.get(`${BASE}/consent`, () => fail(500, 'Disclosure service unavailable')),
    ]);
    expect(await screen.findByRole('heading', { name: 'Invitation accepted' })).toBeInTheDocument();
    expect(await screen.findByText('Disclosure service unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prepare Interview' })).not.toBeInTheDocument();
  });
});

describe('QA-BL-165 coding section copy', () => {
  it('[TC-FE-PUB-033] the coding section does not claim execution is unavailable while offering Run Tests', async () => {
    const coding: PublicCodingSessionDetail = {
      configured: true,
      currentQuestionIndex: 0,
      questions: [
        {
          id: 'cq1',
          title: 'Two Sum',
          description: 'Return indices.',
          difficulty: 'easy',
          supportedLanguages: ['javascript'],
          constraints: [],
          examples: [],
          progress: { index: 0, submittedAttemptCount: 1, maxAttempts: 3 },
          draft: { language: 'javascript', sourceCode: 'function twoSum() {}' },
          submissions: [{ id: 'sub-1', attemptNumber: 1, language: 'javascript', submittedAt: '2026-12-20T10:00:00.000Z' }],
        },
      ],
    };
    render([
      http.get(`${BASE}/session`, () =>
        ok({ session: { sessionId: 's1', status: 'created', interviewPurpose: 'hiring', organizationName: 'Acme Hiring', jobTitle: 'Senior Backend Engineer', blueprintTitle: 'Backend Loop', estimatedDurationMinutes: 45, createdAt: '2026-12-20T10:00:00.000Z' } })
      ),
      http.get(`${BASE}/session/questions`, () => ok({ session: null })),
      http.get(`${BASE}/session/coding`, () => ok(coding)),
    ]);
    expect(await screen.findByRole('button', { name: 'Run Tests' })).toBeInTheDocument();
    expect(screen.queryByText(/Execution is not available yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No fake "Run" button/)).not.toBeInTheDocument();
  });
});
