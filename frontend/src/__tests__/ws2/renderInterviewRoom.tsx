/** Renders the interview room at /interview/:id with optional router state (as InterviewSetupPage passes it). */
import { render, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LocationProbe from '../../test/LocationProbe';
import InterviewScreen from '../../pages/InterviewScreen';
import { INTERVIEW_ID, type StartedInterview } from './helpers';


export function renderInterviewRoom(
  opts: { interviewId?: string; state?: { interview: StartedInterview & Record<string, unknown> } } = {}
): RenderResult & { user: ReturnType<typeof userEvent.setup> } {
  const id = opts.interviewId ?? INTERVIEW_ID;
  const user = userEvent.setup();
  const result = render(
    <MemoryRouter initialEntries={[{ pathname: `/interview/${id}`, state: opts.state }]}>
      <Routes>
        <Route path="/interview/:interviewId" element={<InterviewScreen />} />
        <Route path="*" element={<div>other page</div>} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>
  );
  return { user, ...result };
}
