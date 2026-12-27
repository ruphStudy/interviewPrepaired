import { describe, expect, it, vi } from 'vitest';
import { waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import InstituteInterviewAssignmentsPage from '../../pages/institute/InstituteInterviewAssignmentsPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { StudentInterviewAssignment } from '../../api/instituteApi';
import {
  ARCHIVED_INSTITUTE,
  INST,
  field,
  instPath,
  instituteSession,
  makeAssignment,
  makeStudent,
  makeTemplate,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/interview-assignments';
const STUDENTS = [makeStudent(), makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: 'Rao', email: 'kiran@qa.example.com' })];
const TEMPLATES = [makeTemplate(), makeTemplate({ id: 'tp-2', name: 'Analytics Screen' })];

function setup(opts: { role?: InstituteRole; assignments?: StudentInterviewAssignment[]; archived?: boolean; studentsFail?: boolean; templatesFail?: boolean } = {}) {
  instituteSession(opts.role ?? 'owner', opts.archived ? { organization: ARCHIVED_INSTITUTE } : {});
  const rec = recorder();
  let rows = opts.assignments ?? [
    makeAssignment({ dueAt: '2027-01-15T00:00:00.000Z', instructions: 'Use a quiet room' }),
    makeAssignment({ assignmentId: 'as-2', studentId: 'st-2', templateId: 'tp-2', status: 'in_progress', interviewId: 'iv-2' }),
    makeAssignment({ assignmentId: 'as-3', studentId: 'st-2', status: 'completed', interviewId: 'iv-3' }),
  ];
  server.use(
    http.get(`${API}/organizations/:id/students`, async ({ request }) => {
      await rec.record(request);
      return opts.studentsFail ? fail(400, 'limit must be between 1 and 100') : ok({ students: STUDENTS, pagination: pagination(2, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/interview-templates`, async ({ request }) => {
      await rec.record(request);
      return opts.templatesFail ? fail(500, 'Templates unavailable') : ok({ templates: TEMPLATES, pagination: pagination(2, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/interview-assignments`, async ({ request }) => {
      await rec.record(request);
      return ok({ assignments: rows, pagination: pagination(rows.length) });
    }),
    http.post(`${API}/organizations/:id/interview-assignments`, async ({ request }) => {
      const c = await rec.record(request);
      const ids = (c.body as { studentIds: string[] }).studentIds;
      return ok({
        total: ids.length,
        assigned: ids.length - 1,
        failed: 1,
        results: ids.map((studentId, i) =>
          i === ids.length - 1 ? { studentId, status: 'failed', error: 'Student is not linked to a user account' } : { studentId, status: 'assigned', assignmentId: `as-n${i}` }
        ),
      });
    }),
    http.post(`${API}/organizations/:id/interview-assignments/:assignmentId/start`, async ({ request, params }) => {
      await rec.record(request);
      rows = rows.map((a) => (a.assignmentId === params.assignmentId ? { ...a, status: 'in_progress', interviewId: 'iv-new' } : a));
      return ok({ assignment: rows.find((a) => a.assignmentId === params.assignmentId) });
    }),
    http.post(`${API}/organizations/:id/interview-assignments/:assignmentId/cancel`, async ({ request, params }) => {
      await rec.record(request);
      rows = rows.map((a) => (a.assignmentId === params.assignmentId ? { ...a, status: 'cancelled' } : a));
      return ok({ assignment: rows.find((a) => a.assignmentId === params.assignmentId) });
    })
  );
  const view = renderWithProviders(<InstituteInterviewAssignmentsPage />, { path: instPath('/institute/interview-assignments'), route: ROUTE });
  return { ...view, rec, listCalls: () => rec.find('GET', `/organizations/${INST}/interview-assignments`) };
}

const rowOf = (text: string) => {
  const row = page()
    .getAllByRole('row')
    .find((r) => r.textContent?.includes(text));
  if (!row) throw new Error(`No row containing ${text}`);
  return row;
};

describe('InstituteInterviewAssignmentsPage (M07)', () => {
  it('[TC-FE-INST-120] lists assignments with student and template names resolved, status, due date and instructions', async () => {
    setup();
    await settle();
    const first = page().getByText('Use a quiet room').closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('Asha Student');
    expect(first).toHaveTextContent('Frontend Mock Round');
    expect(first).toHaveTextContent('assigned');
    expect(first).toHaveTextContent(new Date('2027-01-15T00:00:00.000Z').toLocaleDateString());
    const second = rowOf('Analytics Screen');
    expect(second).toHaveTextContent('Kiran Rao');
    expect(second).toHaveTextContent('in progress');
  });

  it('[TC-FE-INST-121] looks up active students and templates with limit 100 (UI-5 regression: 200 was rejected)', async () => {
    const { rec, listCalls } = setup();
    await settle();
    expect(rec.find('GET', `/organizations/${INST}/students`).at(-1)?.query).toEqual({ limit: '100', status: 'active' });
    expect(rec.find('GET', `/organizations/${INST}/interview-templates`).at(-1)?.query).toEqual({ limit: '100', status: 'active' });
    expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20' });
  });

  it('[TC-FE-INST-122] a failed student lookup does not block template names: rows fall back to student IDs (UI-5 allSettled regression)', async () => {
    setup({ studentsFail: true });
    await settle();
    const first = page().getByText('Use a quiet room').closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('st-1');
    expect(first).toHaveTextContent('Frontend Mock Round');
    expect(page().queryByText("Couldn't load assignments")).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-123] a failed template lookup does not block student names: template IDs are shown instead', async () => {
    setup({ templatesFail: true });
    await settle();
    const first = page().getByText('Use a quiet room').closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('Asha Student');
    expect(first).toHaveTextContent('tp-1');
  });

  it('[TC-FE-INST-124] a row whose student the backend could not name (no studentName) falls back to the raw student ID', async () => {
    setup({ assignments: [makeAssignment({ assignmentId: 'as-9', studentId: 'st-0101' })] });
    await settle();
    const row = page().getByText('st-0101').closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('Frontend Mock Round');
  });

  it('[TC-FE-INST-125] Start and Cancel appear only on assigned rows; Open goes to the interview for started ones', async () => {
    const { user } = setup();
    await settle();
    const assigned = within(page().getByText('Use a quiet room').closest('tr') as HTMLElement);
    expect(assigned.getByRole('button', { name: 'Start interview' })).toBeInTheDocument();
    expect(assigned.getByRole('button', { name: 'Cancel assignment' })).toBeInTheDocument();
    expect(assigned.queryByRole('button', { name: /Open/ })).not.toBeInTheDocument();
    const inProgress = within(rowOf('Analytics Screen'));
    expect(inProgress.queryByRole('button', { name: 'Start interview' })).not.toBeInTheDocument();
    await user.click(inProgress.getByRole('button', { name: /Open/ }));
    expect(currentLocation()).toBe('/interview/iv-2');
  });

  it('[TC-FE-INST-126] filters by student, template and status', async () => {
    const { user, listCalls } = setup();
    await settle();
    // QA-5 (QA-BL-292): the student filter is a server-backed searchable combobox, no longer a <select>.
    await user.click(page().getByRole('combobox', { name: 'Filter by student' }));
    await user.click(await page().findByRole('option', { name: /Kiran Rao/ }));
    await user.selectOptions(page().getByDisplayValue('All templates'), 'tp-2');
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'in_progress');
    await waitFor(() =>
      expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', studentId: 'st-2', templateId: 'tp-2', status: 'in_progress' })
    );
  });

  it('[TC-FE-INST-127] the assign form requires a template and at least one student', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ })[0]);
    const submit = () => page().getAllByRole('button', { name: /Assign Interview/ }).at(-1) as HTMLElement;
    await user.click(submit());
    expect(page().getByRole('alert')).toHaveTextContent('Select a template');
    await user.selectOptions(field<HTMLSelectElement>('Template'), 'tp-1');
    await user.click(submit());
    expect(page().getByRole('alert')).toHaveTextContent('Select at least one student');
    expect(rec.find('POST', `/organizations/${INST}/interview-assignments`)).toHaveLength(0);
  });

  it('[TC-FE-INST-128] assigns a template to selected students with due date and trimmed instructions and reports per-student results', async () => {
    const { user, rec, listCalls } = setup();
    await settle();
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ })[0]);
    await user.selectOptions(field<HTMLSelectElement>('Template'), 'tp-2');
    const picker = within(page().getByPlaceholderText('Search students').nextElementSibling as HTMLElement);
    await user.click(picker.getByRole('checkbox', { name: /Asha Student/ }));
    await user.click(picker.getByRole('checkbox', { name: /Kiran Rao/ }));
    expect(page().getByText('Students (2 selected, max 200)')).toBeInTheDocument();
    await user.type(field('Due Date (optional)'), '2027-02-01');
    await user.type(field<HTMLTextAreaElement>('Instructions (optional)'), '  Camera on please  ');
    const before = listCalls().length;
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ }).at(-1) as HTMLElement);
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/interview-assignments`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/interview-assignments`)[0].body).toEqual({
      templateId: 'tp-2',
      studentIds: ['st-1', 'st-2'],
      dueAt: '2027-02-01',
      instructions: 'Camera on please',
    });
    expect(await page().findByText('1 assigned, 1 failed of 2')).toBeInTheDocument();
    expect(page().getByText('Asha Student: assigned')).toBeInTheDocument();
    expect(page().getByText('Kiran Rao: failed')).toBeInTheDocument();
    expect(page().getByText('Student is not linked to a user account')).toBeInTheDocument();
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
  });

  it('[TC-FE-INST-129] the student picker search narrows by name or email and shows an empty message', async () => {
    const { user } = setup();
    await settle();
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ })[0]);
    const search = page().getByPlaceholderText('Search students');
    const picker = () => within(search.nextElementSibling as HTMLElement);
    await user.type(search, 'KIRAN@');
    expect(picker().getAllByRole('checkbox')).toHaveLength(1);
    expect(picker().getByText('kiran@qa.example.com')).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'nobody');
    expect(picker().getByText('No active students match.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-130] Start posts to the assignment and reloads; a 402 insufficient-credit error is shown and dismissible', async () => {
    const { user, rec } = setup();
    await settle();
    server.use(
      http.post(`${API}/organizations/:id/interview-assignments/:assignmentId/start`, () => fail(402, 'Insufficient interview credits'), { once: true })
    );
    await user.click(page().getByRole('button', { name: 'Start interview' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Insufficient interview credits');
    await user.click(page().getByRole('button', { name: 'Dismiss' }));
    expect(page().queryByRole('alert')).not.toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Start interview' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/interview-assignments/as-1/start`)).toHaveLength(1));
    await waitFor(() => expect(page().queryByRole('button', { name: 'Start interview' })).not.toBeInTheDocument());
  });

  it('[TC-FE-INST-131] Cancel names the student in the confirmation and cancels only when confirmed', async () => {
    const { user, rec } = setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await settle();
    await user.click(page().getByRole('button', { name: 'Cancel assignment' }));
    expect(confirm).toHaveBeenCalledWith('Cancel this interview assignment for Asha Student?');
    expect(rec.find('POST', `/organizations/${INST}/interview-assignments/as-1/cancel`)).toHaveLength(0);
    await user.click(page().getByRole('button', { name: 'Cancel assignment' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/interview-assignments/as-1/cancel`)).toHaveLength(1));
    expect(await page().findByText('cancelled')).toBeInTheDocument();
  });

  it('[TC-FE-INST-132] an institute member (no candidates:view) is not offered student assignment records: "No access" and no assignment request (QA-BL-434, QA-6C)', async () => {
    // Changed in QA-6C (approved QA-BL-434): the backend now refuses a plain member, so the page no longer lists them.
    const { listCalls } = setup({ role: 'member' });
    await settle();
    expect(page().getByText("You don't have permission to view interview assignments.")).toBeInTheDocument();
    expect(page().queryByText('Use a quiet room')).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Assign Interview/ })).not.toBeInTheDocument();
    expect(listCalls()).toHaveLength(0);
  });

  it('[TC-FE-INST-133] a trainer (interviews:manage) can assign interviews', async () => {
    setup({ role: 'trainer' });
    await settle();
    expect(page().getByRole('button', { name: /Assign Interview/ })).toBeInTheDocument();
    expect(page().getByRole('button', { name: 'Start interview' })).toBeInTheDocument();
  });

  it('[TC-FE-INST-134] an archived institute hides every management action from its owner', async () => {
    setup({ archived: true });
    await settle();
    expect(page().queryByRole('button', { name: /Assign Interview/ })).not.toBeInTheDocument();
    expect(page().queryByRole('button', { name: 'Start interview' })).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-135] shows the empty state, and the error state with retry', async () => {
    const { user } = setup({ assignments: [] });
    await settle();
    expect(page().getByText('No interview assignments match these filters.')).toBeInTheDocument();
    server.use(http.get(`${API}/organizations/:id/interview-assignments`, () => fail(500, 'Assignments unavailable'), { once: true }));
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'completed');
    expect(await page().findByText('Assignments unavailable')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('No interview assignments match these filters.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-136] a company owner sees that interview assignments are institute-only', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteInterviewAssignmentsPage />, { path: `/organizations/${COMPANY.id}/institute/interview-assignments`, route: ROUTE });
    await settle();
    expect(page().getByText('Interview assignments are only available for institute organizations.')).toBeInTheDocument();
  });
});
