import { describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteCoursesPage from '../../pages/institute/InstituteCoursesPage';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteCourse } from '../../api/instituteApi';
import {
  INST,
  field,
  instPath,
  instituteSession,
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

const ROUTE = '/organizations/:organizationId/institute/courses';
const BRANCHES = [makeBranch(), makeBranch({ id: 'br-2', name: 'Nagpur Centre' })];

function setup(opts: { role?: InstituteRole; courses?: InstituteCourse[]; branchesFail?: boolean } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  const rows = opts.courses ?? [makeCourse({ branchId: 'br-1' }), makeCourse({ id: 'co-2', name: 'Data Analytics', code: undefined, durationMonths: undefined })];
  server.use(
    http.get(`${API}/organizations/:id/branches`, async ({ request }) => {
      await rec.record(request);
      return opts.branchesFail ? fail(500, 'branches down') : ok({ branches: BRANCHES, pagination: pagination(2, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/courses`, async ({ request }) => {
      await rec.record(request);
      return ok({ courses: rows, pagination: pagination(rows.length) });
    }),
    http.post(`${API}/organizations/:id/courses`, async ({ request }) => {
      await rec.record(request);
      return ok({ course: makeCourse({ id: 'co-new' }) }, 201);
    }),
    http.put(`${API}/organizations/:id/courses/:courseId`, async ({ request }) => {
      await rec.record(request);
      return ok({ course: makeCourse() });
    }),
    http.delete(`${API}/organizations/:id/courses/:courseId`, async ({ request }) => {
      await rec.record(request);
      return ok({});
    })
  );
  const view = renderWithProviders(<InstituteCoursesPage />, { path: instPath('/institute/courses'), route: ROUTE });
  return { ...view, rec, courseCalls: () => rec.find('GET', `/organizations/${INST}/courses`) };
}

describe('InstituteCoursesPage (M07)', () => {
  it('[TC-FE-INST-019] lists courses resolving the branch name and duration, with dashes for missing values', async () => {
    const { rec } = setup();
    await settle();
    const p = page();
    const fsd = p.getByText('Full Stack Development').closest('tr') as HTMLElement;
    expect(fsd).toHaveTextContent('Pune Campus');
    expect(fsd).toHaveTextContent('6 months');
    const da = p.getByText('Data Analytics').closest('tr') as HTMLElement;
    expect(da).toHaveTextContent('—');
    expect(da).not.toHaveTextContent('months');
    expect(rec.find('GET', `/organizations/${INST}/branches`)[0].query).toEqual({ limit: '100' });
  });

  it('[TC-FE-INST-020] filters courses by branch and status, sending branchId and status', async () => {
    const { user, courseCalls } = setup();
    await settle();
    await user.selectOptions(page().getByDisplayValue('All branches'), 'br-2');
    await waitFor(() => expect(courseCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', branchId: 'br-2' }));
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'active');
    await waitFor(() => expect(courseCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', branchId: 'br-2', status: 'active' }));
  });

  it('[TC-FE-INST-021] a failed branch lookup is non-fatal: courses still list, without branch names', async () => {
    setup({ branchesFail: true });
    await settle();
    const fsd = page().getByText('Full Stack Development').closest('tr') as HTMLElement;
    expect(fsd).not.toHaveTextContent('Pune Campus');
    expect(page().queryByText("Couldn't load courses")).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-022] requires a course name', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Course/ }));
    await user.click(page().getByRole('button', { name: 'Create Course' }));
    expect(page().getByRole('alert')).toHaveTextContent('Name is required');
    expect(rec.find('POST', `/organizations/${INST}/courses`)).toHaveLength(0);
  });

  it('[TC-FE-INST-023] creates a course with branch and duration; blank optional branch and duration are sent as null (QA-BL-069 contract)', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Course/ }));
    await user.type(field('Name'), 'Cloud Basics');
    await user.click(page().getByRole('button', { name: 'Create Course' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/courses`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/courses`)[0].body).toMatchObject({ name: 'Cloud Basics', branchId: null, durationMonths: null });

    await user.click(page().getByRole('button', { name: /Add Course/ }));
    await user.type(field('Name'), 'DevOps');
    await user.selectOptions(field<HTMLSelectElement>('Branch (optional)'), 'br-2');
    await user.type(field('Duration (months, optional)'), '4');
    await user.type(field<HTMLTextAreaElement>('Description (optional)'), 'CI/CD and containers');
    await user.click(page().getByRole('button', { name: 'Create Course' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/courses`)).toHaveLength(2));
    expect(rec.find('POST', `/organizations/${INST}/courses`)[1].body).toMatchObject({
      name: 'DevOps',
      branchId: 'br-2',
      durationMonths: 4,
      description: 'CI/CD and containers',
    });
  });

  it('[TC-FE-INST-024] edit pre-fills branch and duration and saves with PUT', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getAllByRole('button', { name: 'Edit course' })[0]);
    expect(field('Name')).toHaveValue('Full Stack Development');
    expect(field<HTMLSelectElement>('Branch (optional)')).toHaveValue('br-1');
    expect(field('Duration (months, optional)')).toHaveValue(6);
    await user.clear(field('Duration (months, optional)'));
    await user.type(field('Duration (months, optional)'), '9');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/courses/co-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/courses/co-1`)[0].body).toMatchObject({ durationMonths: 9, branchId: 'br-1' });
  });

  it('[TC-FE-INST-025] shows a server validation error from create inside the form', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/courses`, () => fail(400, 'Branch is inactive')));
    await settle();
    await user.click(page().getByRole('button', { name: /Add Course/ }));
    await user.type(field('Name'), 'Legacy');
    await user.click(page().getByRole('button', { name: 'Create Course' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Branch is inactive');
  });

  it('[TC-FE-INST-026] deactivates a course after confirmation and reloads', async () => {
    const { user, rec, courseCalls } = setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await settle();
    const before = courseCalls().length;
    await user.click(page().getAllByRole('button', { name: 'Deactivate course' })[0]);
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/courses/co-1`)).toHaveLength(1));
    await waitFor(() => expect(courseCalls().length).toBe(before + 1));
  });

  it('[TC-FE-INST-027] a trainer sees courses without management controls', async () => {
    setup({ role: 'trainer' });
    await settle();
    expect(page().getByText('Full Stack Development')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Add Course/ })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Edit course' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-028] shows the course load error state with the server message', async () => {
    setup();
    server.use(http.get(`${API}/organizations/:id/courses`, () => fail(503, 'Service unavailable')));
    await settle();
    expect(page().getByText("Couldn't load courses")).toBeInTheDocument();
    expect(page().getByText('Service unavailable')).toBeInTheDocument();
  });

  it('[TC-FE-INST-029] a company owner opening the courses page sees "Not available"', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteCoursesPage />, { path: `/organizations/${COMPANY.id}/institute/courses`, route: ROUTE });
    await settle();
    expect(page().getByText('Courses are only available for institute organizations.')).toBeInTheDocument();
  });
});
