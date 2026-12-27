// QA-BL-159 — A trainer profile field cannot be cleared from the trainer
// detail page. handleSave sends blank fields as undefined (omitted from the
// JSON), so the backend's merge keeps the old value; clearing every field
// sends {} and is rejected with "At least one field is required". The backend
// (InstituteTrainerService.updateTrainerProfile) clears a field sent as '' or [].
import { describe, expect, it } from 'vitest';
import { http } from 'msw';
import InstituteTrainerDetailPage from '../../pages/institute/InstituteTrainerDetailPage';
import { renderWithProviders } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import type { Trainer, TrainerProfilePayload } from '../../api/instituteApi';
import { INST, field, instPath, instituteSession, makeTrainer, page, pagination, recorder, settle, trackNetwork } from '../ws6/helpers';

trackNetwork();

function setup() {
  instituteSession('owner');
  const rec = recorder();
  let current: Trainer = makeTrainer();
  server.use(
    http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [], pagination: pagination(0, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [], pagination: pagination(0, 1, 100) })),
    http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, () => ok({ assignments: [], pagination: pagination(0, 1, 100) })),
    http.get(`${API}/organizations/:id/trainers/:membershipId`, () => ok({ trainer: current })),
    http.put(`${API}/organizations/:id/trainers/:membershipId/profile`, async ({ request }) => {
      const c = await rec.record(request);
      const b = (c.body ?? {}) as TrainerProfilePayload;
      if (Object.keys(b).length === 0) return fail(400, 'At least one field is required');
      // Mirrors the backend: '' / [] clear a field, omitted fields keep their value.
      const profile = { ...(current.profile ?? { status: 'active' as const, updatedAt: '' }), ...b };
      current = { ...current, profile };
      return ok({ trainer: current });
    })
  );
  const view = renderWithProviders(<InstituteTrainerDetailPage />, {
    path: instPath('/institute/trainers/mem-tr-1'),
    route: '/organizations/:organizationId/institute/trainers/:membershipId',
  });
  return { ...view, rec };
}

describe('QA-BL-159 clearing trainer profile fields', () => {
  it('[TC-FE-INST-172] clearing Designation sends it as an empty value so the stored designation is removed', async () => {
    const { user, rec } = setup();
    await settle();
    expect(field('Designation')).toHaveValue('Senior Trainer');
    await user.clear(field('Designation'));
    await user.click(page().getByRole('button', { name: 'Save Profile' }));
    await settle();
    const put = rec.find('PUT', `/organizations/${INST}/trainers/mem-tr-1/profile`).at(-1);
    expect(put?.body).toHaveProperty('designation', '');
    expect(field('Designation')).toHaveValue('');
  });

  it('[TC-FE-INST-173] clearing every profile field is saved (not rejected as an empty update)', async () => {
    const { user, rec } = setup();
    await settle();
    for (const label of ['Employee Code', 'Designation', 'Department', 'Specialization (comma-separated)', 'Bio']) {
      await user.clear(field<HTMLInputElement | HTMLTextAreaElement>(label));
    }
    await user.click(page().getByRole('button', { name: 'Save Profile' }));
    await settle();
    const put = rec.find('PUT', `/organizations/${INST}/trainers/mem-tr-1/profile`).at(-1);
    expect(put?.body).toEqual({ employeeCode: '', designation: '', department: '', specialization: [], bio: '' });
    expect(page().queryByText('At least one field is required')).not.toBeInTheDocument();
  });
});
