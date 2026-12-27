// QA-BL-140 regressions for the Interview Assignments page (M07). The list endpoint now returns
// studentName/templateName on each row, so names never depend on the roster lookup (capped at 100 active
// students); and when the roster is truncated the assign picker also searches the backend students list.
import { describe, expect, it } from 'vitest';
import { waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import InstituteInterviewAssignmentsPage from '../../pages/institute/InstituteInterviewAssignmentsPage';
import { renderWithProviders } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteStudent, StudentInterviewAssignment } from '../../api/instituteApi';
import { INST, field, instPath, instituteSession, makeAssignment, makeStudent, makeTemplate, page, pagination, recorder, settle, trackNetwork } from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/interview-assignments';
const FIRST_PAGE = [makeStudent(), makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: 'Rao', email: 'kiran@qa.example.com' })];
const BEYOND_100 = makeStudent({ id: 'st-0150', firstName: 'Zoya', lastName: 'Late', email: 'zoya@qa.example.com' });

function setup(opts: { rosterTotal: number; rows?: StudentInterviewAssignment[]; templatesFail?: boolean }) {
  instituteSession('owner');
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/:id/students`, async ({ request }) => {
      await rec.record(request);
      const search = new URL(request.url).searchParams.get('search');
      if (search) {
        const matches: InstituteStudent[] = [...FIRST_PAGE, BEYOND_100].filter((s) =>
          `${s.firstName} ${s.lastName} ${s.email}`.toLowerCase().includes(search.toLowerCase())
        );
        return ok({ students: matches, pagination: pagination(matches.length, 1, 100) });
      }
      return ok({ students: FIRST_PAGE, pagination: pagination(opts.rosterTotal, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/interview-templates`, () =>
      opts.templatesFail ? fail(500, 'Templates unavailable') : ok({ templates: [makeTemplate()], pagination: pagination(1, 1, 100) })
    ),
    http.get(`${API}/organizations/:id/interview-assignments`, () => {
      const rows = opts.rows ?? [];
      return ok({ assignments: rows, pagination: pagination(rows.length) });
    }),
    http.post(`${API}/organizations/:id/interview-assignments`, async ({ request }) => {
      const c = await rec.record(request);
      const ids = (c.body as { studentIds: string[] }).studentIds;
      return ok({ total: ids.length, assigned: ids.length, failed: 0, results: ids.map((studentId, i) => ({ studentId, status: 'assigned', assignmentId: `as-n${i}` })) });
    })
  );
  const view = renderWithProviders(<InstituteInterviewAssignmentsPage />, { path: instPath('/institute/interview-assignments'), route: ROUTE });
  return { ...view, rec, studentCalls: () => rec.find('GET', `/organizations/${INST}/students`) };
}

describe('InstituteInterviewAssignmentsPage names beyond the first 100 students (QA-BL-140)', () => {
  it('[TC-FE-INST-200] each row shows the student and template names returned on the row, even for a student outside the roster lookup and when the template lookup fails', async () => {
    setup({
      rosterTotal: 150,
      templatesFail: true,
      rows: [
        makeAssignment({ assignmentId: 'as-150', studentId: BEYOND_100.id, studentName: 'Zoya Late', templateName: 'Frontend Mock Round', instructions: 'Late roster row' }),
        makeAssignment({ assignmentId: 'as-1', studentId: 'st-1', studentName: 'Asha Student', templateName: 'Frontend Mock Round' }),
      ],
    });
    await settle();
    const late = page().getByText('Late roster row').closest('tr') as HTMLElement;
    expect(late).toHaveTextContent('Zoya Late');
    expect(late).toHaveTextContent('Frontend Mock Round');
    expect(late).not.toHaveTextContent(BEYOND_100.id);
    expect(page().queryByText('tp-1')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-201] with a truncated roster, the assign picker searches the backend so a student beyond the first 100 can be found, selected and assigned', async () => {
    const { user, rec, studentCalls } = setup({ rosterTotal: 150 });
    await settle();
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ })[0]);
    await user.selectOptions(field<HTMLSelectElement>('Template'), 'tp-1');
    const search = page().getByPlaceholderText('Search students');
    const picker = () => within(search.nextElementSibling as HTMLElement);
    await user.type(search, 'zoya');
    const zoya = await picker().findByRole('checkbox', { name: /Zoya Late/ });
    expect(studentCalls().at(-1)?.query).toEqual({ search: 'zoya', status: 'active', limit: '100' });
    await user.click(zoya);
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ }).at(-1) as HTMLElement);
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/interview-assignments`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/interview-assignments`)[0].body).toMatchObject({ templateId: 'tp-1', studentIds: [BEYOND_100.id] });
    expect(await page().findByText('Zoya Late: assigned')).toBeInTheDocument();
  });

  it('[TC-FE-INST-202] when the whole roster fits in the lookup, the picker filters locally and sends no search request', async () => {
    const { user, studentCalls } = setup({ rosterTotal: 2 });
    await settle();
    await user.click(page().getAllByRole('button', { name: /Assign Interview/ })[0]);
    const search = page().getByPlaceholderText('Search students');
    await user.type(search, 'kiran');
    await settle();
    expect(within(search.nextElementSibling as HTMLElement).getAllByRole('checkbox')).toHaveLength(1);
    expect(studentCalls().length).toBeGreaterThan(0);
    for (const call of studentCalls()) expect(call.query).toEqual({ limit: '100', status: 'active' });
  });
});
