// QA-5 (workstream A-3): the Interview Assignments "Filter by student" control is a server-backed,
// accessible combobox (ARIA combobox + listbox). The roster lookup is capped at 100 students per page, so the
// filter must search the backend students list to reach student #101 onwards.
import { describe, expect, it } from 'vitest';
import { waitFor, within } from '@testing-library/react';
import { delay, http } from 'msw';
import InstituteInterviewAssignmentsPage from '../../pages/institute/InstituteInterviewAssignmentsPage';
import { renderWithProviders } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteStudent } from '../../api/instituteApi';
import { INST, instPath, instituteSession, makeAssignment, makeStudent, makeTemplate, page, pagination, recorder, settle, trackNetwork } from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/interview-assignments';
const pad = (n: number) => String(n).padStart(3, '0');
// A 150-student roster: realistic synthetic names; student #150 is never in the first page of 100.
const ROSTER: InstituteStudent[] = Array.from({ length: 150 }, (_, i) =>
  makeStudent({
    id: `st-${pad(i + 1)}`,
    firstName: i + 1 === 150 ? 'Zara' : `Learner${pad(i + 1)}`,
    lastName: i + 1 === 150 ? 'Qureshi' : 'Sharma',
    email: `student${pad(i + 1)}@sunrise.qa.example.com`,
    enrollmentNumber: `ENR-${pad(i + 1)}`,
  })
);
const ZARA = ROSTER[149];

const matches = (s: InstituteStudent, term: string) =>
  [s.firstName, s.lastName, s.email, s.enrollmentNumber].some((v) => (v || '').toLowerCase().includes(term.toLowerCase()));

function setup(opts: { searchDelay?: (term: string) => number; searchFails?: boolean } = {}) {
  instituteSession('owner');
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/:id/students`, async ({ request }) => {
      await rec.record(request);
      const params = new URL(request.url).searchParams;
      const term = params.get('search') || '';
      const limit = Math.min(100, Number(params.get('limit') || 20));
      if (term && opts.searchFails) return fail(500, 'Student search unavailable');
      if (term && opts.searchDelay) await delay(opts.searchDelay(term));
      // Mirrors the backend: newest first is irrelevant here; a page is capped at `limit` (max 100).
      const all = term ? ROSTER.filter((s) => matches(s, term)) : ROSTER;
      return ok({ students: all.slice(0, limit), pagination: pagination(all.length, 1, limit) });
    }),
    http.get(`${API}/organizations/:id/interview-templates`, () => ok({ templates: [makeTemplate()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/interview-assignments`, async ({ request }) => {
      await rec.record(request);
      const studentId = new URL(request.url).searchParams.get('studentId');
      const rows = [
        makeAssignment({ assignmentId: 'as-1', studentId: 'st-001', studentName: 'Learner001 Sharma', instructions: 'First roster row' }),
        makeAssignment({ assignmentId: 'as-150', studentId: ZARA.id, studentName: 'Zara Qureshi', instructions: 'Late roster row' }),
      ].filter((a) => !studentId || a.studentId === studentId);
      return ok({ assignments: rows, pagination: pagination(rows.length) });
    })
  );
  const view = renderWithProviders(<InstituteInterviewAssignmentsPage />, { path: instPath('/institute/interview-assignments'), route: ROUTE });
  const combobox = () => page().getByRole('combobox', { name: 'Filter by student' });
  const searchCalls = () => rec.find('GET', `/organizations/${INST}/students`).filter((c) => c.query.search !== undefined);
  const listCalls = () => rec.find('GET', `/organizations/${INST}/interview-assignments`);
  return { ...view, rec, combobox, searchCalls, listCalls };
}

describe('Interview Assignments student filter — server-backed searchable combobox (QA-5)', () => {
  it('[TC-QA5A-INST-020] the filter is a labelled ARIA combobox that owns a listbox; it is collapsed until used and issues no extra request on load', async () => {
    const { combobox, rec } = setup();
    await settle();
    const input = combobox();
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).toHaveAttribute('aria-autocomplete', 'list');
    expect(input).toHaveAttribute('placeholder', 'All students');
    const listId = input.getAttribute('aria-controls');
    expect(listId).toBeTruthy();
    expect(document.getElementById(listId!)).toBeNull();
    // Only the page's own roster lookup ran (limit 100, unchanged); the combobox waits until it is opened.
    expect(rec.find('GET', `/organizations/${INST}/students`).every((c) => c.query.limit === '100' && c.query.search === undefined)).toBe(true);
    expect(input.tagName).toBe('INPUT');
    // The template and status filters are unchanged native selects.
    expect(page().getByLabelText('Filter by template').tagName).toBe('SELECT');
  });

  it('[TC-QA5A-INST-021] a roster of 150: student #150 (beyond the first 100) is found by a server search and used to filter assignments by studentId', async () => {
    const { user, combobox, searchCalls, listCalls } = setup();
    await settle();
    await user.click(combobox());
    expect(combobox()).toHaveAttribute('aria-expanded', 'true');
    const listbox = await page().findByRole('listbox', { name: 'Filter by student' });
    // Browsing without a term shows a page and says the roster is larger than what is listed.
    expect(await page().findByText('Showing 20 of 150 students. Type a name or email to narrow the list.')).toBeInTheDocument();
    expect(within(listbox).queryByRole('option', { name: /Zara Qureshi/ })).not.toBeInTheDocument();

    await user.type(combobox(), 'qureshi');
    const zara = await within(listbox).findByRole('option', { name: /Zara Qureshi/ });
    expect(searchCalls().at(-1)?.query).toEqual({ search: 'qureshi', status: 'active', limit: '20' });
    expect(zara).toHaveAttribute('aria-selected', 'false');

    await user.click(zara);
    await waitFor(() => expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', studentId: ZARA.id }));
    expect(combobox()).toHaveAttribute('aria-expanded', 'false');
    expect(combobox()).toHaveValue('Zara Qureshi');
    expect(await page().findByText('Late roster row')).toBeInTheDocument();
    await waitFor(() => expect(page().queryByText('First roster row')).not.toBeInTheDocument());
  });

  it('[TC-QA5A-INST-022] keyboard: ArrowDown/ArrowUp move the active option (aria-activedescendant), Enter picks it, Escape closes without changing the filter', async () => {
    const { user, combobox, listCalls } = setup();
    await settle();
    combobox().focus();
    await user.keyboard('{ArrowDown}');
    expect(combobox()).toHaveAttribute('aria-expanded', 'true');
    await user.type(combobox(), 'student150');
    const listbox = await page().findByRole('listbox');
    await within(listbox).findByRole('option', { name: /Zara Qureshi/ });
    await waitFor(() => expect(within(listbox).getAllByRole('option')).toHaveLength(2));

    await user.keyboard('{ArrowDown}');
    const allOption = within(listbox).getByRole('option', { name: 'All students' });
    expect(combobox()).toHaveAttribute('aria-activedescendant', allOption.id);
    await user.keyboard('{ArrowDown}');
    const zaraOption = within(listbox).getByRole('option', { name: /Zara Qureshi/ });
    expect(combobox()).toHaveAttribute('aria-activedescendant', zaraOption.id);
    await user.keyboard('{ArrowUp}{ArrowDown}');
    expect(combobox()).toHaveAttribute('aria-activedescendant', zaraOption.id);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', studentId: ZARA.id }));
    expect(combobox()).toHaveValue('Zara Qureshi');
    expect(combobox()).toHaveFocus();

    // Reopen, type something else, then Escape: the list closes and the filter (and shown name) is unchanged.
    const before = listCalls().length;
    await user.keyboard('{ArrowDown}');
    await user.type(combobox(), 'learner00');
    await user.keyboard('{Escape}');
    expect(combobox()).toHaveAttribute('aria-expanded', 'false');
    expect(page().queryByRole('listbox')).not.toBeInTheDocument();
    expect(combobox()).toHaveValue('Zara Qureshi');
    await settle();
    expect(listCalls()).toHaveLength(before);
  });

  it('[TC-QA5A-INST-023] the clear button (and the "All students" option) removes the filter and returns focus to the input', async () => {
    const { user, combobox, listCalls } = setup();
    await settle();
    expect(page().queryByRole('button', { name: 'Clear filter by student' })).not.toBeInTheDocument();
    await user.click(combobox());
    await user.type(combobox(), 'zara');
    await user.click(await page().findByRole('option', { name: /Zara Qureshi/ }));
    await waitFor(() => expect(listCalls().at(-1)?.query.studentId).toBe(ZARA.id));

    await user.click(page().getByRole('button', { name: 'Clear filter by student' }));
    await waitFor(() => expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20' }));
    expect(combobox()).toHaveValue('');
    expect(combobox()).toHaveFocus();
    expect(page().queryByRole('button', { name: 'Clear filter by student' })).not.toBeInTheDocument();

    // Select again, then clear through the listbox's own "All students" option.
    await user.click(combobox());
    await user.type(combobox(), 'zara');
    await user.click(await page().findByRole('option', { name: /Zara Qureshi/ }));
    await waitFor(() => expect(listCalls().at(-1)?.query.studentId).toBe(ZARA.id));
    await user.click(combobox());
    const all = await page().findByRole('option', { name: 'All students' });
    expect(within(page().getByRole('listbox')).getByRole('option', { name: /Zara Qureshi/ })).toHaveAttribute('aria-selected', 'true');
    await user.click(all);
    await waitFor(() => expect(listCalls().at(-1)?.query).toEqual({ page: '1', limit: '20' }));
  });

  it('[TC-QA5A-INST-024] typing is debounced into one request, and a slow stale response never overwrites the newer results', async () => {
    // "learner" answers slowly, "qureshi" answers at once; the stale "learner" results arrive last and must be dropped.
    const { user, combobox, searchCalls } = setup({ searchDelay: (term) => (term === 'learner' ? 700 : 0) });
    await settle();
    await user.click(combobox());
    await user.type(combobox(), 'learner');
    // Debounce: one request for the whole word, not one per keystroke.
    await waitFor(() => expect(searchCalls().map((c) => c.query.search)).toEqual(['learner']));
    // Before the slow "learner" response lands, refine the query.
    await user.clear(combobox());
    await user.type(combobox(), 'qureshi');
    const listbox = await page().findByRole('listbox');
    await within(listbox).findByRole('option', { name: /Zara Qureshi/ });
    // Let the slow, stale response arrive.
    await new Promise((r) => setTimeout(r, 900));
    await settle();
    expect(searchCalls().map((c) => c.query.search)).toEqual(['learner', 'qureshi']);
    const options = within(listbox).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['All students', expect.stringContaining('Zara Qureshi')]);
    expect(within(listbox).queryByRole('option', { name: /Learner001/ })).not.toBeInTheDocument();
  });

  it('[TC-QA5A-INST-025] a failed search is reported inside the popup and leaves the current filter untouched', async () => {
    const { user, combobox, listCalls } = setup({ searchFails: true });
    await settle();
    const before = listCalls().length;
    await user.click(combobox());
    await user.type(combobox(), 'zara');
    expect(await page().findByText("Couldn't search students. Try again.")).toHaveAttribute('role', 'status');
    expect(within(page().getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    await user.keyboard('{Escape}');
    await settle();
    expect(listCalls()).toHaveLength(before);
  });

  it('[TC-QA5A-INST-026] a search with no match shows an empty-state message', async () => {
    const { user, combobox } = setup();
    await settle();
    await user.click(combobox());
    await user.type(combobox(), 'nobody-by-this-name');
    expect(await page().findByText('No students match this search.')).toBeInTheDocument();
  });
});
