/**
 * QA-BL-149 — Report "Question Analysis" renders a stray "0" for a question
 * whose recorded duration is 0 (every typed answer: InterviewScreen submits typed
 * answers with duration 0 and the backend stores and returns it).
 * `{question.duration && (...)}` renders the number 0 as text in React.
 * This regression asserts the CORRECT behaviour and fails until fixed.
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import ReportDashboard from '../../pages/ReportDashboard';
import { renderWithProviders } from '../../test/render';
import { API, SESSIONS, ok, server } from '../../test/fakeBackend';
import { INTERVIEW_ID, evaluation, pagination, report } from '../ws2/helpers';

describe('QA-BL-149 report question card with a zero duration', () => {
  it('[TC-FE-RPT-032] a typed answer (duration 0) shows no stray "0" and no duration line in its question card', async () => {
    SESSIONS.INDIVIDUAL_USER();
    const r = report();
    r.questions = [{ questionText: 'Typed answer question', answerText: 'Typed answer text', duration: 0, evaluation: evaluation({ overallScore: 7 }) }];
    server.use(
      http.get(`${API}/interview/report/:id`, () => ok({ report: r })),
      http.get(`${API}/interview/history`, () => ok({ interviews: [], pagination: pagination({ total: 0 }) }))
    );
    const { user } = renderWithProviders(<ReportDashboard />, { path: `/report/${INTERVIEW_ID}`, route: '/report/:interviewId' });
    await user.click(await screen.findByRole('button', { name: 'Question Analysis' }));

    const card = screen.getByText('Typed answer question').closest('.card') as HTMLElement;
    const strayZero = Array.from(card.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent === '0');
    expect(strayZero).toHaveLength(0);
    expect(card.lastChild?.textContent).not.toBe('0');
    expect(within(card).queryByText(/Duration:/)).not.toBeInTheDocument();
  });
});
