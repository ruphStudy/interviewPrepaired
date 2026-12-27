/**
 * QA-BL-320 — reloading the interview room mid-interview reopened question 1.
 *
 * Setup hands the fresh start response to the room in router state. Browser history keeps router state across a
 * reload, so a reload after answering question 1 re-used that stale hand-over (question 1, already answered)
 * instead of asking the server for the session; re-answering then hit 409 "An answer is already saved for this
 * question. Reload the interview to continue safely." and every further reload repeated the loop. The full-stack
 * journey is TC-E2E-IND-001; this is the component-level regression.
 *
 * A browser reload re-creates the router from the current history entry (path + state), which is what the
 * second render below does with the entry the first render left behind.
 */
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import { MemoryRouter, Route, Routes, useLocation, type Location } from 'react-router-dom';
import InterviewScreen from '../../pages/InterviewScreen';
import { API, ok, server } from '../../test/fakeBackend';
import { INTERVIEW_ID, instantSpeech, session, startedInterview } from './helpers';

let lastLocation: Location | null = null;
function HistoryEntryProbe() {
  lastLocation = useLocation();
  return null;
}

function renderRoomAt(entry: { pathname: string; state?: unknown }) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/interview/:interviewId" element={<InterviewScreen />} />
      </Routes>
      <HistoryEntryProbe />
    </MemoryRouter>
  );
}

describe('QA-BL-320 interview room after a reload', () => {
  it('[TC-QA5E2-IV-001] the setup hand-over is used once and removed from the history entry, so a reload resumes from the server session', async () => {
    instantSpeech();
    const sessionCalls: string[] = [];
    server.use(
      http.get(`${API}/interview/:id/session`, ({ params }) => {
        sessionCalls.push(String(params.id));
        return ok(session({ totalQuestions: 3, currentQuestionIndex: 1, answeredQuestions: 1, currentQuestion: { questionText: 'Describe idempotent payment endpoints.', expectedPoints: [] } }));
      }),
      http.post(`${API}/interview/:id/client-telemetry`, () => ok({ accepted: 0 }))
    );

    const first = renderRoomAt({ pathname: `/interview/${INTERVIEW_ID}`, state: { interview: startedInterview({ totalQuestions: 3 }) } });
    expect(screen.getByText('Question 1 of 3')).toBeInTheDocument();
    await waitFor(() => expect(lastLocation?.state ?? null).toBeNull());
    // The room keeps the handed-over interview without asking the server.
    expect(screen.getByText('Question 1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'React Interview' })).toBeInTheDocument();
    expect(sessionCalls).toEqual([]);

    // "Reload": a new router built from the entry the room left behind.
    const entry = { pathname: lastLocation!.pathname, state: lastLocation!.state };
    first.unmount();
    renderRoomAt(entry);
    expect(await screen.findByText('Question 2 of 3')).toBeInTheDocument();
    expect(sessionCalls).toEqual([INTERVIEW_ID]);
  });
});
