// QA-BL-172 — The institute student and trainer DETAIL pages have no
// institute-type guard. For a company organization the data is never fetched
// (fetch is gated on type === 'institute') and the pages show
// "Loading student..." / "Loading trainer..." forever, whereas the list pages
// show "only available for institute organizations".
import { describe, expect, it } from 'vitest';
import InstituteStudentDetailPage from '../../pages/institute/InstituteStudentDetailPage';
import InstituteTrainerDetailPage from '../../pages/institute/InstituteTrainerDetailPage';
import { renderWithProviders } from '../../test/render';
import { COMPANY, SESSIONS } from '../../test/fakeBackend';
import { page, settle, trackNetwork } from '../ws6/helpers';

trackNetwork();

describe('QA-BL-172 institute detail pages opened for a company organization', () => {
  it('[TC-FE-INST-174] the student detail page tells a company owner it is only available for institutes instead of loading forever', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteStudentDetailPage />, {
      path: `/organizations/${COMPANY.id}/institute/students/st-1`,
      route: '/organizations/:organizationId/institute/students/:studentId',
    });
    await settle();
    expect(page().queryByText('Loading student...')).not.toBeInTheDocument();
    expect(page().getByText(/only available for institute organizations/i)).toBeInTheDocument();
  });

  it('[TC-FE-INST-175] the trainer detail page tells a company owner it is only available for institutes instead of loading forever', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteTrainerDetailPage />, {
      path: `/organizations/${COMPANY.id}/institute/trainers/mem-tr-1`,
      route: '/organizations/:organizationId/institute/trainers/:membershipId',
    });
    await settle();
    expect(page().queryByText('Loading trainer...')).not.toBeInTheDocument();
    expect(page().getByText(/only available for institute organizations/i)).toBeInTheDocument();
  });
});
