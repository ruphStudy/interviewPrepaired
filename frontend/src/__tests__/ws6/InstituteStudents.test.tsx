import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import InstituteStudentsPage from '../../pages/institute/InstituteStudentsPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteStudent, PeopleImportCommitResult, PeopleImportPreviewResult } from '../../api/instituteApi';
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

const ROUTE = '/organizations/:organizationId/institute/students';
const COURSES = [makeCourse(), makeCourse({ id: 'co-2', name: 'Data Analytics' })];
const BRANCHES = [makeBranch(), makeBranch({ id: 'br-2', name: 'Nagpur Centre' })];
const BATCHES = [makeBatch({ branchId: 'br-1' }), makeBatch({ id: 'ba-2', name: 'DA Evening', courseId: 'co-2' })];

const PREVIEW: PeopleImportPreviewResult = {
  totalRows: 3,
  validRows: 2,
  invalidRows: 1,
  newUsers: 1,
  existingUsers: 1,
  duplicateRows: 0,
  userTypeCounts: { STUDENT: 2, TRAINER: 1 },
  rows: [
    { index: 0, name: 'Ravi Kumar', email: 'ravi@qa.example.com', userType: 'STUDENT', status: 'valid_new_user' },
    { index: 1, name: 'Meera Iyer', email: 'meera@qa.example.com', userType: 'TRAINER', status: 'valid_existing_user' },
    { index: 2, name: 'No Email', email: '', userType: 'STUDENT', status: 'invalid', reason: 'email is required' },
  ],
};
const COMMIT: PeopleImportCommitResult = {
  total: 3,
  created: 1,
  linkedExisting: 1,
  alreadyExisted: 0,
  invited: 2,
  conflict: 0,
  failed: 1,
  results: [],
};

function setup(opts: { role?: InstituteRole; students?: InstituteStudent[]; total?: number } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  let rows = opts.students ?? [
    makeStudent({ courseId: 'co-1', batchId: 'ba-1', branchId: 'br-1', accountLinked: true, userId: 'u-student' }),
    makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: undefined, email: undefined, phone: '+91 90000 11111', enrollmentNumber: undefined, graduationYear: undefined, status: 'inactive' }),
  ];
  server.use(
    http.get(`${API}/organizations/:id/courses`, async ({ request }) => {
      await rec.record(request);
      return ok({ courses: COURSES, pagination: pagination(2, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/branches`, () => ok({ branches: BRANCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: BATCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/students`, async ({ request }) => {
      await rec.record(request);
      return ok({ students: rows, pagination: pagination(opts.total ?? rows.length) });
    }),
    http.post(`${API}/organizations/:id/students`, async ({ request }) => {
      await rec.record(request);
      return ok({ student: makeStudent({ id: 'st-new' }) }, 201);
    }),
    http.delete(`${API}/organizations/:id/students/:studentId`, async ({ request, params }) => {
      await rec.record(request);
      rows = rows.map((s) => (s.id === params.studentId ? { ...s, status: 'inactive' } : s));
      return ok({});
    }),
    http.post(`${API}/organizations/:id/students/:studentId/reactivate`, async ({ request, params }) => {
      await rec.record(request);
      rows = rows.map((s) => (s.id === params.studentId ? { ...s, status: 'active' } : s));
      return ok({ student: makeStudent({ id: String(params.studentId) }) });
    }),
    http.post(`${API}/organizations/:id/students/bulk`, async ({ request }) => {
      const c = await rec.record(request);
      const students = (c.body as { students: unknown[] }).students;
      return ok({
        total: students.length,
        created: students.length - 1,
        failed: 1,
        results: students.map((_, index) =>
          index === students.length - 1
            ? { index, status: 'failed', error: 'Duplicate enrollment number' }
            : { index, status: 'created', studentId: `st-b${index}` }
        ),
      });
    }),
    http.post(`${API}/organizations/:id/students/assign`, async ({ request }) => {
      const c = await rec.record(request);
      const ids = (c.body as { studentIds: string[] }).studentIds;
      return ok({ total: ids.length, assigned: ids.length, failed: 0, results: ids.map((studentId) => ({ studentId, status: 'assigned' })) });
    }),
    http.post(`${API}/organizations/:id/people/import/preview`, async ({ request }) => {
      await rec.record(request);
      return ok(PREVIEW);
    }),
    http.post(`${API}/organizations/:id/people/import/commit`, async ({ request }) => {
      await rec.record(request);
      return ok(COMMIT);
    })
  );
  const view = renderWithProviders(<InstituteStudentsPage />, { path: instPath('/institute/students'), route: ROUTE });
  return { ...view, rec, listCalls: () => rec.find('GET', `/organizations/${INST}/students`) };
}

const rowOf = (text: string) => page().getByText(text).closest('tr') as HTMLElement;

describe('InstituteStudentsPage (M07)', () => {
  it('[TC-FE-INST-050] lists students with contact, enrollment · year, course · batch · branch, account link and status', async () => {
    const { rec, listCalls } = setup();
    await settle();
    const asha = rowOf('Asha Student');
    expect(asha).toHaveTextContent('asha.student@sunrise.qa.example.com');
    expect(asha).toHaveTextContent('ENR-001 · 2027');
    expect(asha).toHaveTextContent('Full Stack Development · FSD Jan 2027 · Pune Campus');
    expect(within(asha).getByText('Linked')).toBeInTheDocument();
    const kiran = rowOf('Kiran');
    expect(kiran).toHaveTextContent('+91 90000 11111');
    expect(within(kiran).getByText('Not linked')).toBeInTheDocument();
    expect(within(kiran).getByText('inactive')).toBeInTheDocument();
    expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20' });
    expect(rec.find('GET', `/organizations/${INST}/courses`).at(-1)?.query).toEqual({ limit: '100' });
  });

  it('[TC-FE-INST-051] searching sends the search term and resets to page 1', async () => {
    const { user, listCalls } = setup({ total: 41 });
    await settle();
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(listCalls().at(-1)?.query.page).toBe('2'));
    await settle();
    await user.type(page().getByPlaceholderText('Search name, email, enrollment #'), 'asha');
    await user.click(page().getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', search: 'asha' }));
  });

  it('[TC-FE-INST-052] branch, course, batch and status filters are all sent', async () => {
    const { user, listCalls } = setup();
    await settle();
    await user.selectOptions(page().getByDisplayValue('All branches'), 'br-2');
    await user.selectOptions(page().getByDisplayValue('All courses'), 'co-2');
    await user.selectOptions(page().getByDisplayValue('All batches'), 'ba-2');
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'inactive');
    await waitFor(() =>
      expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', branchId: 'br-2', courseId: 'co-2', batchId: 'ba-2', status: 'inactive' })
    );
  });

  it('[TC-FE-INST-053] shows the empty state, and the load error with a working retry', async () => {
    const { user } = setup({ students: [] });
    await settle();
    expect(page().getByText('No students match these filters.')).toBeInTheDocument();
    server.use(http.get(`${API}/organizations/:id/students`, () => fail(500, 'Roster unavailable'), { once: true }));
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'active');
    expect(await page().findByText('Roster unavailable')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('No students match these filters.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-054] clicking a student opens the student detail page', async () => {
    const { user } = setup();
    await settle();
    await user.click(page().getByText('Asha Student'));
    expect(currentLocation()).toBe(`/organizations/${INST}/institute/students/st-1`);
  });

  it('[TC-FE-INST-055] requires a first name to add a student', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: 'Add Student' }));
    await user.type(field('First Name'), '  ');
    await user.click(page().getByRole('button', { name: 'Create Student' }));
    expect(page().getByRole('alert')).toHaveTextContent('First name is required');
    expect(rec.find('POST', `/organizations/${INST}/students`)).toHaveLength(0);
  });

  it('[TC-FE-INST-056] adding a student with a batch fills and locks course and branch from that batch, and sends blank optionals as null', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: 'Add Student' }));
    await user.type(field('First Name'), 'Neha');
    await user.selectOptions(field<HTMLSelectElement>('Batch (optional)'), 'ba-1');
    expect(field<HTMLSelectElement>('Course (set by batch)')).toHaveValue('co-1');
    expect(field<HTMLSelectElement>('Course (set by batch)')).toBeDisabled();
    expect(field<HTMLSelectElement>('Branch (set by batch)')).toHaveValue('br-1');
    await user.click(page().getByRole('button', { name: 'Create Student' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/students`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/students`)[0].body).toEqual({
      firstName: 'Neha',
      lastName: null,
      email: null,
      phone: null,
      enrollmentNumber: null,
      graduationYear: null,
      batchId: 'ba-1',
      courseId: 'co-1',
      branchId: 'br-1',
    });
    await waitFor(() => expect(page().queryByRole('button', { name: 'Create Student' })).not.toBeInTheDocument());
  });

  it('[TC-FE-INST-057] shows a duplicate-email 409 from the server and keeps the form', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/students`, () => fail(409, 'A student with this email already exists')));
    await settle();
    await user.click(page().getByRole('button', { name: 'Add Student' }));
    await user.type(field('First Name'), 'Asha');
    await user.type(field('Email (optional)'), 'asha.student@sunrise.qa.example.com');
    await user.click(page().getByRole('button', { name: 'Create Student' }));
    expect(await page().findByRole('alert')).toHaveTextContent('A student with this email already exists');
    expect(field('First Name')).toHaveValue('Asha');
  });

  it('[TC-FE-INST-058] deactivates an active student after confirmation and reactivates an inactive one', async () => {
    const { user, rec } = setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await settle();
    await user.click(within(rowOf('Asha Student')).getByRole('button', { name: 'Deactivate student' }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/students/st-1`)).toHaveLength(1));
    await user.click(within(rowOf('Kiran')).getByRole('button', { name: 'Reactivate student' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/students/st-2/reactivate`)).toHaveLength(1));
  });

  it('[TC-FE-INST-059] a reactivation failure shows the server message', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/students/:studentId/reactivate`, () => fail(409, 'Batch is inactive')));
    await settle();
    await user.click(within(rowOf('Kiran')).getByRole('button', { name: 'Reactivate student' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Batch is inactive');
  });

  it('[TC-FE-INST-060] bulk add parses comma rows, requires at least one row, sends typed payload and reports per-row results', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Bulk Add Students/ }));
    await user.click(page().getByRole('button', { name: 'Import Students' }));
    expect(page().getByRole('alert')).toHaveTextContent('Enter at least one row');
    const box = page().getByPlaceholderText(/Jane,Doe/);
    await user.type(box, 'Jane,Doe,jane@qa.example.com,9876543210,ENR010,2026{enter}{enter}John,,john@qa.example.com,,,2027');
    expect(page().getByText('2 row(s) parsed.')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Import Students' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/students/bulk`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/students/bulk`)[0].body).toEqual({
      students: [
        { firstName: 'Jane', lastName: 'Doe', email: 'jane@qa.example.com', phone: '9876543210', enrollmentNumber: 'ENR010', graduationYear: 2026 },
        { firstName: 'John', email: 'john@qa.example.com', graduationYear: 2027 },
      ],
    });
    expect(await page().findByText('1 created, 1 failed of 2')).toBeInTheDocument();
    expect(page().getByText('Row 2: failed')).toBeInTheDocument();
    expect(page().getByText('Duplicate enrollment number')).toBeInTheDocument();
  });

  it('[TC-FE-INST-061] bulk add caps a 201-line paste at 200 rows (boundary) and says the maximum was reached', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Bulk Add Students/ }));
    const box = page().getByPlaceholderText(/Jane,Doe/);
    await user.click(box);
    await user.paste(Array.from({ length: 201 }, (_, i) => `Student${i}`).join('\n'));
    expect(page().getByText('200 row(s) parsed (max reached).')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Import Students' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/students/bulk`)).toHaveLength(1));
    expect((rec.find('POST', `/organizations/${INST}/students/bulk`)[0].body as { students: unknown[] }).students).toHaveLength(200);
  });

  it('[TC-FE-INST-062] bulk assign: selected students need a target, then are assigned to the chosen batch', async () => {
    const { user, rec } = setup();
    await settle();
    const boxes = page().getAllByRole('checkbox');
    await user.click(boxes[0]);
    await user.click(boxes[1]);
    await user.click(page().getByRole('button', { name: /Assign Selected \(2\)/ }));
    await user.click(page().getByRole('button', { name: 'Assign' }));
    expect(page().getByRole('alert')).toHaveTextContent('Select at least one of batch, course, or branch');
    await user.selectOptions(field<HTMLSelectElement>('Batch'), 'ba-2');
    await user.click(page().getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/students/assign`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/students/assign`)[0].body).toEqual({ studentIds: ['st-1', 'st-2'], batchId: 'ba-2' });
    expect(await page().findByText('2 assigned, 0 failed of 2')).toBeInTheDocument();
  });

  it('[TC-FE-INST-063] CSV import: preview shows counts and labelled rows, confirm commits, then shows the result and reloads the roster', async () => {
    const { user, rec, listCalls } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Import File/ }));
    const dialog = within(screen.getByRole('heading', { name: /Import Trainers & Students/ }).closest('.card') as HTMLElement);
    expect(dialog.getByRole('button', { name: 'Preview' })).toBeDisabled();
    const file = new File(['name,email,userType\nRavi Kumar,ravi@qa.example.com,STUDENT\n'], 'people.csv', { type: 'text/csv' });
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
    await user.click(dialog.getByRole('button', { name: 'Preview' }));
    expect(await dialog.findByText('New account')).toBeInTheDocument();
    expect(dialog.getByText('Existing account')).toBeInTheDocument();
    expect(dialog.getByTitle('email is required')).toHaveTextContent('Invalid');
    const students = dialog.getByText('Students').previousElementSibling as HTMLElement;
    expect(students).toHaveTextContent('2');
    const before = listCalls().length;
    await user.click(dialog.getByRole('button', { name: 'Confirm Import (2 rows)' }));
    expect(await dialog.findByText('Linked')).toBeInTheDocument();
    expect((dialog.getByText('Invited').previousElementSibling as HTMLElement).textContent).toBe('2');
    expect(dialog.getByText(/Failed\/conflicting rows were not imported/)).toBeInTheDocument();
    // One preview and one commit request; the multipart encoding of the file is covered by defect QA-BL-160.
    expect(rec.find('POST', `/organizations/${INST}/people/import/preview`)).toHaveLength(1);
    expect(rec.find('POST', `/organizations/${INST}/people/import/commit`)).toHaveLength(1);
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    await user.click(dialog.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('heading', { name: /Import Trainers & Students/ })).not.toBeInTheDocument();
  });

  it('[TC-QA5C-MEM-036] QA-BL-009: the import result explains student rows created without a linked account', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/people/import/commit`, () => ok({ ...COMMIT, created: 2, linkedExisting: 0, notLinked: 1 })));
    await settle();
    await user.click(page().getByRole('button', { name: /Import File/ }));
    const dialog = within(screen.getByRole('heading', { name: /Import Trainers & Students/ }).closest('.card') as HTMLElement);
    const file = new File(['name,email,userType\nRavi Kumar,ravi@qa.example.com,STUDENT\n'], 'people.csv', { type: 'text/csv' });
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
    await user.click(dialog.getByRole('button', { name: 'Preview' }));
    await dialog.findByText('New account');
    await user.click(dialog.getByRole('button', { name: 'Confirm Import (2 rows)' }));
    expect(await dialog.findByText(/1 student record was created without a linked account/)).toBeInTheDocument();
    expect(dialog.getByText(/without the account holder.s consent/)).toBeInTheDocument();
  });

  it('[TC-FE-INST-064] CSV import: a preview with no valid rows cannot be confirmed, and a rejected file shows the server message', async () => {
    const { user } = setup();
    server.use(
      http.post(`${API}/organizations/:id/people/import/preview`, () => ok({ ...PREVIEW, validRows: 0, rows: [PREVIEW.rows[2]] }), { once: true }),
      http.post(`${API}/organizations/:id/people/import/preview`, () => fail(400, 'Unsupported file type. Upload a .csv or .xlsx file.'))
    );
    await settle();
    await user.click(page().getByRole('button', { name: /Import File/ }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['x'], 'bad.csv', { type: 'text/csv' }));
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('button', { name: 'Confirm Import (0 rows)' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('Unsupported file type. Upload a .csv or .xlsx file.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-065] downloads the import template through an authenticated request and shows an error alert when it fails', async () => {
    const { user } = setup();
    const created = vi.spyOn(URL, 'createObjectURL');
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    let first = true;
    server.use(
      http.get(`${API}/organizations/:id/people/import/template`, ({ request }) => {
        expect(request.headers.get('authorization')).toMatch(/^Bearer /);
        if (first) {
          first = false;
          return new HttpResponse('name,email,userType\n', { headers: { 'Content-Type': 'text/csv' } });
        }
        return fail(500, 'Template unavailable');
      })
    );
    await settle();
    await user.click(page().getByRole('button', { name: /Import File/ }));
    await user.click(screen.getByRole('button', { name: /Download Template/ }));
    await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1));
    expect(created).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /Download Template/ }));
    // The blob response body is not parsed, so the generic client message is shown rather than the server's.
    expect(await screen.findByRole('alert')).toHaveTextContent(/error/i);
  });

  it('[TC-FE-INST-067] an institute member (no candidates:view) is not offered the roster: "No access" and no student request (QA-BL-434, QA-6C)', async () => {
    // Changed in QA-6C (approved QA-BL-434): the backend now refuses a plain member's student-record reads.
    const { listCalls } = setup({ role: 'member' });
    await settle();
    expect(page().getByText("You don't have permission to view student records.")).toBeInTheDocument();
    expect(page().queryByText('Asha Student')).not.toBeInTheDocument();
    expect(listCalls()).toHaveLength(0);
  });

  it.each([
    ['TC-FE-INST-066', 'trainer'],
  ] as const)('[%s] an institute %s sees the roster read-only: no selection, add, bulk or import controls', async (_id, role) => {
    setup({ role });
    await settle();
    expect(page().getByText('Asha Student')).toBeInTheDocument();
    expect(page().queryAllByRole('checkbox')).toHaveLength(0);
    for (const name of ['Add Student', /Bulk Add Students/, /Import File/]) {
      expect(page().queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(page().queryByRole('button', { name: 'Deactivate student' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-068] a company owner gets "Not available" for the student roster', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteStudentsPage />, { path: `/organizations/${COMPANY.id}/institute/students`, route: ROUTE });
    await settle();
    expect(page().getByText('Students are only available for institute organizations.')).toBeInTheDocument();
  });
});

describe('QA-5 shared Modal adoption — institute people import', () => {
  it('[TC-QA5A-SHELL-034] the institute import dialog is now a named modal dialog (QA-BL-285); Escape closes it and focus returns to Import File', async () => {
    const { user } = setup();
    await settle();
    const opener = page().getByRole('button', { name: /Import File/ });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Import Trainers & Students' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 5; i += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
