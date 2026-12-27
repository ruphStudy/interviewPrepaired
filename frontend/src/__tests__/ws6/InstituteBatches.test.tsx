import { describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteBatchesPage from '../../pages/institute/InstituteBatchesPage';
import { renderWithProviders } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteBatch } from '../../api/instituteApi';
import {
  INST,
  field,
  instPath,
  instituteSession,
  makeBatch,
  makeBranch,
  makeCourse,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/batches';
const COURSES = [makeCourse({ branchId: 'br-1' }), makeCourse({ id: 'co-2', name: 'Data Analytics' })];
const BRANCHES = [makeBranch(), makeBranch({ id: 'br-2', name: 'Nagpur Centre' })];

function setup(opts: { role?: InstituteRole; batches?: InstituteBatch[]; coursesFail?: boolean } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  const rows = opts.batches ?? [
    makeBatch({ branchId: 'br-1', startDate: '2027-01-10T00:00:00.000Z', endDate: '2027-07-10T00:00:00.000Z' }),
    makeBatch({ id: 'ba-2', name: 'DA Evening', courseId: 'co-2', code: undefined, academicYear: undefined, capacity: undefined, status: 'inactive' }),
  ];
  server.use(
    http.get(`${API}/organizations/:id/courses`, () =>
      opts.coursesFail ? fail(500, 'courses down') : ok({ courses: COURSES, pagination: pagination(2, 1, 100) })
    ),
    http.get(`${API}/organizations/:id/branches`, () => ok({ branches: BRANCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, async ({ request }) => {
      await rec.record(request);
      return ok({ batches: rows, pagination: pagination(rows.length) });
    }),
    http.post(`${API}/organizations/:id/batches`, async ({ request }) => {
      await rec.record(request);
      return ok({ batch: makeBatch({ id: 'ba-new' }) }, 201);
    }),
    http.put(`${API}/organizations/:id/batches/:batchId`, async ({ request }) => {
      await rec.record(request);
      return ok({ batch: makeBatch() });
    }),
    http.delete(`${API}/organizations/:id/batches/:batchId`, async ({ request }) => {
      await rec.record(request);
      return ok({});
    })
  );
  const view = renderWithProviders(<InstituteBatchesPage />, { path: instPath('/institute/batches'), route: ROUTE });
  return { ...view, rec, batchCalls: () => rec.find('GET', `/organizations/${INST}/batches`) };
}

describe('InstituteBatchesPage (M07)', () => {
  it('[TC-FE-INST-030] lists batches with course · branch, academic year, date range and capacity', async () => {
    setup();
    await settle();
    const row = page().getByText('FSD Jan 2027').closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('Full Stack Development · Pune Campus');
    expect(row).toHaveTextContent('2026-27');
    expect(row).toHaveTextContent(new Date('2027-01-10T00:00:00.000Z').toLocaleDateString());
    expect(row).toHaveTextContent('40');
    const other = page().getByText('DA Evening').closest('tr') as HTMLElement;
    expect(other).toHaveTextContent('Data Analytics');
    expect(other).toHaveTextContent('— – —');
    expect(other).toHaveTextContent('inactive');
  });

  it('[TC-FE-INST-031] filters by course, branch and status together', async () => {
    const { user, batchCalls } = setup();
    await settle();
    await user.selectOptions(page().getByDisplayValue('All courses'), 'co-2');
    await user.selectOptions(page().getByDisplayValue('All branches'), 'br-2');
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'inactive');
    await waitFor(() =>
      expect(batchCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', courseId: 'co-2', branchId: 'br-2', status: 'inactive' })
    );
  });

  it('[TC-FE-INST-032] requires a name, then a course, before creating a batch', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Batch/ }));
    await user.click(page().getByRole('button', { name: 'Create Batch' }));
    expect(page().getByRole('alert')).toHaveTextContent('Name is required');
    await user.type(field('Name'), 'FSD Mar 2027');
    await user.click(page().getByRole('button', { name: 'Create Batch' }));
    expect(page().getByRole('alert')).toHaveTextContent('Course is required');
    expect(rec.find('POST', `/organizations/${INST}/batches`)).toHaveLength(0);
  });

  it("[TC-FE-INST-033] choosing a course that has a branch fills and locks the branch to the course's branch", async () => {
    const { user } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Batch/ }));
    await user.selectOptions(field<HTMLSelectElement>('Course'), 'co-1');
    const branch = field<HTMLSelectElement>('Branch (set by course)');
    expect(branch).toHaveValue('br-1');
    expect(branch).toBeDisabled();
    await user.selectOptions(field<HTMLSelectElement>('Course'), 'co-2');
    expect(field<HTMLSelectElement>('Branch (optional)')).toBeEnabled();
  });

  it('[TC-FE-INST-034] creates a batch with dates and capacity; blank optional fields are sent as null', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Batch/ }));
    await user.type(field('Name'), 'FSD Mar 2027');
    await user.selectOptions(field<HTMLSelectElement>('Course'), 'co-2');
    await user.type(field('Start Date (optional)'), '2027-03-01');
    await user.type(field('End Date (optional)'), '2027-09-01');
    await user.type(field('Capacity (optional)'), '30');
    await user.click(page().getByRole('button', { name: 'Create Batch' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/batches`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/batches`)[0].body).toMatchObject({
      name: 'FSD Mar 2027',
      courseId: 'co-2',
      branchId: null,
      academicYear: null,
      startDate: '2027-03-01',
      endDate: '2027-09-01',
      capacity: 30,
    });
  });

  it('[TC-FE-INST-035] edit pre-fills dates as yyyy-mm-dd and saves with PUT (course not re-required)', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getAllByRole('button', { name: 'Edit batch' })[0]);
    expect(field('Start Date (optional)')).toHaveValue('2027-01-10');
    expect(field('End Date (optional)')).toHaveValue('2027-07-10');
    expect(field('Capacity (optional)')).toHaveValue(40);
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/batches/ba-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/batches/ba-1`)[0].body).toMatchObject({ courseId: 'co-1', capacity: 40 });
  });

  it('[TC-FE-INST-036] shows a backend date-range rejection inside the form', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/batches`, () => fail(400, 'endDate must be after startDate')));
    await settle();
    await user.click(page().getByRole('button', { name: /Add Batch/ }));
    await user.type(field('Name'), 'Backwards');
    await user.selectOptions(field<HTMLSelectElement>('Course'), 'co-2');
    await user.type(field('Start Date (optional)'), '2027-09-01');
    await user.type(field('End Date (optional)'), '2027-03-01');
    await user.click(page().getByRole('button', { name: 'Create Batch' }));
    expect(await page().findByRole('alert')).toHaveTextContent('endDate must be after startDate');
  });

  it('[TC-FE-INST-037] only active batches offer deactivation; confirming sends DELETE', async () => {
    const { user, rec } = setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await settle();
    expect(page().getAllByRole('button', { name: 'Deactivate batch' })).toHaveLength(1);
    await user.click(page().getByRole('button', { name: 'Deactivate batch' }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/batches/ba-1`)).toHaveLength(1));
  });

  it('[TC-FE-INST-038] a failed course/branch option lookup is non-fatal: batches still list with dashes', async () => {
    setup({ coursesFail: true });
    await settle();
    const row = page().getByText('FSD Jan 2027').closest('tr') as HTMLElement;
    expect(row).not.toHaveTextContent('Full Stack Development');
    expect(page().queryByText("Couldn't load batches")).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-039] an institute member sees batches read-only', async () => {
    setup({ role: 'member' });
    await settle();
    expect(page().getByText('FSD Jan 2027')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Add Batch/ })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Edit batch' })).not.toBeInTheDocument();
  });
});
