import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteTrainerDetailPage from '../../pages/institute/InstituteTrainerDetailPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import type { Trainer, TrainerAssignment, TrainerProfilePayload } from '../../api/instituteApi';
import {
  INST,
  TS,
  field,
  instPath,
  instituteSession,
  makeBatch,
  makeCourse,
  makeTrainer,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/trainers/:membershipId';
const COURSES = [makeCourse(), makeCourse({ id: 'co-2', name: 'Data Analytics' })];
const BATCHES = [makeBatch(), makeBatch({ id: 'ba-2', name: 'DA Evening', courseId: 'co-2' })];
const assignment = (o: Partial<TrainerAssignment>): TrainerAssignment => ({
  assignmentId: 'ta-1',
  organizationId: INST,
  trainerMembershipId: 'mem-tr-1',
  createdAt: TS,
  ...o,
});

function setup(opts: { role?: InstituteRole; trainer?: Trainer } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  let current = opts.trainer ?? makeTrainer();
  let assignments = [assignment({ courseId: 'co-1' }), assignment({ assignmentId: 'ta-2', batchId: 'ba-2' })];
  server.use(
    http.get(`${API}/organizations/:id/courses`, () => ok({ courses: COURSES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: BATCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, async ({ request }) => {
      await rec.record(request);
      return ok({ assignments, pagination: pagination(assignments.length, 1, 100) });
    }),
    http.post(`${API}/organizations/:id/trainers/:membershipId/assignments`, async ({ request }) => {
      const c = await rec.record(request);
      const created = assignment({ assignmentId: 'ta-new', ...(c.body as Partial<TrainerAssignment>) });
      assignments = [...assignments, created];
      return ok({ assignment: created }, 201);
    }),
    http.delete(`${API}/organizations/:id/trainers/:membershipId/assignments/:assignmentId`, async ({ request, params }) => {
      await rec.record(request);
      assignments = assignments.filter((a) => a.assignmentId !== params.assignmentId);
      return ok({});
    }),
    http.get(`${API}/organizations/:id/trainers/:membershipId`, async ({ request }) => {
      await rec.record(request);
      return ok({ trainer: current });
    }),
    http.put(`${API}/organizations/:id/trainers/:membershipId/profile`, async ({ request }) => {
      const c = await rec.record(request);
      const b = c.body as TrainerProfilePayload;
      current = { ...current, profile: { ...(current.profile ?? { status: 'active', updatedAt: TS }), ...b } };
      return ok({ trainer: current });
    })
  );
  const view = renderWithProviders(<InstituteTrainerDetailPage />, { path: instPath('/institute/trainers/mem-tr-1'), route: ROUTE });
  return { ...view, rec };
}

describe('InstituteTrainerDetailPage (M07)', () => {
  it('[TC-FE-INST-093] shows the trainer, the profile form pre-filled and teaching assignments resolved to names', async () => {
    setup();
    await settle();
    expect(page().getByRole('heading', { name: 'Tara Trainer' })).toBeInTheDocument();
    expect(field('Employee Code')).toHaveValue('EMP-7');
    expect(field('Specialization (comma-separated)')).toHaveValue('React, System Design');
    expect(page().getByText('Full Stack Development').previousElementSibling).toHaveTextContent('Course');
    expect(page().getByText('DA Evening').previousElementSibling).toHaveTextContent('Batch');
  });

  it('[TC-FE-INST-094] saves the profile, splitting and trimming the specialization list', async () => {
    const { user, rec } = setup();
    await settle();
    await user.clear(field('Specialization (comma-separated)'));
    await user.type(field('Specialization (comma-separated)'), ' React ,, Node.js ,SQL ');
    await user.clear(field('Designation'));
    await user.type(field('Designation'), 'Lead Trainer');
    await user.click(page().getByRole('button', { name: 'Save Profile' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/trainers/mem-tr-1/profile`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/trainers/mem-tr-1/profile`)[0].body).toEqual({
      employeeCode: 'EMP-7',
      designation: 'Lead Trainer',
      department: 'Engineering',
      specialization: ['React', 'Node.js', 'SQL'],
      bio: 'Ten years of frontend training.',
    });
    expect(await page().findByText('Profile saved.')).toBeInTheDocument();
    expect(field('Specialization (comma-separated)')).toHaveValue('React, Node.js, SQL');
  });

  it('[TC-FE-INST-095] shows a duplicate employee code (409) from the server', async () => {
    const { user } = setup();
    server.use(
      http.put(`${API}/organizations/:id/trainers/:membershipId/profile`, () =>
        fail(409, 'A trainer with this employee code already exists in this organization')
      )
    );
    await settle();
    await user.click(page().getByRole('button', { name: 'Save Profile' }));
    expect(await page().findByRole('alert')).toHaveTextContent('A trainer with this employee code already exists in this organization');
  });

  it('[TC-FE-INST-096] adding a teaching assignment requires a target, offers courses or batches, and sends exactly one id', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Assignment/ }));
    await user.click(page().getByRole('button', { name: 'Add' }));
    expect(page().getByRole('alert')).toHaveTextContent('Select a course');
    await user.click(page().getByRole('radio', { name: 'Batch' }));
    const select = page().getByDisplayValue('Select batch') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.text)).toEqual(['Select batch', 'FSD Jan 2027', 'DA Evening']);
    await user.selectOptions(select, 'ba-1');
    await user.click(page().getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/trainers/mem-tr-1/assignments`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/trainers/mem-tr-1/assignments`)[0].body).toEqual({ batchId: 'ba-1' });
    expect(await page().findByText('FSD Jan 2027')).toBeInTheDocument();
  });

  it('[TC-FE-INST-097] shows a rejected assignment (already assigned) and keeps the form', async () => {
    const { user } = setup();
    server.use(
      http.post(`${API}/organizations/:id/trainers/:membershipId/assignments`, () => fail(409, 'This trainer is already assigned to this course'))
    );
    await settle();
    await user.click(page().getByRole('button', { name: /Add Assignment/ }));
    await user.selectOptions(page().getByDisplayValue('Select course'), 'co-1');
    await user.click(page().getByRole('button', { name: 'Add' }));
    expect(await page().findByRole('alert')).toHaveTextContent('This trainer is already assigned to this course');
    expect(page().getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });

  it('[TC-FE-INST-098] removes a teaching assignment after naming it in the confirmation', async () => {
    const { user, rec } = setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await settle();
    await user.click(page().getAllByRole('button', { name: 'Remove assignment' })[0]);
    expect(confirm).toHaveBeenCalledWith('Remove teaching assignment for "Full Stack Development"?');
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/trainers/mem-tr-1/assignments/ta-1`)).toHaveLength(1));
    await waitFor(() => expect(page().queryByText('Full Stack Development')).not.toBeInTheDocument());
  });

  it('[TC-FE-INST-099] an inactive trainer cannot be given new assignments', async () => {
    setup({ trainer: makeTrainer({ status: 'inactive' }) });
    await settle();
    expect(page().getByText('inactive')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Add Assignment/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-100] a trainer (no members:manage) sees the profile read-only with no save or assignment controls', async () => {
    setup({ role: 'trainer' });
    await settle();
    expect(field('Employee Code')).toBeDisabled();
    expect(field<HTMLTextAreaElement>('Bio')).toBeDisabled();
    expect(page().queryByRole('button', { name: 'Save Profile' })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Add Assignment/ })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Remove assignment' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-101] an assignments failure is reported without hiding the trainer, and Back returns to the trainer list', async () => {
    const { user } = setup();
    server.use(http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, () => fail(500, 'Assignments unavailable')));
    await settle();
    expect(page().getByRole('alert')).toHaveTextContent('Assignments unavailable');
    expect(page().getByRole('heading', { name: 'Tara Trainer' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Back to Trainers/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/institute/trainers`);
  });

  it('[TC-FE-INST-102] a trainer that cannot be found shows the load error', async () => {
    setup();
    server.use(http.get(`${API}/organizations/:id/trainers/:membershipId`, () => fail(404, 'Trainer not found')));
    await settle();
    expect(page().getByText("Couldn't load trainer")).toBeInTheDocument();
    expect(page().getByText('Trainer not found')).toBeInTheDocument();
  });
});
