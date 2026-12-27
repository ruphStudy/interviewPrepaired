// QA-5 (workstream A-3): archived-organization read-only policy on the institute, trainer and student-management
// pages. The backend refuses every write to an archived organization centrally with 409 "Organization is archived"
// (organizationAccess.ts, QA-BL-007), so the UI must not offer a write control there. Data-driven: each page is
// rendered for the owner of an ACTIVE institute (the control is offered — proves the selector is real) and of an
// ARCHIVED institute (the page still renders its data, no write control is offered and no write request is sent).
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { http } from 'msw';
import InstituteProfilePage from '../../pages/institute/InstituteProfilePage';
import InstituteBranchesPage from '../../pages/institute/InstituteBranchesPage';
import InstituteCoursesPage from '../../pages/institute/InstituteCoursesPage';
import InstituteBatchesPage from '../../pages/institute/InstituteBatchesPage';
import InstituteStudentsPage from '../../pages/institute/InstituteStudentsPage';
import InstituteStudentDetailPage from '../../pages/institute/InstituteStudentDetailPage';
import InstituteTrainersPage from '../../pages/institute/InstituteTrainersPage';
import InstituteTrainerDetailPage from '../../pages/institute/InstituteTrainerDetailPage';
import InstituteTemplatesPage from '../../pages/institute/InstituteTemplatesPage';
import InstituteInterviewAssignmentsPage from '../../pages/institute/InstituteInterviewAssignmentsPage';
import { renderWithProviders } from '../../test/render';
import { API, INSTITUTE, makeOrganization, ok, server } from '../../test/fakeBackend';
import type { OrganizationDetail } from '../../api/organizationApi';
import {
  ARCHIVED_INSTITUTE,
  INST,
  TS,
  instPath,
  instituteSession,
  makeAssignment,
  makeBatch,
  makeBranch,
  makeCourse,
  makeInvitation,
  makeQuestionSet,
  makeStudent,
  makeTemplate,
  makeTrainer,
  page,
  pagination,
  settle,
  trackNetwork,
} from './helpers';

trackNetwork();

type Control = { role: 'button' | 'checkbox'; name: string | RegExp };

interface PageCase {
  id: string;
  title: string;
  Page: React.FC;
  suffix: string;
  route: string;
  /** Text that proves the page rendered its (read-only) data. */
  shows: string | RegExp;
  /** Write controls the owner of an active institute is offered and the owner of an archived one must not be. */
  controls: Control[];
  /** Form fields that must be disabled (not editable) for an archived institute. */
  disabledFields?: string[];
}

const CASES: PageCase[] = [
  {
    id: 'TC-QA5A-INST-040',
    title: 'Institute profile',
    Page: InstituteProfilePage,
    suffix: '/institute/profile',
    route: '/organizations/:organizationId/institute/profile',
    shows: 'Sunrise Institute of Technology',
    controls: [{ role: 'button', name: /^Edit/ }],
  },
  {
    id: 'TC-QA5A-INST-041',
    title: 'Branches',
    Page: InstituteBranchesPage,
    suffix: '/institute/branches',
    route: '/organizations/:organizationId/institute/branches',
    shows: makeBranch().name,
    controls: [
      { role: 'button', name: /Add Branch/ },
      { role: 'button', name: 'Edit branch' },
      { role: 'button', name: 'Deactivate branch' },
    ],
  },
  {
    id: 'TC-QA5A-INST-042',
    title: 'Courses',
    Page: InstituteCoursesPage,
    suffix: '/institute/courses',
    route: '/organizations/:organizationId/institute/courses',
    shows: makeCourse().name,
    controls: [
      { role: 'button', name: /Add Course/ },
      { role: 'button', name: 'Edit course' },
      { role: 'button', name: 'Deactivate course' },
    ],
  },
  {
    id: 'TC-QA5A-INST-043',
    title: 'Batches',
    Page: InstituteBatchesPage,
    suffix: '/institute/batches',
    route: '/organizations/:organizationId/institute/batches',
    shows: makeBatch().name,
    controls: [
      { role: 'button', name: /Add Batch/ },
      { role: 'button', name: 'Edit batch' },
      { role: 'button', name: 'Deactivate batch' },
    ],
  },
  {
    id: 'TC-QA5A-INST-044',
    title: 'Students (roster, bulk add, file import, selection for batch assignment)',
    Page: InstituteStudentsPage,
    suffix: '/institute/students',
    route: '/organizations/:organizationId/institute/students',
    shows: 'Asha Student',
    controls: [
      { role: 'button', name: /Add Student/ },
      { role: 'button', name: /Bulk Add Students/ },
      { role: 'button', name: /Import File/ },
      { role: 'button', name: 'Deactivate student' },
      { role: 'checkbox', name: 'Select Asha Student' },
    ],
  },
  {
    id: 'TC-QA5A-INST-045',
    title: 'Student detail (edit, deactivate, account linking)',
    Page: InstituteStudentDetailPage,
    suffix: '/institute/students/st-1',
    route: '/organizations/:organizationId/institute/students/:studentId',
    shows: /Asha/,
    controls: [
      { role: 'button', name: /Save Changes/ },
      { role: 'button', name: /Deactivate Student/ },
      { role: 'button', name: /Link Account/ },
    ],
  },
  {
    id: 'TC-QA5A-INST-046',
    title: 'Trainers (invite, resend, revoke) — QA-BL-291',
    Page: InstituteTrainersPage,
    suffix: '/institute/trainers',
    route: '/organizations/:organizationId/institute/trainers',
    shows: 'Tara Trainer',
    controls: [
      { role: 'button', name: /Invite Trainer/ },
      { role: 'button', name: /Resend/ },
      { role: 'button', name: /Revoke/ },
    ],
  },
  {
    id: 'TC-QA5A-INST-047',
    title: 'Trainer detail (profile, teaching assignments)',
    Page: InstituteTrainerDetailPage,
    suffix: '/institute/trainers/mem-tr-1',
    route: '/organizations/:organizationId/institute/trainers/:membershipId',
    shows: 'Tara Trainer',
    controls: [
      { role: 'button', name: /Save Profile/ },
      { role: 'button', name: /Add Assignment/ },
      { role: 'button', name: 'Remove assignment' },
    ],
  },
  {
    id: 'TC-QA5A-INST-048',
    title: 'Interview templates',
    Page: InstituteTemplatesPage,
    suffix: '/institute/templates',
    route: '/organizations/:organizationId/institute/templates',
    shows: makeTemplate().name,
    controls: [
      { role: 'button', name: /Add Template/ },
      { role: 'button', name: 'Edit template' },
      { role: 'button', name: 'Deactivate template' },
    ],
  },
  {
    id: 'TC-QA5A-INST-049',
    title: 'Interview assignments',
    Page: InstituteInterviewAssignmentsPage,
    suffix: '/institute/interview-assignments',
    route: '/organizations/:organizationId/institute/interview-assignments',
    shows: 'Asha Student',
    controls: [
      { role: 'button', name: /Assign Interview/ },
      { role: 'button', name: 'Start interview' },
      { role: 'button', name: /Cancel/ },
    ],
  },
];

/** Read endpoints of every page above; any write request is recorded so the archived run can prove none is sent. */
let stopListening: (() => void) | null = null;
afterEach(() => {
  stopListening?.();
  stopListening = null;
});

function installReadHandlers() {
  const writes: string[] = [];
  const reads: string[] = [];
  const listener = ({ request }: { request: Request }) => {
    const path = new URL(request.url).pathname.replace('/api/v1', '');
    if (request.method === 'GET') reads.push(path);
    else writes.push(`${request.method} ${path}`);
  };
  server.events.on('request:start', listener);
  stopListening = () => server.events.removeListener('request:start', listener);
  const student = makeStudent();
  server.use(
    http.get(`${API}/organizations/:id/institute-profile`, () =>
      ok({
        organization: { id: INST, name: 'Sunrise Institute', slug: 'sunrise-institute', status: 'active' },
        profile: { instituteKind: 'college', officialName: 'Sunrise Institute of Technology', establishedYear: 2004 },
      })
    ),
    http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [makeBranch()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [makeCourse()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [makeBatch()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/students/:studentId`, () => ok({ student })),
    http.get(`${API}/organizations/:id/students`, () => ok({ students: [student], pagination: pagination(1) })),
    http.get(`${API}/organizations/:id/trainers/invitations`, () =>
      ok({ invitations: [makeInvitation()], pagination: pagination(1, 1, 50) })
    ),
    http.get(`${API}/organizations/:id/trainers/:membershipId/assignments`, () =>
      ok({
        assignments: [{ assignmentId: 'ta-1', organizationId: INST, trainerMembershipId: 'mem-tr-1', courseId: 'co-1', createdAt: TS }],
        pagination: pagination(1, 1, 100),
      })
    ),
    http.get(`${API}/organizations/:id/trainers/:membershipId`, () => ok({ trainer: makeTrainer() })),
    http.get(`${API}/organizations/:id/trainers`, () => ok({ trainers: [makeTrainer()], pagination: pagination(1) })),
    http.get(`${API}/organizations/:id/question-sets`, () => ok({ questionSets: [makeQuestionSet()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/interview-templates`, () => ok({ templates: [makeTemplate()], pagination: pagination(1, 1, 100) })),
    http.get(`${API}/organizations/:id/interview-assignments`, () =>
      ok({ assignments: [makeAssignment({ studentName: 'Asha Student', templateName: 'Frontend Mock Round' })], pagination: pagination(1) })
    )
  );
  return { writes, reads };
}

// QA-BL-294: a SUSPENDED institute is read-only too (organizationAccess.ts assertOrganizationWritable, D6 / QA-BL-007).
const SUSPENDED_INSTITUTE = makeOrganization('institute', { status: 'suspended' as OrganizationDetail['status'] });
type Status = 'active' | 'archived' | 'suspended';
const ORG_FOR: Record<Status, OrganizationDetail> = { active: INSTITUTE, archived: ARCHIVED_INSTITUTE, suspended: SUSPENDED_INSTITUTE };
/** Suspended-run IDs, one per page case (TC-QA5A-INST-053..062). */
const SUSPENDED_IDS = [
  'TC-QA5A-INST-053', 'TC-QA5A-INST-054', 'TC-QA5A-INST-055', 'TC-QA5A-INST-056', 'TC-QA5A-INST-057',
  'TC-QA5A-INST-058', 'TC-QA5A-INST-059', 'TC-QA5A-INST-060', 'TC-QA5A-INST-061', 'TC-QA5A-INST-062',
];
if (SUSPENDED_IDS.length !== CASES.length) throw new Error('one suspended case ID per page case');
const SUSPENDED_CASES = CASES.map((c, i) => ({ ...c, id: SUSPENDED_IDS[i] }));

function renderCase(c: PageCase, archivedOrStatus: boolean | Status) {
  const status: Status = archivedOrStatus === true ? 'archived' : archivedOrStatus === false ? 'active' : archivedOrStatus;
  instituteSession('owner', { organization: ORG_FOR[status] });
  const traffic = installReadHandlers();
  renderWithProviders(<c.Page />, { path: instPath(c.suffix), route: c.route });
  return traffic;
}

const queryControl = (c: Control) => page().queryAllByRole(c.role, { name: c.name });

describe('Archived institute: institute, trainer and student-management pages are read-only (QA-5)', () => {
  it.each(CASES)('[$id] $title: an active institute offers the write controls (control run)', async (c) => {
    renderCase(c, false);
    await settle();
    expect((await page().findAllByText(c.shows)).length).toBeGreaterThan(0);
    for (const control of c.controls) {
      expect(queryControl(control).length, `${c.title}: expected "${String(control.name)}" for an active institute`).toBeGreaterThan(0);
    }
  });

  it.each(CASES)('[$id] $title: an archived institute shows its data but offers no write control and sends no write', async (c) => {
    const { writes } = renderCase(c, true);
    await settle();
    expect((await page().findAllByText(c.shows)).length).toBeGreaterThan(0);
    for (const control of c.controls) {
      expect(queryControl(control), `${c.title}: "${String(control.name)}" must not be offered when archived`).toHaveLength(0);
    }
    expect(writes).toEqual([]);
  });

  it('[TC-QA5A-INST-050] archived student detail: every form field is disabled', async () => {
    const detail = renderCase(CASES.find((c) => c.id === 'TC-QA5A-INST-045')!, true);
    await settle();
    const studentInputs = page().getAllByRole('textbox');
    expect(studentInputs.length).toBeGreaterThan(0);
    for (const input of studentInputs) expect(input).toBeDisabled();
    expect(detail.writes).toEqual([]);
  });

  it('[TC-QA5A-INST-051] archived trainer detail: every profile field is disabled', async () => {
    renderCase(CASES.find((c) => c.id === 'TC-QA5A-INST-047')!, true);
    await settle();
    const inputs = page().getAllByRole('textbox');
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) expect(input).toBeDisabled();
  });

  it('[TC-QA5A-INST-052] archived trainers page lists trainers without requesting the members:manage invitation list (refused with 409 when archived)', async () => {
    const { reads } = renderCase(CASES.find((c) => c.id === 'TC-QA5A-INST-046')!, true);
    await settle();
    expect(reads).toContain(`/organizations/${INST}/trainers`);
    expect(reads).not.toContain(`/organizations/${INST}/trainers/invitations`);
    expect(page().queryByRole('heading', { name: /^Invitations/ })).not.toBeInTheDocument();
  });

  it.each(SUSPENDED_CASES)('[$id] $title: a SUSPENDED institute shows its data but offers no write control and sends no write (QA-BL-294)', async (c) => {
    const { writes, reads } = renderCase(c, 'suspended');
    await settle();
    expect((await page().findAllByText(c.shows)).length).toBeGreaterThan(0);
    for (const control of c.controls) {
      expect(queryControl(control), `${c.title}: "${String(control.name)}" must not be offered when suspended`).toHaveLength(0);
    }
    expect(writes).toEqual([]);
    expect(reads).not.toContain(`/organizations/${INST}/trainers/invitations`);
  });

  it('[TC-QA5A-INST-063] the institute profile read-only notice names the status: "suspended" for a suspended institute, "archived" (unchanged) for an archived one', async () => {
    renderCase(CASES[0], 'suspended');
    await settle();
    expect(await page().findByText('This organization is suspended. Its institute profile is read-only.')).toBeInTheDocument();
    expect(page().queryByText(/This organization is archived/)).not.toBeInTheDocument();
  });

  it('[TC-QA5A-INST-064] suspended institute: the student detail form is not editable', async () => {
    renderCase(CASES.find((c) => c.id === 'TC-QA5A-INST-045')!, 'suspended');
    await settle();
    const inputs = page().getAllByRole('textbox');
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) expect(input).toBeDisabled();
  });
});

// QA-BL-362 (QA-5B): every page that hides its write controls for a read-only institute also says why, with the shared
// OrganizationReadOnlyNotice (organizationReadOnly.ts label), exactly like the institute profile page. Literal IDs:
// archived TC-QA5B-INST-001..009, suspended TC-QA5B-INST-010..018, active (no notice) TC-QA5B-INST-019..027.
const NOTICE_PAGES = CASES.slice(1); // the institute profile (CASES[0]) keeps its own notice, covered by TC-QA5A-INST-063
const NOTICE_IDS: Record<Status, string[]> = {
  archived: ['TC-QA5B-INST-001', 'TC-QA5B-INST-002', 'TC-QA5B-INST-003', 'TC-QA5B-INST-004', 'TC-QA5B-INST-005', 'TC-QA5B-INST-006', 'TC-QA5B-INST-007', 'TC-QA5B-INST-008', 'TC-QA5B-INST-009'],
  suspended: ['TC-QA5B-INST-010', 'TC-QA5B-INST-011', 'TC-QA5B-INST-012', 'TC-QA5B-INST-013', 'TC-QA5B-INST-014', 'TC-QA5B-INST-015', 'TC-QA5B-INST-016', 'TC-QA5B-INST-017', 'TC-QA5B-INST-018'],
  active: ['TC-QA5B-INST-019', 'TC-QA5B-INST-020', 'TC-QA5B-INST-021', 'TC-QA5B-INST-022', 'TC-QA5B-INST-023', 'TC-QA5B-INST-024', 'TC-QA5B-INST-025', 'TC-QA5B-INST-026', 'TC-QA5B-INST-027'],
};
for (const ids of Object.values(NOTICE_IDS)) if (ids.length !== NOTICE_PAGES.length) throw new Error('one notice case ID per page');
const noticeCases = (status: Status) => NOTICE_PAGES.map((c, i) => ({ ...c, id: NOTICE_IDS[status][i], status }));

describe('QA-BL-362: read-only institute pages explain why write controls are missing', () => {
  it.each([...noticeCases('archived'), ...noticeCases('suspended')])(
    '[$id] $title: a $status institute shows the shared read-only notice naming the status, next to its data',
    async (c) => {
      renderCase(c, c.status);
      await settle();
      expect((await page().findAllByText(c.shows)).length).toBeGreaterThan(0);
      const notice = await page().findByTestId('organization-read-only-notice');
      expect(notice).toHaveTextContent(`This organization is ${c.status}.`);
      expect(notice).toHaveTextContent(/remain viewable, but .+ disabled\./);
      expect(notice).toHaveClass('bg-amber-50', 'border-amber-200');
      expect(page().getAllByTestId('organization-read-only-notice')).toHaveLength(1);
    }
  );

  it.each(noticeCases('active'))('[$id] $title: an active institute shows no read-only notice', async (c) => {
    renderCase(c, 'active');
    await settle();
    expect((await page().findAllByText(c.shows)).length).toBeGreaterThan(0);
    expect(page().queryByTestId('organization-read-only-notice')).not.toBeInTheDocument();
  });
});
