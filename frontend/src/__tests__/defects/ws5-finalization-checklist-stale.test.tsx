// QA-BL-169: after "Mark as Reviewed" on the hiring report, the Assessment Finalization checklist is not
// re-read. The backend derives `currentUserReviewed` and `canFinalize` from the review just saved
// (EmployerHiringAssessmentFinalizationService.buildChecklist), but handleSaveReview only updates the review
// summary, so "Your review completed (not yet)" stays and Finalize stays disabled until a full page reload.
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerApplicationDetailPage from '../../pages/employer/EmployerApplicationDetailPage';
import { renderWithProviders } from '../../test/render';
import { API, ok, server, settle, signInAs } from '../ws5/helpers';
import { APP_PATH, APP_ROUTE, appBackend, checklist, reportedInterview, reviewSummary } from '../ws5/appDetailBackend';

describe('QA-BL-169 finalization checklist after review', () => {
  it('[TC-FE-HIRE-094] marking the report as reviewed updates the checklist and enables Finalize without a reload', async () => {
    signInAs('COMPANY_OWNER');
    const { appReplies } = appBackend({ app: { status: 'interview' }, get: reportedInterview() });
    server.use(
      http.post(`${API}/organizations/:o/applications/:a/interview-session/report/reviews`, () => {
        // What the real backend now reports for this reviewer.
        appReplies['interview-session/report/reviews'] = { reviewSummary: reviewSummary(true) };
        appReplies['interview-session/finalization'] = { finalization: null, checklist: checklist({ currentUserReviewed: true, canFinalize: true }) };
        return ok({ reviewSummary: reviewSummary(true) });
      })
    );
    const { user } = renderWithProviders(<EmployerApplicationDetailPage />, { path: APP_PATH, route: APP_ROUTE });
    await settle();
    const finalizationSection = () => screen.getByRole('heading', { level: 3, name: 'Assessment Finalization' }).parentElement as HTMLElement;
    expect(within(finalizationSection()).getByText('Your review completed').parentElement).toHaveTextContent('(not yet)');

    await user.click(screen.getByRole('button', { name: 'Mark as Reviewed' }));
    await settle();

    expect(screen.getByRole('button', { name: 'Update Review' })).toBeInTheDocument();
    expect(within(finalizationSection()).getByText('Your review completed').parentElement).toHaveTextContent('(done)');
    expect(within(finalizationSection()).getByRole('button', { name: 'Finalize Assessment Package' })).toBeEnabled();
  });
});
