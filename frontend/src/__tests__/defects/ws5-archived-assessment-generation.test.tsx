// QA-BL-170: in an archived organization the application detail page is declared read-only (banner,
// no status actions, no notes/decisions/collaborator forms), yet the interview assessment chain still offers
// "Generate Assessment Result" (and the later Generate Evidence / Follow-up / Hiring Report buttons), which
// are not gated by canManage. The backend refuses them ("This organization is archived and read-only",
// EmployerHiringAssessmentResultService), so the user is offered an action that can only fail.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import EmployerApplicationDetailPage from '../../pages/employer/EmployerApplicationDetailPage';
import { renderWithProviders } from '../../test/render';
import { ARCHIVED_COMPANY, settle, signInAs } from '../ws5/helpers';
import { APP_PATH, APP_ROUTE, answers, appBackend, blueprint, invitation, rubric, session } from '../ws5/appDetailBackend';

describe('QA-BL-170 archived organization assessment generation', () => {
  it('[TC-FE-HIRE-095] archived organization: no assessment generation controls on an evaluated interview', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    appBackend({
      app: { status: 'interview' },
      get: {
        'interview-blueprint': { blueprint: blueprint() },
        'interview-blueprint/rubric': { rubric: rubric() },
        'interview-invitation': { invitation: invitation({ status: 'accepted' }) },
        'interview-session': { session: session('completed') },
        'interview-session/answers': { session: answers('completed') },
      },
    });
    renderWithProviders(<EmployerApplicationDetailPage />, { path: APP_PATH, route: APP_ROUTE });
    await settle();
    expect(screen.getByText('This organization is archived. This application is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate Assessment Result' })).not.toBeInTheDocument();
  });
});
