import { describe, expect, it } from 'vitest';
import { waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import StudentDashboardPage from '../../pages/student/StudentDashboardPage';
import StudentAssignmentsPage from '../../pages/student/StudentAssignmentsPage';
import StudentAssignmentDetailPage from '../../pages/student/StudentAssignmentDetailPage';
import StudentAssignmentResultPage from '../../pages/student/StudentAssignmentResultPage';
import StudentHistoryPage from '../../pages/student/StudentHistoryPage';
import StudentReadinessPage from '../../pages/student/StudentReadinessPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, INSTITUTE, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type {
  StudentAssignmentRow,
  StudentDashboardBlock,
  StudentHistoryRow,
  StudentReadinessRow,
  UpcomingAssignment,
} from '../../api/studentPortalApi';
import type { InterviewReport } from '../../api/interviewApi';
import { TS, makeReport, page, pagination, recorder, settle, trackNetwork } from './helpers';

trackNetwork();

const ORG_A = { id: INSTITUTE.id, name: INSTITUTE.name };
const ORG_B = { id: 'org-inst-lakeside', name: 'Lakeside Polytechnic' };
const DUE = '2027-01-15T00:00:00.000Z';
const date = (v: string) => new Date(v).toLocaleDateString();
const dateTime = (v: string) => new Date(v).toLocaleString();

const upcoming = (o: Partial<UpcomingAssignment> = {}): UpcomingAssignment => ({
  assignmentId: 'as-1',
  templateId: 'tp-1',
  templateName: 'Frontend Mock Round',
  status: 'assigned',
  dueAt: DUE,
  ...o,
});

const block = (o: Partial<StudentDashboardBlock> = {}): StudentDashboardBlock => ({
  organization: ORG_A,
  student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
  summary: { totalAssignments: 6, pending: 2, inProgress: 1, completed: 3, overdue: 1 },
  upcomingAssignments: [],
  ...o,
});

const row = (o: Partial<StudentAssignmentRow> = {}): StudentAssignmentRow => ({
  assignmentId: 'as-1',
  organization: ORG_A,
  student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
  template: { id: 'tp-1', name: 'Frontend Mock Round' },
  dueAt: DUE,
  status: 'assigned',
  createdAt: TS,
  ...o,
});

interface PortalOptions {
  dashboards?: StudentDashboardBlock[];
  dashboardFails?: boolean;
  assignments?: StudentAssignmentRow[];
  assignmentsTotal?: number;
  detail?: StudentAssignmentRow;
  startDelayMs?: number;
  startError?: { status: number; message: string };
  sessionError?: { status: number; message: string };
}

/** Signs a student in and serves the student-portal endpoints with recording. */
function setupPortal(opts: PortalOptions = {}) {
  SESSIONS.STUDENT();
  const rec = recorder();
  const dashboards = opts.dashboards ?? [block()];
  server.use(
    http.get(`${API}/student-portal/dashboard`, async ({ request }) => {
      await rec.record(request);
      if (opts.dashboardFails) return fail(500, 'Dashboard service unavailable');
      return ok({ dashboards });
    }),
    http.get(`${API}/student-portal/assignments`, async ({ request }) => {
      await rec.record(request);
      const list = opts.assignments ?? [];
      return ok({ assignments: list, pagination: pagination(opts.assignmentsTotal ?? list.length, 1, 20) });
    }),
    http.get(`${API}/student-portal/assignments/:assignmentId`, async ({ request, params }) => {
      await rec.record(request);
      if (!opts.detail) return fail(404, 'Assignment not found');
      return ok({ assignment: { ...opts.detail, assignmentId: String(params.assignmentId) } });
    }),
    http.post(`${API}/student-portal/assignments/:assignmentId/start`, async ({ request, params }) => {
      await rec.record(request);
      if (opts.startDelayMs) await new Promise((r) => setTimeout(r, opts.startDelayMs));
      if (opts.startError) return fail(opts.startError.status, opts.startError.message);
      return ok({ ...row({ assignmentId: String(params.assignmentId), status: 'in_progress' }), interviewId: 'iv-started', session: {} });
    }),
    http.get(`${API}/student-portal/assignments/:assignmentId/session`, async ({ request, params }) => {
      await rec.record(request);
      if (opts.sessionError) return fail(opts.sessionError.status, opts.sessionError.message);
      return ok({ ...row({ assignmentId: String(params.assignmentId), status: 'in_progress' }), interviewId: 'iv-resumed', session: {} });
    })
  );
  return rec;
}

const renderDashboard = () => renderWithProviders(<StudentDashboardPage />, { path: '/student', route: '/student' });
const renderAssignments = (search = '') =>
  renderWithProviders(<StudentAssignmentsPage />, { path: `/student/assignments${search}`, route: '/student/assignments' });
const renderDetail = (id = 'as-1') =>
  renderWithProviders(<StudentAssignmentDetailPage />, { path: `/student/assignments/${id}`, route: '/student/assignments/:assignmentId' });

const accentButtons = () => page().queryAllByRole('button').filter((b) => b.classList.contains('btn-accent'));
const nextUpCard = () => {
  const accent = accentButtons();
  expect(accent).toHaveLength(1);
  const section = accent[0].closest('section');
  expect(section).not.toBeNull();
  return within(section as HTMLElement);
};

// ---------------------------------------------------------------------------
// Student dashboard
// ---------------------------------------------------------------------------

describe('Student dashboard', () => {
  it('[TC-FE-STU-001] greets the student by the real first name from their linked student record once loaded', async () => {
    setupPortal({ dashboards: [block({ student: { id: 'stu-1', firstName: 'Meera', lastName: 'Iyer' } })] });
    renderDashboard();
    expect(page().getByRole('heading', { level: 1 })).toHaveTextContent('Student Portal');
    expect(await page().findByRole('heading', { level: 1, name: 'Hi, Meera' })).toBeInTheDocument();
    await settle();
    expect(page().getByText(/Meera Iyer/)).toBeInTheDocument();
  });

  it('[TC-FE-STU-002] shows the not-linked empty state, the generic title and no next-up card when the student has no institutes', async () => {
    setupPortal({ dashboards: [] });
    renderDashboard();
    expect(await page().findByText('No institute interviews yet')).toBeInTheDocument();
    expect(page().getByRole('heading', { level: 1 })).toHaveTextContent('Student Portal');
    expect(accentButtons()).toHaveLength(0);
    expect(page().queryByRole('button', { name: /Start interview|Resume interview/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-003] next-up prefers the first in-progress interview over an earlier assigned one and renders exactly one accent Resume button (UI-5)', async () => {
    setupPortal({
      dashboards: [
        block({ upcomingAssignments: [upcoming({ assignmentId: 'as-a', templateName: 'Aptitude Round' })] }),
        block({
          organization: ORG_B,
          upcomingAssignments: [upcoming({ assignmentId: 'as-b', templateName: 'System Design Round', status: 'in_progress', interviewId: 'iv-b' })],
        }),
      ],
    });
    renderDashboard();
    await page().findByText('System Design Round', { selector: 'h2' });
    await settle();
    const card = nextUpCard();
    expect(card.getByText(/Continue where you left off/)).toHaveTextContent(`Continue where you left off · ${ORG_B.name}`);
    expect(card.getByRole('button', { name: 'Resume interview' })).toHaveClass('btn-accent');
    expect(card.queryByRole('button', { name: 'Start interview' })).not.toBeInTheDocument();
    expect(card.getByText(`Due ${date(DUE)}`)).toBeInTheDocument();
  });

  it('[TC-FE-STU-004] next-up falls back to the first assigned interview with a single accent Start button (UI-5)', async () => {
    setupPortal({
      dashboards: [
        block({
          upcomingAssignments: [
            upcoming({ assignmentId: 'as-done', templateName: 'Old Round', status: 'completed', interviewId: 'iv-old' }),
            upcoming({ assignmentId: 'as-next', templateName: null, dueAt: undefined }),
            upcoming({ assignmentId: 'as-later', templateName: 'Later Round' }),
          ],
        }),
      ],
    });
    renderDashboard();
    await page().findByRole('button', { name: 'Start interview' });
    await settle();
    const card = nextUpCard();
    expect(card.getByText(/Next assigned interview/)).toHaveTextContent(`Next assigned interview · ${ORG_A.name}`);
    expect(card.getByRole('heading', { level: 2 })).toHaveTextContent('Interview');
    expect(card.queryByText(/^Due /)).not.toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Start interview' })).toHaveClass('btn-accent');
  });

  it('[TC-FE-STU-005] shows no next-up card and no accent button when only completed or cancelled interviews remain', async () => {
    setupPortal({
      dashboards: [
        block({
          upcomingAssignments: [
            upcoming({ assignmentId: 'as-c', status: 'completed', interviewId: 'iv-c' }),
            upcoming({ assignmentId: 'as-x', templateName: 'Cancelled Round', status: 'cancelled' }),
          ],
        }),
      ],
    });
    renderDashboard();
    await page().findByText('Cancelled Round');
    await settle();
    expect(accentButtons()).toHaveLength(0);
    expect(page().queryByText(/Next assigned interview|Continue where you left off/)).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-006] Start interview in the next-up card starts the assignment and opens the new interview', async () => {
    const rec = setupPortal({ dashboards: [block({ upcomingAssignments: [upcoming({ assignmentId: 'as-7' })] })] });
    const { user } = renderDashboard();
    await user.click(await page().findByRole('button', { name: 'Start interview' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-started'));
    expect(rec.find('POST', '/student-portal/assignments/as-7/start')).toHaveLength(1);
  });

  it('[TC-FE-STU-007] Resume interview with a known interview id navigates straight to it without calling the API', async () => {
    const rec = setupPortal({
      dashboards: [block({ upcomingAssignments: [upcoming({ assignmentId: 'as-8', status: 'in_progress', interviewId: 'iv-known' })] })],
    });
    const { user } = renderDashboard();
    await user.click(await page().findByRole('button', { name: 'Resume interview' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-known'));
    expect(rec.find('POST', /\/start$/)).toHaveLength(0);
    expect(rec.find('GET', /\/session$/)).toHaveLength(0);
  });

  it('[TC-FE-STU-008] Resume interview without an interview id looks up the session first', async () => {
    const rec = setupPortal({
      dashboards: [block({ upcomingAssignments: [upcoming({ assignmentId: 'as-9', status: 'in_progress' })] })],
    });
    const { user } = renderDashboard();
    await user.click(await page().findByRole('button', { name: 'Resume interview' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-resumed'));
    expect(rec.find('GET', '/student-portal/assignments/as-9/session')).toHaveLength(1);
    expect(rec.find('POST', /\/start$/)).toHaveLength(0);
  });

  it('[TC-FE-STU-009] a start failure (insufficient institute credits) shows the backend message and keeps the student on the dashboard', async () => {
    setupPortal({
      dashboards: [block({ upcomingAssignments: [upcoming()] })],
      startError: { status: 402, message: 'Your institute has no interview credits left' },
    });
    const { user } = renderDashboard();
    const start = await page().findByRole('button', { name: 'Start interview' });
    await user.click(start);
    expect(await page().findByRole('alert')).toHaveTextContent('Your institute has no interview credits left');
    expect(currentLocation()).toBe('/student');
    expect(start).toBeEnabled();
  });

  it('[TC-FE-STU-010] disables the Start button while the start request is in flight so a double click starts only once', async () => {
    const rec = setupPortal({ dashboards: [block({ upcomingAssignments: [upcoming({ assignmentId: 'as-slow' })] })], startDelayMs: 150 });
    const { user } = renderDashboard();
    const start = await page().findByRole('button', { name: 'Start interview' });
    await settle();
    await user.click(start);
    await waitFor(() => expect(start).toBeDisabled());
    await user.click(start);
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-started'));
    expect(rec.find('POST', '/student-portal/assignments/as-slow/start')).toHaveLength(1);
  });

  it('[TC-FE-STU-011] renders one block per linked institute with its summary counts and identity line', async () => {
    setupPortal({
      dashboards: [
        block(),
        block({
          organization: ORG_B,
          student: { id: 'stu-2', firstName: 'Asha' },
          summary: { totalAssignments: 9, pending: 4, inProgress: 0, completed: 5, overdue: 0 },
        }),
      ],
    });
    renderDashboard();
    const headingB = await page().findByRole('heading', { level: 2, name: ORG_B.name });
    await settle();
    const cardA = within(page().getByRole('heading', { level: 2, name: ORG_A.name }).closest('.card') as HTMLElement);
    const cardB = within(headingB.closest('.card') as HTMLElement);
    const tiles = (card: typeof cardA) =>
      Object.fromEntries(
        card.getAllByText(/^(Total|Pending|In Progress|Completed|Overdue)$/).map((label) => [label.textContent, label.previousElementSibling?.textContent])
      );
    expect(tiles(cardA)).toEqual({ Total: '6', Pending: '2', 'In Progress': '1', Completed: '3', Overdue: '1' });
    expect(tiles(cardB)).toEqual({ Total: '9', Pending: '4', 'In Progress': '0', Completed: '5', Overdue: '0' });
    expect(cardA.getByText('Asha Student · ENR-001')).toBeInTheDocument();
    expect(cardB.getByText(/^Asha\s*$/)).toBeInTheDocument();
  });

  it('[TC-FE-STU-012] each upcoming row offers the action that matches its status (Start, Resume, Result, none for cancelled)', async () => {
    setupPortal({
      dashboards: [
        block({
          upcomingAssignments: [
            upcoming({ assignmentId: 'r-assigned', templateName: 'Row Assigned' }),
            upcoming({ assignmentId: 'r-progress', templateName: 'Row Progress', status: 'in_progress', interviewId: 'iv-p' }),
            upcoming({ assignmentId: 'r-done', templateName: 'Row Done', status: 'completed', interviewId: 'iv-d' }),
            upcoming({ assignmentId: 'r-cancel', templateName: 'Row Cancelled', status: 'cancelled' }),
          ],
        }),
      ],
    });
    renderDashboard();
    await page().findByText('Row Cancelled');
    await settle();
    const rowOf = (name: string) => within(page().getByText(name, { selector: 'h3' }).parentElement?.parentElement?.parentElement as HTMLElement);
    const actions = (name: string) => rowOf(name).getAllByRole('button').map((b) => b.textContent?.trim());
    expect(actions('Row Assigned')).toEqual(['View', 'Start']);
    expect(actions('Row Progress')).toEqual(['View', 'Resume']);
    expect(actions('Row Done')).toEqual(['View', 'Result']);
    expect(actions('Row Cancelled')).toEqual(['View']);
    expect(rowOf('Row Progress').getByText('in progress')).toHaveClass('badge-warning');
    expect(rowOf('Row Done').getByText('completed')).toHaveClass('badge-success');
  });

  it('[TC-FE-STU-013] row Result opens the result page and row View opens the assignment detail', async () => {
    setupPortal({
      dashboards: [block({ upcomingAssignments: [upcoming({ assignmentId: 'r-done', templateName: 'Row Done', status: 'completed', interviewId: 'iv-d' })] })],
    });
    const first = renderDashboard();
    await first.user.click(await page().findByRole('button', { name: 'Result' }));
    expect(currentLocation()).toBe('/student/assignments/r-done/result');
    first.unmount();
    const second = renderDashboard();
    await second.user.click(await page().findByRole('button', { name: 'View' }));
    expect(currentLocation()).toBe('/student/assignments/r-done');
  });

  it('[TC-FE-STU-014] View details in the next-up card opens that assignment detail page', async () => {
    setupPortal({
      dashboards: [block({ organization: ORG_B, upcomingAssignments: [upcoming({ assignmentId: 'as-n' })] })],
    });
    const { user } = renderDashboard();
    await user.click(await page().findByRole('button', { name: 'View details' }));
    expect(currentLocation()).toBe('/student/assignments/as-n');
  });

  it('[TC-FE-STU-015] View All Assignments narrows the assignments list to that institute', async () => {
    setupPortal({ dashboards: [block(), block({ organization: ORG_B })] });
    const { user } = renderDashboard();
    await page().findByRole('heading', { level: 2, name: ORG_B.name });
    await settle();
    const cardB = within(page().getByRole('heading', { level: 2, name: ORG_B.name }).closest('.card') as HTMLElement);
    await user.click(cardB.getByRole('button', { name: /View All Assignments/ }));
    expect(currentLocation()).toBe(`/student/assignments?organizationId=${ORG_B.id}`);
  });

  it('[TC-FE-STU-016] shows "No upcoming assignments right now." for an institute with nothing upcoming', async () => {
    setupPortal({ dashboards: [block({ upcomingAssignments: [] })] });
    renderDashboard();
    expect(await page().findByText('No upcoming assignments right now.')).toBeInTheDocument();
    expect(accentButtons()).toHaveLength(0);
  });

  it('[TC-FE-STU-017] a dashboard failure shows an error with Try Again, which recovers once the API is back', async () => {
    let failing = true;
    SESSIONS.STUDENT();
    server.use(
      http.get(`${API}/student-portal/dashboard`, () =>
        failing ? fail(500, 'Dashboard service unavailable') : ok({ dashboards: [block({ upcomingAssignments: [upcoming()] })] })
      )
    );
    const { user } = renderDashboard();
    expect(await page().findByText("Couldn't load your dashboard")).toBeInTheDocument();
    expect(page().getByText('Dashboard service unavailable')).toBeInTheDocument();
    expect(page().getByRole('heading', { level: 1 })).toHaveTextContent('Student Portal');
    expect(accentButtons()).toHaveLength(0);
    failing = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByRole('heading', { level: 1, name: 'Hi, Asha' })).toBeInTheDocument();
    expect(page().getByRole('button', { name: 'Start interview' })).toBeInTheDocument();
  });

  it('[TC-FE-STU-018] does not advertise unsupported features such as streaks, practice packs or personal credits', async () => {
    setupPortal({ dashboards: [block({ upcomingAssignments: [upcoming()] })] });
    renderDashboard();
    await page().findByRole('button', { name: 'Start interview' });
    await settle();
    const text = page().getByRole('heading', { level: 1 }).closest('main')?.textContent ?? '';
    expect(text).not.toMatch(/streak/i);
    expect(text).not.toMatch(/practice pack/i);
    expect(text).not.toMatch(/credit/i);
  });
});

// ---------------------------------------------------------------------------
// Student assignments list
// ---------------------------------------------------------------------------

describe('Student assignments list', () => {
  const LIST = [
    row({ assignmentId: 'l-1', template: { id: 'tp-1', name: 'Aptitude Round' } }),
    row({ assignmentId: 'l-2', organization: ORG_B, template: null, status: 'in_progress', dueAt: undefined }),
    row({ assignmentId: 'l-3', template: { id: 'tp-3', name: 'HR Round' }, status: 'completed', interviewId: 'iv-3' }),
    row({ assignmentId: 'l-4', template: { id: 'tp-4', name: 'Dropped Round' }, status: 'cancelled' }),
  ];
  const rowOf = (text: string) => {
    const r = page()
      .getAllByRole('row')
      .find((tr) => within(tr).queryByText(text));
    expect(r).toBeDefined();
    return within(r as HTMLElement);
  };

  it('[TC-FE-STU-019] lists assignments across institutes with template, status, due date and status-specific actions', async () => {
    const rec = setupPortal({ dashboards: [block(), block({ organization: ORG_B })], assignments: LIST });
    renderAssignments();
    await page().findByText('Aptitude Round');
    await settle();
    expect(rowOf('Aptitude Round').getByText(date(DUE))).toBeInTheDocument();
    // Missing template and missing due date both fall back to an em dash.
    expect(rowOf(ORG_B.name).getAllByText('—', { selector: 'td' })).toHaveLength(2);
    expect(rowOf(ORG_B.name).getByText('in progress')).toBeInTheDocument();
    const actions = (text: string) => rowOf(text).getAllByRole('button').map((b) => b.textContent?.trim());
    expect(actions('Aptitude Round')).toEqual(['View', 'Start']);
    expect(actions(ORG_B.name)).toEqual(['View', 'Resume']);
    expect(actions('HR Round')).toEqual(['View', 'Result']);
    expect(actions('Dropped Round')).toEqual(['View']);
    const last = rec.find('GET', '/student-portal/assignments').at(-1);
    expect(last?.query).toEqual({ page: '1', limit: '20' });
  });

  it('[TC-FE-STU-020] an organizationId in the URL narrows the request and preselects that institute in the filter', async () => {
    const rec = setupPortal({ dashboards: [block(), block({ organization: ORG_B })], assignments: [LIST[1]] });
    renderAssignments(`?organizationId=${ORG_B.id}`);
    await page().findByText(ORG_B.name, { selector: 'td' });
    await settle();
    const [orgSelect] = page().getAllByRole('combobox') as HTMLSelectElement[];
    expect(orgSelect.value).toBe(ORG_B.id);
    expect(within(orgSelect).getAllByRole('option').map((o) => o.textContent)).toEqual(['All institutes', ORG_A.name, ORG_B.name]);
    expect(rec.find('GET', '/student-portal/assignments').every((c) => c.query.organizationId === ORG_B.id)).toBe(true);
  });

  it('[TC-FE-STU-021] choosing a status writes it to the URL and refetches with that status', async () => {
    const rec = setupPortal({ assignments: LIST });
    const { user } = renderAssignments();
    await page().findByText('Aptitude Round');
    await settle();
    const [, statusSelect] = page().getAllByRole('combobox');
    await user.selectOptions(statusSelect, 'completed');
    await waitFor(() => expect(currentLocation()).toBe('/student/assignments?status=completed'));
    await settle();
    expect(rec.find('GET', '/student-portal/assignments').at(-1)?.query).toEqual({ status: 'completed', page: '1', limit: '20' });
  });

  it('[TC-FE-STU-022] choosing "All institutes" removes the institute filter from the URL and the request', async () => {
    const rec = setupPortal({ dashboards: [block(), block({ organization: ORG_B })], assignments: LIST });
    const { user } = renderAssignments(`?organizationId=${ORG_B.id}&status=assigned`);
    await page().findByText('Aptitude Round');
    await settle();
    const [orgSelect] = page().getAllByRole('combobox');
    await user.selectOptions(orgSelect, '');
    await waitFor(() => expect(currentLocation()).toBe('/student/assignments?status=assigned'));
    await settle();
    expect(rec.find('GET', '/student-portal/assignments').at(-1)?.query).toEqual({ status: 'assigned', page: '1', limit: '20' });
  });

  it('[TC-FE-STU-023] Start on an assigned row starts it and opens the interview', async () => {
    const rec = setupPortal({ assignments: LIST });
    const { user } = renderAssignments();
    await page().findByText('Aptitude Round');
    await settle();
    await user.click(rowOf('Aptitude Round').getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-started'));
    expect(rec.find('POST', '/student-portal/assignments/l-1/start')).toHaveLength(1);
  });

  it('[TC-FE-STU-024] Resume on an in-progress row uses the known interview id, or looks up the session when it is missing', async () => {
    const rec = setupPortal({ assignments: LIST });
    const { user, unmount } = renderAssignments();
    await page().findByText('Aptitude Round');
    await settle();
    await user.click(rowOf(ORG_B.name).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-resumed'));
    expect(rec.find('GET', '/student-portal/assignments/l-2/session')).toHaveLength(1);
    unmount();

    const rec2 = setupPortal({ assignments: [row({ assignmentId: 'l-9', status: 'in_progress', interviewId: 'iv-direct' })] });
    const second = renderAssignments();
    await page().findByRole('button', { name: 'Resume' });
    await settle();
    await second.user.click(page().getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-direct'));
    expect(rec2.find('GET', /\/session$/)).toHaveLength(0);
  });

  it('[TC-FE-STU-025] a failed start shows the backend message above the list and does not navigate', async () => {
    setupPortal({ assignments: LIST, startError: { status: 409, message: 'This assignment is past its due date' } });
    const { user } = renderAssignments();
    await page().findByText('Aptitude Round');
    await settle();
    await user.click(rowOf('Aptitude Round').getByRole('button', { name: 'Start' }));
    expect(await page().findByRole('alert')).toHaveTextContent('This assignment is past its due date');
    expect(currentLocation()).toBe('/student/assignments');
    expect(page().getByText('Aptitude Round')).toBeInTheDocument();
  });

  it('[TC-FE-STU-026] a failed session lookup on Resume shows its message', async () => {
    setupPortal({ assignments: LIST, sessionError: { status: 404, message: 'Interview session not found' } });
    const { user } = renderAssignments();
    await page().findByText('Aptitude Round');
    await settle();
    await user.click(rowOf(ORG_B.name).getByRole('button', { name: 'Resume' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Interview session not found');
    expect(currentLocation()).toBe('/student/assignments');
  });

  it('[TC-FE-STU-027] View and Result buttons open the detail and result pages', async () => {
    setupPortal({ assignments: LIST });
    const first = renderAssignments();
    await page().findByText('HR Round');
    await settle();
    await first.user.click(rowOf('HR Round').getByRole('button', { name: 'Result' }));
    expect(currentLocation()).toBe('/student/assignments/l-3/result');
    first.unmount();
    const second = renderAssignments();
    await page().findByText('HR Round');
    await settle();
    await second.user.click(rowOf('Aptitude Round').getByRole('button', { name: 'View' }));
    expect(currentLocation()).toBe('/student/assignments/l-1');
  });

  it('[TC-FE-STU-028] paginates 20 per page with page/total text and boundary-disabled buttons', async () => {
    const rec = setupPortal({ assignments: LIST, assignmentsTotal: 45 });
    const { user } = renderAssignments();
    expect(await page().findByText(/Page 1 of 3/)).toHaveTextContent('Page 1 of 3 · 45 total');
    await settle();
    expect(page().getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await page().findByText(/Page 2 of 3/);
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await page().findByText(/Page 3 of 3/);
    await settle();
    expect(page().getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(rec.find('GET', '/student-portal/assignments').map((c) => c.query.page)).toEqual(expect.arrayContaining(['1', '2', '3']));
  });

  it('[TC-FE-STU-029] shows the filtered empty state without pagination when nothing matches', async () => {
    setupPortal({ assignments: [] });
    renderAssignments('?status=cancelled');
    expect(await page().findByText('No assignments match these filters.')).toBeInTheDocument();
    expect(page().queryByText(/Page 1 of/)).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-030] a list failure shows the error and Try Again reloads it', async () => {
    let failing = true;
    SESSIONS.STUDENT();
    server.use(
      http.get(`${API}/student-portal/assignments`, () =>
        failing ? fail(503, 'Assignments temporarily unavailable') : ok({ assignments: [row()], pagination: pagination(1) })
      )
    );
    const { user } = renderAssignments();
    expect(await page().findByText("Couldn't load assignments")).toBeInTheDocument();
    expect(page().getByText('Assignments temporarily unavailable')).toBeInTheDocument();
    failing = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('Frontend Mock Round')).toBeInTheDocument();
  });

  it('[TC-FE-STU-031] a dashboard failure is non-fatal: the list still loads and the institute filter only offers "All institutes"', async () => {
    setupPortal({ dashboardFails: true, assignments: LIST });
    renderAssignments();
    expect(await page().findByText('Aptitude Round')).toBeInTheDocument();
    await settle();
    const [orgSelect] = page().getAllByRole('combobox');
    expect(within(orgSelect).getAllByRole('option').map((o) => o.textContent)).toEqual(['All institutes']);
    expect(page().queryByText("Couldn't load assignments")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Student assignment detail
// ---------------------------------------------------------------------------

describe('Student assignment detail', () => {
  it('[TC-FE-STU-032] shows template, institute, student with enrollment number, dates, status badge and instructions', async () => {
    setupPortal({ detail: row({ instructions: 'Use a quiet room.\nKeep your camera on.' }) });
    renderDetail('as-1');
    expect(await page().findByRole('heading', { level: 1, name: 'Frontend Mock Round' })).toBeInTheDocument();
    await settle();
    expect(page().getByText(ORG_A.name)).toBeInTheDocument();
    expect(page().getByText('Asha Student (ENR-001)')).toBeInTheDocument();
    expect(page().getByText(dateTime(DUE))).toBeInTheDocument();
    expect(page().getByText(dateTime(TS))).toBeInTheDocument();
    expect(page().getByText('assigned')).toHaveClass('badge-info');
    expect(page().getByText(/Use a quiet room\./)).toHaveTextContent('Use a quiet room. Keep your camera on.');
    expect(page().getByRole('link', { name: /Back to Assignments/ })).toHaveAttribute('href', '/student/assignments');
  });

  it('[TC-FE-STU-033] falls back to "Interview Assignment" and "—" when the template and due date are missing, and hides empty instructions', async () => {
    setupPortal({ detail: row({ template: null, dueAt: undefined, instructions: undefined }) });
    renderDetail('as-1');
    expect(await page().findByRole('heading', { level: 1, name: 'Interview Assignment' })).toBeInTheDocument();
    expect(page().getByText('—')).toBeInTheDocument();
    expect(page().queryByText('Instructions')).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-034] Start Interview starts the assignment, shows "Starting..." while pending, and opens the interview', async () => {
    const rec = setupPortal({ detail: row(), startDelayMs: 120 });
    const { user } = renderDetail('as-42');
    await user.click(await page().findByRole('button', { name: 'Start Interview' }));
    const pending = await page().findByRole('button', { name: 'Starting...' });
    expect(pending).toBeDisabled();
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-started'));
    expect(rec.find('POST', '/student-portal/assignments/as-42/start')).toHaveLength(1);
  });

  it('[TC-FE-STU-035] Resume Interview opens a known interview directly', async () => {
    const rec = setupPortal({ detail: row({ status: 'in_progress', interviewId: 'iv-known' }) });
    const { user } = renderDetail('as-1');
    await user.click(await page().findByRole('button', { name: 'Resume Interview' }));
    expect(currentLocation()).toBe('/interview/iv-known');
    expect(rec.find('GET', /\/session$/)).toHaveLength(0);
  });

  it('[TC-FE-STU-036] Resume Interview without an interview id fetches the session and opens it', async () => {
    const rec = setupPortal({ detail: row({ status: 'in_progress' }) });
    const { user } = renderDetail('as-5');
    await user.click(await page().findByRole('button', { name: 'Resume Interview' }));
    await waitFor(() => expect(currentLocation()).toBe('/interview/iv-resumed'));
    expect(rec.find('GET', '/student-portal/assignments/as-5/session')).toHaveLength(1);
  });

  it('[TC-FE-STU-037] a completed assignment offers only View Result, which opens the result page', async () => {
    setupPortal({ detail: row({ status: 'completed', interviewId: 'iv-3' }) });
    const { user } = renderDetail('as-3');
    const view = await page().findByRole('button', { name: 'View Result' });
    expect(page().queryByRole('button', { name: /Start Interview|Resume Interview/ })).not.toBeInTheDocument();
    await user.click(view);
    expect(currentLocation()).toBe('/student/assignments/as-3/result');
  });

  it('[TC-FE-STU-038] a cancelled assignment explains it was cancelled and offers no action', async () => {
    setupPortal({ detail: row({ status: 'cancelled' }) });
    renderDetail('as-1');
    expect(await page().findByText('This assignment was cancelled.')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Start Interview|Resume Interview|View Result/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-039] a start failure shows the backend message inline and re-enables Start Interview', async () => {
    setupPortal({ detail: row(), startError: { status: 402, message: 'Your institute has no interview credits left' } });
    const { user } = renderDetail('as-1');
    await user.click(await page().findByRole('button', { name: 'Start Interview' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Your institute has no interview credits left');
    expect(page().getByRole('button', { name: 'Start Interview' })).toBeEnabled();
    expect(currentLocation()).toBe('/student/assignments/as-1');
  });

  it('[TC-FE-STU-040] an assignment that is not the student\'s (404) shows the error and Try Again re-requests it', async () => {
    const rec = setupPortal({});
    const { user } = renderDetail('as-foreign');
    expect(await page().findByText("Couldn't load assignment")).toBeInTheDocument();
    expect(page().getByText('Assignment not found')).toBeInTheDocument();
    await settle();
    const before = rec.find('GET', '/student-portal/assignments/as-foreign').length;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(rec.find('GET', '/student-portal/assignments/as-foreign').length).toBe(before + 1);
  });
});

// ---------------------------------------------------------------------------
// Student assignment result
// ---------------------------------------------------------------------------

describe('Student assignment result', () => {
  function setupResult(opts: { assignment?: StudentAssignmentRow; report?: InterviewReport; error?: { status: number; message: string } } = {}) {
    SESSIONS.STUDENT();
    const rec = recorder();
    server.use(
      http.get(`${API}/student-portal/assignments/:assignmentId/result`, async ({ request }) => {
        await rec.record(request);
        if (opts.error) return fail(opts.error.status, opts.error.message);
        return ok({ assignment: opts.assignment ?? row({ status: 'completed', interviewId: 'iv-9' }), report: opts.report ?? makeReport() });
      })
    );
    return rec;
  }
  const renderResult = (id = 'as-1') =>
    renderWithProviders(<StudentAssignmentResultPage />, {
      path: `/student/assignments/${id}/result`,
      route: '/student/assignments/:assignmentId/result',
    });

  it('[TC-FE-STU-041] summarises the report: overall score out of 10, average, completion, answered/total, duration and summary', async () => {
    const rec = setupResult({
      report: makeReport({ statistics: { averageScore: 6.84, completionRate: 80, totalDuration: 1530, strengthsCount: 2, weaknessesCount: 1 } }),
    });
    renderResult('as-77');
    expect(await page().findByRole('heading', { level: 1, name: 'Frontend Mock Round' })).toBeInTheDocument();
    const overall = page().getByText('7.2');
    expect(overall).toHaveClass('text-primary-600');
    expect(page().getByText('/ 10.0')).toBeInTheDocument();
    const tile = (label: string) => page().getByText(label).previousElementSibling?.textContent;
    expect(tile('Avg Score')).toBe('6.8');
    expect(tile('Completion')).toBe('80%');
    expect(tile('Questions')).toBe('4/5');
    expect(tile('Duration')).toBe('26m');
    expect(page().getByText('Solid fundamentals with room to deepen state management.')).toBeInTheDocument();
    expect(page().getByText(`${ORG_A.name} · Completed ${dateTime('2026-11-21T10:00:00.000Z')}`)).toBeInTheDocument();
    expect(rec.find('GET', '/student-portal/assignments/as-77/result')).not.toHaveLength(0);
  });

  it('[TC-FE-STU-042] View Full Report opens the existing report page for the interview', async () => {
    setupResult();
    const { user } = renderResult();
    await user.click(await page().findByRole('button', { name: /View Full Report/ }));
    expect(currentLocation()).toBe('/report/iv-9');
  });

  it('[TC-FE-STU-043] View Full Report is disabled when the assignment has no interview id', async () => {
    setupResult({ assignment: row({ status: 'completed', interviewId: undefined }) });
    renderResult();
    expect(await page().findByRole('button', { name: /View Full Report/ })).toBeDisabled();
  });

  it('[TC-FE-STU-044] without a final report the score and summary are hidden but statistics still render', async () => {
    const report = makeReport();
    delete report.finalReport;
    setupResult({ report });
    renderResult();
    expect(await page().findByText('Avg Score')).toBeInTheDocument();
    expect(page().queryByText('/ 10.0')).not.toBeInTheDocument();
    expect(page().queryByText('Summary')).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-045] colours the overall score by band (>=8 success, <4 error)', async () => {
    const high = makeReport();
    const low = makeReport();
    if (!high.finalReport || !low.finalReport) throw new Error('fixture must include a final report');
    high.finalReport.overallScore = 8;
    low.finalReport.overallScore = 3.95;
    setupResult({ report: high });
    const first = renderResult();
    expect(await page().findByText('8.0')).toHaveClass('text-mentor-success');
    first.unmount();
    setupResult({ report: low });
    renderResult();
    expect(await page().findByText('4.0')).toHaveClass('text-mentor-error');
  });

  it('[TC-FE-STU-046] an unfinished assignment (409) shows "Couldn\'t load result" with the backend message and a retry', async () => {
    const rec = setupResult({ error: { status: 409, message: 'Assignment is not completed yet' } });
    const { user } = renderResult('as-open');
    expect(await page().findByText("Couldn't load result")).toBeInTheDocument();
    expect(page().getByText('Assignment is not completed yet')).toBeInTheDocument();
    await settle();
    const before = rec.calls.length;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(rec.calls.length).toBe(before + 1);
  });
});

// ---------------------------------------------------------------------------
// Student history
// ---------------------------------------------------------------------------

describe('Student history', () => {
  const hist = (o: Partial<StudentHistoryRow> = {}): StudentHistoryRow => ({
    assignmentId: 'h-1',
    organization: ORG_A,
    template: { id: 'tp-1', name: 'Frontend Mock Round' },
    status: 'completed',
    interviewId: 'iv-1',
    completedAt: '2026-11-21T10:00:00.000Z',
    score: 8.25,
    ...o,
  });
  function setupHistory(opts: { rows?: StudentHistoryRow[]; total?: number; failing?: () => boolean } = {}) {
    setupPortal({ dashboards: [block(), block({ organization: ORG_B })] });
    const rec = recorder();
    server.use(
      http.get(`${API}/student-portal/history`, async ({ request }) => {
        await rec.record(request);
        if (opts.failing?.()) return fail(500, 'History unavailable');
        const rows = opts.rows ?? [];
        return ok({ history: rows, pagination: pagination(opts.total ?? rows.length, 1, 20) });
      })
    );
    return rec;
  }
  const renderHistory = (search = '') =>
    renderWithProviders(<StudentHistoryPage />, { path: `/student/history${search}`, route: '/student/history' });

  it('[TC-FE-STU-047] lists completed interviews with institute, completion date and score out of 10', async () => {
    const rec = setupHistory({
      rows: [hist(), hist({ assignmentId: 'h-2', organization: ORG_B, template: null, score: 5.5 }), hist({ assignmentId: 'h-3', template: { id: 't', name: 'Unscored Round' }, score: undefined })],
    });
    renderHistory();
    expect(await page().findByText('8.3')).toHaveClass('text-mentor-success');
    await settle();
    expect(page().getByText('5.5')).toHaveClass('text-mentor-warning');
    expect(page().getAllByText('/ 10.0')).toHaveLength(2);
    expect(page().getByText('Interview')).toBeInTheDocument();
    expect(page().getAllByText(`Completed ${date('2026-11-21T10:00:00.000Z')}`)).toHaveLength(3);
    expect(page().getByText(ORG_B.name, { selector: 'span' })).toBeInTheDocument();
    expect(rec.calls.at(-1)?.query).toEqual({ page: '1', limit: '20' });
  });

  it('[TC-FE-STU-048] View Result opens the assignment result page', async () => {
    setupHistory({ rows: [hist({ assignmentId: 'h-77' })] });
    const { user } = renderHistory();
    await user.click(await page().findByRole('button', { name: /View Result/ }));
    expect(currentLocation()).toBe('/student/assignments/h-77/result');
  });

  it('[TC-FE-STU-049] the institute filter writes organizationId to the URL and the request', async () => {
    const rec = setupHistory({ rows: [hist()] });
    const { user } = renderHistory();
    await page().findByText('8.3');
    await settle();
    const select = page().getByRole('combobox');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    await user.selectOptions(select, ORG_B.id);
    await waitFor(() => expect(currentLocation()).toBe(`/student/history?organizationId=${ORG_B.id}`));
    await settle();
    expect(rec.calls.at(-1)?.query).toEqual({ organizationId: ORG_B.id, page: '1', limit: '20' });
  });

  it('[TC-FE-STU-050] shows "No completed interviews yet" when there is no history', async () => {
    setupHistory({ rows: [] });
    renderHistory();
    expect(await page().findByText('No completed interviews yet')).toBeInTheDocument();
    expect(page().queryByText(/Page 1 of/)).not.toBeInTheDocument();
  });

  it('[TC-FE-STU-051] a history failure shows the error and Try Again recovers', async () => {
    let failing = true;
    setupHistory({ rows: [hist()], failing: () => failing });
    const { user } = renderHistory();
    expect(await page().findByText("Couldn't load history")).toBeInTheDocument();
    expect(page().getByText('History unavailable')).toBeInTheDocument();
    failing = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('8.3')).toBeInTheDocument();
  });

  it('[TC-FE-STU-052] paginates history and requests the next page', async () => {
    const rec = setupHistory({ rows: [hist()], total: 21 });
    const { user } = renderHistory();
    expect(await page().findByText(/Page 1 of 2/)).toHaveTextContent('Page 1 of 2 · 21 total');
    await settle();
    await user.click(page().getByRole('button', { name: 'Next page' }));
    await page().findByText(/Page 2 of 2/);
    await settle();
    expect(page().getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(rec.calls.at(-1)?.query.page).toBe('2');
  });
});

// ---------------------------------------------------------------------------
// Student readiness
// ---------------------------------------------------------------------------

describe('Student readiness', () => {
  const readinessRow = (o: Partial<StudentReadinessRow> = {}): StudentReadinessRow => ({
    organization: ORG_A,
    student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
    readinessScore: 72.4,
    readinessLevel: 'interview_ready',
    insufficientData: false,
    interviewsCompleted: 5,
    scoredInterviews: 4,
    components: { overallPerformance: 74, technical: 81.6, communication: null, problemSolving: 0, confidence: 130 },
    evidence: { totalSkillEvidence: 23, lastInterviewAt: '2026-11-21T10:00:00.000Z' },
    ...o,
  });
  function setupReadiness(opts: { rows?: StudentReadinessRow[]; failing?: () => boolean } = {}) {
    SESSIONS.STUDENT();
    const rec = recorder();
    server.use(
      http.get(`${API}/student-portal/readiness`, async ({ request }) => {
        await rec.record(request);
        if (opts.failing?.()) return fail(500, 'Readiness service unavailable');
        return ok({ readiness: opts.rows ?? [readinessRow()] });
      })
    );
    return rec;
  }
  const renderReadiness = () => renderWithProviders(<StudentReadinessPage />, { path: '/student/readiness', route: '/student/readiness' });
  const componentItem = (label: string) => {
    const list = page().getByRole('list', { name: 'Readiness components' });
    const item = within(list)
      .getAllByRole('listitem')
      .find((li) => within(li).queryByText(label));
    expect(item).toBeDefined();
    return item as HTMLElement;
  };
  const barWidth = (label: string) => (componentItem(label).querySelector('.bg-primary-600') as HTMLElement | null)?.style.width ?? null;

  it('[TC-FE-STU-053] shows the backend readiness score rounded "out of 100" with its level badge and identity', async () => {
    const rec = setupReadiness();
    renderReadiness();
    expect(await page().findByText('72')).toBeInTheDocument();
    expect(page().getByText('out of 100')).toBeInTheDocument();
    expect(page().getByText('Interview Ready')).toHaveClass('badge-info');
    expect(page().getByText('Asha Student · ENR-001')).toBeInTheDocument();
    expect(rec.calls[0]?.query).toEqual({});
  });

  it('[TC-FE-STU-054] renders each component as "N / 100" with a bar whose width is the score percentage', async () => {
    setupReadiness();
    renderReadiness();
    await page().findByText('out of 100');
    expect(componentItem('Overall Performance')).toHaveTextContent('Overall Performance74 / 100');
    expect(barWidth('Overall Performance')).toBe('74%');
    expect(componentItem('Technical')).toHaveTextContent('Technical82 / 100');
    expect(barWidth('Technical')).toBe('81.6%');
  });

  it('[TC-FE-STU-055] boundaries: a null component shows "—" with no bar, 0 shows "0 / 100" with no fill, above 100 is capped at a full bar', async () => {
    setupReadiness();
    renderReadiness();
    await page().findByText('out of 100');
    expect(componentItem('Communication')).toHaveTextContent('Communication—');
    expect(componentItem('Communication')).not.toHaveTextContent('/ 100');
    expect(barWidth('Communication')).toBeNull();
    expect(componentItem('Problem Solving')).toHaveTextContent('Problem Solving0 / 100');
    expect(barWidth('Problem Solving')).toBeNull();
    expect(barWidth('Confidence')).toBe('100%');
  });

  it('[TC-FE-STU-056] shows the evidence line (completed, scored, skill data points, last interview date)', async () => {
    setupReadiness();
    renderReadiness();
    expect(await page().findByText('5 interviews completed')).toBeInTheDocument();
    expect(page().getByText('4 scored')).toBeInTheDocument();
    expect(page().getByText('23 skill data points')).toBeInTheDocument();
    expect(page().getByText(`Last interview ${date('2026-11-21T10:00:00.000Z')}`)).toBeInTheDocument();
  });

  it('[TC-FE-STU-057] with insufficient data it explains why and shows no score or level badge', async () => {
    setupReadiness({
      rows: [
        readinessRow({
          readinessScore: null,
          readinessLevel: null,
          insufficientData: true,
          interviewsCompleted: 1,
          components: { overallPerformance: null, technical: null, communication: null, problemSolving: null, confidence: null },
          evidence: { totalSkillEvidence: 0 },
        }),
      ],
    });
    renderReadiness();
    expect(await page().findByText(/Not enough completed interviews yet/)).toBeInTheDocument();
    expect(page().queryByText('out of 100')).not.toBeInTheDocument();
    expect(page().queryByText(/Needs Foundation|Developing|Interview Ready|Strong|Excellent/)).not.toBeInTheDocument();
    expect(page().getByText('Last interview —')).toBeInTheDocument();
  });

  it('[TC-FE-STU-058] renders one card per linked institute with each institute\'s own level', async () => {
    setupReadiness({
      rows: [readinessRow(), readinessRow({ organization: ORG_B, readinessScore: 91, readinessLevel: 'excellent' })],
    });
    renderReadiness();
    expect(await page().findByRole('heading', { level: 2, name: ORG_B.name })).toBeInTheDocument();
    expect(page().getByRole('heading', { level: 2, name: ORG_A.name })).toBeInTheDocument();
    expect(page().getByText('91')).toBeInTheDocument();
    expect(page().getByText('Excellent')).toHaveClass('badge-success');
    expect(page().getAllByRole('list', { name: 'Readiness components' })).toHaveLength(2);
  });

  it('[TC-FE-STU-059] shows the not-linked empty state when there is no readiness data', async () => {
    setupReadiness({ rows: [] });
    renderReadiness();
    expect(await page().findByText('No readiness data yet')).toBeInTheDocument();
  });

  it('[TC-FE-STU-060] a readiness failure shows the error and Try Again recovers', async () => {
    let failing = true;
    setupReadiness({ failing: () => failing });
    const { user } = renderReadiness();
    expect(await page().findByText("Couldn't load readiness")).toBeInTheDocument();
    expect(page().getByText('Readiness service unavailable')).toBeInTheDocument();
    failing = false;
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('out of 100')).toBeInTheDocument();
  });
});
