// QA-BL-175 — The students list deactivation confirmation has a doubled
// question mark: `Deactivate ${first} ${last || ''}?`.trim() + '?' produces
// "Deactivate Asha Student??" (and "Deactivate Kiran ??" without a last name).
// The student detail page already shows "Deactivate Asha Student?".
import { describe, expect, it, vi } from 'vitest';
import { within } from '@testing-library/react';
import { http } from 'msw';
import InstituteStudentsPage from '../../pages/institute/InstituteStudentsPage';
import { renderWithProviders } from '../../test/render';
import { API, ok, server } from '../../test/fakeBackend';
import { instPath, instituteSession, makeStudent, page, pagination, settle, trackNetwork } from '../ws6/helpers';

trackNetwork();

describe('QA-BL-175 deactivate confirmation wording', () => {
  it('[TC-FE-INST-180] the confirmation reads "Deactivate <full name>?" with a single question mark', async () => {
    instituteSession('owner');
    const students = [makeStudent(), makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: undefined })];
    server.use(
      http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/students`, () => ok({ students, pagination: pagination(2) }))
    );
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user } = renderWithProviders(<InstituteStudentsPage />, {
      path: instPath('/institute/students'),
      route: '/organizations/:organizationId/institute/students',
    });
    await settle();
    const rowOf = (text: string) => within(page().getByText(text).closest('tr') as HTMLElement);
    await user.click(rowOf('Asha Student').getByRole('button', { name: 'Deactivate student' }));
    expect(confirm).toHaveBeenLastCalledWith('Deactivate Asha Student?');
    await user.click(rowOf('Kiran').getByRole('button', { name: 'Deactivate student' }));
    expect(confirm).toHaveBeenLastCalledWith('Deactivate Kiran?');
  });
});
