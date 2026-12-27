import { describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteStudentDetailPage from '../../pages/institute/InstituteStudentDetailPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteStudent, StudentPayload } from '../../api/instituteApi';
import {
  INST,
  field,
  instPath,
  instituteSession,
  makeBatch,
  makeBranch,
  makeCourse,
  makeStudent,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/students/:studentId';
const COURSES = [makeCourse(), makeCourse({ id: 'co-2', name: 'Data Analytics' })];
const BRANCHES = [makeBranch(), makeBranch({ id: 'br-2', name: 'Nagpur Centre' })];
const BATCHES = [makeBatch({ branchId: 'br-1' }), makeBatch({ id: 'ba-2', name: 'DA Evening', courseId: 'co-2', branchId: 'br-2' })];

function setup(opts: { role?: InstituteRole; student?: InstituteStudent } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  let current = opts.student ?? makeStudent({ courseId: 'co-1', batchId: 'ba-1', branchId: 'br-1', phone: '+91 98000 12345' });
  server.use(
    http.get(`${API}/organizations/:id/courses`, () => ok({ courses: COURSES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/branches`, () => ok({ branches: BRANCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: BATCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/students/:studentId`, async ({ request }) => {
      await rec.record(request);
      return ok({ student: current });
    }),
    http.put(`${API}/organizations/:id/students/:studentId`, async ({ request }) => {
      const c = await rec.record(request);
      const b = c.body as StudentPayload;
      current = {
        ...current,
        firstName: b.firstName ?? current.firstName,
        lastName: b.lastName ?? undefined,
        email: b.email ?? undefined,
        batchId: b.batchId ?? undefined,
        courseId: b.courseId ?? undefined,
        branchId: b.branchId ?? undefined,
      };
      return ok({ student: current });
    }),
    http.delete(`${API}/organizations/:id/students/:studentId`, async ({ request }) => {
      await rec.record(request);
      current = { ...current, status: 'inactive' };
      return ok({});
    }),
    http.post(`${API}/organizations/:id/students/:studentId/link-user`, async ({ request }) => {
      const c = await rec.record(request);
      current = { ...current, accountLinked: true, userId: (c.body as { userId?: string }).userId ?? 'u-matched' };
      return ok({ student: current });
    }),
    http.delete(`${API}/organizations/:id/students/:studentId/link-user`, async ({ request }) => {
      await rec.record(request);
      current = { ...current, accountLinked: false, userId: undefined };
      return ok({ student: current });
    })
  );
  const view = renderWithProviders(<InstituteStudentDetailPage />, { path: instPath('/institute/students/st-1'), route: ROUTE });
  return { ...view, rec };
}

describe('InstituteStudentDetailPage (M07)', () => {
  it('[TC-FE-INST-069] loads the student into an editable form with batch-derived course and branch locked', async () => {
    setup();
    await settle();
    expect(page().getByRole('heading', { name: 'Asha Student' })).toBeInTheDocument();
    expect(field('First Name')).toHaveValue('Asha');
    expect(field('Phone')).toHaveValue('+91 98000 12345');
    expect(field('Graduation Year')).toHaveValue(2027);
    expect(field<HTMLSelectElement>('Batch')).toHaveValue('ba-1');
    expect(field<HTMLSelectElement>('Course (set by batch)')).toBeDisabled();
    expect(field<HTMLSelectElement>('Branch (set by batch)')).toHaveValue('br-1');
  });

  it('[TC-FE-INST-070] changing the batch moves course and branch with it and saves the student with blanks as null', async () => {
    const { user, rec } = setup();
    await settle();
    await user.selectOptions(field<HTMLSelectElement>('Batch'), 'ba-2');
    expect(field<HTMLSelectElement>('Course (set by batch)')).toHaveValue('co-2');
    expect(field<HTMLSelectElement>('Branch (set by batch)')).toHaveValue('br-2');
    await user.clear(field('Last Name'));
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/students/st-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/students/st-1`)[0].body).toMatchObject({
      firstName: 'Asha',
      lastName: null,
      batchId: 'ba-2',
      courseId: 'co-2',
      branchId: 'br-2',
    });
    expect(await page().findByText('Student saved.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-071] refuses to save without a first name', async () => {
    const { user, rec } = setup();
    await settle();
    await user.clear(field('First Name'));
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    expect(page().getByRole('alert')).toHaveTextContent('First name is required');
    expect(rec.find('PUT', `/organizations/${INST}/students/st-1`)).toHaveLength(0);
  });

  it('[TC-FE-INST-072] shows a server rejection of the update (linked student email change)', async () => {
    const { user } = setup({ student: makeStudent({ accountLinked: true, userId: 'u-student' }) });
    server.use(
      http.put(`${API}/organizations/:id/students/:studentId`, () => fail(409, 'Unlink the user account before changing the email of a linked student'))
    );
    await settle();
    await user.clear(field('Email'));
    await user.type(field('Email'), 'other@qa.example.com');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Unlink the user account before changing the email of a linked student');
  });

  it('[TC-FE-INST-073] deactivates the student after confirmation, then shows Inactive and hides the action', async () => {
    const { user, rec } = setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await settle();
    await user.click(page().getByRole('button', { name: /Deactivate Student/ }));
    expect(confirm).toHaveBeenCalledWith('Deactivate Asha Student?');
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/students/st-1`)).toHaveLength(1));
    expect(await page().findByText('inactive')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Deactivate Student/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-074] links an account by user ID, or by the email on file when the ID is left blank', async () => {
    const { user, rec } = setup();
    await settle();
    // QA-5C (QA-BL-009): the hint now says only institute-created accounts link directly (wording changed).
    expect(page().getByText(/match by the student's email on file \(asha.student@sunrise.qa.example.com\)/)).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Link Account' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/students/st-1/link-user`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/students/st-1/link-user`)[0].body).toEqual({});
    expect(await page().findByText('User ID: u-matched')).toBeInTheDocument();
  });

  it('[TC-FE-INST-075] sends a trimmed user ID and shows a link failure', async () => {
    const { user, rec } = setup();
    await settle();
    server.use(http.post(`${API}/organizations/:id/students/:studentId/link-user`, async ({ request }) => {
      await rec.record(request);
      return fail(404, 'No active user found for this ID');
    }));
    await user.type(page().getByPlaceholderText('User ID (optional if email matches)'), '  u-404  ');
    await user.click(page().getByRole('button', { name: 'Link Account' }));
    expect(await page().findByRole('alert')).toHaveTextContent('No active user found for this ID');
    expect(rec.find('POST', `/organizations/${INST}/students/st-1/link-user`)[0].body).toEqual({ userId: 'u-404' });
  });

  it('[TC-QA5C-MEM-035] QA-BL-009: linking a person\'s own account shows the consent refusal from the server and the student stays unlinked', async () => {
    const { user } = setup();
    await settle();
    expect(page().getByText(/cannot be linked without their consent/)).toBeInTheDocument();
    server.use(
      http.post(`${API}/organizations/:id/students/:studentId/link-user`, () =>
        fail(409, "This email belongs to an existing EnterSkill account that this institute did not create. It cannot be linked without the account holder's consent, so the student record stays unlinked.", 'EXISTING_ACCOUNT_CONSENT_REQUIRED')
      )
    );
    await user.click(page().getByRole('button', { name: 'Link Account' }));
    expect(await page().findByRole('alert')).toHaveTextContent('cannot be linked without the account holder');
    expect(page().getByRole('button', { name: 'Link Account' })).toBeInTheDocument();
  });

  it('[TC-FE-INST-076] unlinks a linked account only after confirmation', async () => {
    const { user, rec } = setup({ student: makeStudent({ accountLinked: true, userId: 'u-student' }) });
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await settle();
    expect(page().getByText('User ID: u-student')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: /Unlink Account/ }));
    expect(rec.find('DELETE', `/organizations/${INST}/students/st-1/link-user`)).toHaveLength(0);
    await user.click(page().getByRole('button', { name: /Unlink Account/ }));
    expect(await page().findByRole('button', { name: 'Link Account' })).toBeInTheDocument();
    expect(rec.find('DELETE', `/organizations/${INST}/students/st-1/link-user`)).toHaveLength(1);
  });

  it('[TC-FE-INST-078] an institute member (no candidates:view) is not shown the student record: "No access" and no student request (QA-BL-434, QA-6C)', async () => {
    // Changed in QA-6C (approved QA-BL-434): the backend now refuses a plain member's student-record reads.
    const { rec } = setup({ role: 'member' });
    await settle();
    expect(page().getByText("You don't have permission to view student records.")).toBeInTheDocument();
    expect(rec.find('GET', `/organizations/${INST}/students/st-1`)).toHaveLength(0);
  });

  it.each([
    ['TC-FE-INST-077', 'trainer'],
  ] as const)('[%s] an institute %s sees the student read-only, with no save, deactivate or link controls', async (_id, role) => {
    setup({ role });
    await settle();
    expect(field('First Name')).toBeDisabled();
    expect(field<HTMLSelectElement>('Batch')).toBeDisabled();
    expect(page().queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Deactivate Student/ })).not.toBeInTheDocument();
    expect(page().getByText('Not linked to a user account.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-079] a missing student shows the load error and Back returns to the roster', async () => {
    const { user } = setup();
    server.use(http.get(`${API}/organizations/:id/students/:studentId`, () => fail(404, 'Student not found')));
    await settle();
    expect(page().getByText("Couldn't load student")).toBeInTheDocument();
    expect(page().getByText('Student not found')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: /Back to Students/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/institute/students`);
  });
});
