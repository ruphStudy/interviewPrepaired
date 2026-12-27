// QA-5 (workstream A-3): clearing OPTIONAL number and selection fields on the institute edit forms.
// The API's explicit clear value for numbers, enum selections and reference selections is null (text fields
// keep using ''). The fake backends below mirror the real merge: an omitted key keeps its value, null removes it.
import { describe, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteProfilePage from '../../pages/institute/InstituteProfilePage';
import InstituteStudentDetailPage from '../../pages/institute/InstituteStudentDetailPage';
import InstituteCoursesPage from '../../pages/institute/InstituteCoursesPage';
import InstituteBatchesPage from '../../pages/institute/InstituteBatchesPage';
import InstituteTemplatesPage from '../../pages/institute/InstituteTemplatesPage';
import { renderWithProviders } from '../../test/render';
import { API, ok, server } from '../../test/fakeBackend';
import type { InstituteBatch, InstituteCourse, InstituteInterviewTemplate, InstituteProfile, InstituteStudent } from '../../api/instituteApi';
import {
  INST,
  field,
  instPath,
  instituteSession,
  makeBatch,
  makeBranch,
  makeCourse,
  makeQuestionSet,
  makeStudent,
  makeTemplate,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
} from './helpers';

trackNetwork();

/** Mirrors the backend merge: undefined/omitted keeps a value, null clears it. */
function merge<T extends object>(current: T, patch: Record<string, unknown>): T {
  const next: Record<string, unknown> = Object.fromEntries(Object.entries(current));
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === '') delete next[k];
    else next[k] = v;
  }
  return next as T;
}

const ORG_REF = { id: INST, name: 'Sunrise Institute', slug: 'sunrise-institute', status: 'active' };

describe('Institute profile: clearing optional number and selection fields (QA-5)', () => {
  function setup() {
    instituteSession('owner');
    const rec = recorder();
    let current: InstituteProfile = { instituteKind: 'college', officialName: 'Sunrise Institute of Technology', establishedYear: 2004, studentCount: 850 };
    server.use(
      http.get(`${API}/organizations/:id/institute-profile`, () => ok({ organization: ORG_REF, profile: current })),
      http.put(`${API}/organizations/:id/institute-profile`, async ({ request }) => {
        const c = await rec.record(request);
        current = merge(current, c.body as Record<string, unknown>);
        return ok({ organization: ORG_REF, profile: current });
      })
    );
    const view = renderWithProviders(<InstituteProfilePage />, { path: instPath('/institute/profile'), route: '/organizations/:organizationId/institute/profile' });
    return { ...view, puts: () => rec.find('PUT', `/organizations/${INST}/institute-profile`) };
  }

  it('[TC-QA5A-INST-030] clearing Established Year, Student Count and Institute Type sends null for each and the saved view shows them empty', async () => {
    const { user, puts } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Edit/ }));
    await user.clear(field('Established Year'));
    await user.clear(field('Student Count'));
    await user.selectOptions(field<HTMLSelectElement>('Institute Type'), '');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({ establishedYear: null, studentCount: null, instituteKind: null, officialName: 'Sunrise Institute of Technology' });
    await settle();
    expect(page().queryByText('2004')).not.toBeInTheDocument();
    expect(page().queryByText('850')).not.toBeInTheDocument();
    expect(page().queryByText('College')).not.toBeInTheDocument();
    for (const label of ['Established Year', 'Student Count', 'Institute Type']) {
      expect(page().getByText(label, { selector: 'dt' }).nextElementSibling).toHaveTextContent('—');
    }
    // Re-opening the form shows the cleared values, not the old ones.
    await user.click(page().getByRole('button', { name: /Edit/ }));
    expect(field('Established Year')).toHaveValue(null);
    expect(field('Student Count')).toHaveValue(null);
    expect(field<HTMLSelectElement>('Institute Type')).toHaveValue('');
  });

  it('[TC-QA5A-INST-031] saving without touching the optional numbers keeps them (no accidental null), and 0 students is sent as 0', async () => {
    const { user, puts } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Edit/ }));
    await user.clear(field('Student Count'));
    await user.type(field('Student Count'), '0');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({ establishedYear: 2004, studentCount: 0, instituteKind: 'college' });
  });
});

describe('Student detail: clearing graduation year and batch/course/branch selections (QA-5)', () => {
  it('[TC-QA5A-INST-032] cleared Graduation Year and Batch are sent as null and the form shows them empty after save', async () => {
    instituteSession('owner');
    const rec = recorder();
    let current: InstituteStudent = makeStudent({ batchId: 'ba-1', courseId: 'co-1', graduationYear: 2027 });
    server.use(
      http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [makeCourse()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [makeBranch()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [makeBatch()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/students/:studentId`, () => ok({ student: current })),
      http.put(`${API}/organizations/:id/students/:studentId`, async ({ request }) => {
        const c = await rec.record(request);
        current = merge(current, c.body as Record<string, unknown>);
        return ok({ student: current });
      })
    );
    const { user } = renderWithProviders(<InstituteStudentDetailPage />, {
      path: instPath('/institute/students/st-1'),
      route: '/organizations/:organizationId/institute/students/:studentId',
    });
    await settle();
    expect(field('Graduation Year')).toHaveValue(2027);
    expect(field<HTMLSelectElement>('Batch')).toHaveValue('ba-1');
    await user.clear(field('Graduation Year'));
    await user.selectOptions(field<HTMLSelectElement>('Batch'), '');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/students/st-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/students/st-1`)[0].body).toMatchObject({ graduationYear: null, batchId: null, firstName: 'Asha' });
    await settle();
    expect(field('Graduation Year')).toHaveValue(null);
    expect(field<HTMLSelectElement>('Batch')).toHaveValue('');
  });
});

describe('Course and batch edit forms: clearing optional numbers and branch (QA-5)', () => {
  it('[TC-QA5A-INST-033] editing a course: cleared Duration and Branch are sent as null and the list shows the cleared course', async () => {
    instituteSession('owner');
    const rec = recorder();
    let course: InstituteCourse = makeCourse({ branchId: 'br-1', durationMonths: 6 });
    server.use(
      http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [makeBranch()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [course], pagination: pagination(1) })),
      http.put(`${API}/organizations/:id/courses/:courseId`, async ({ request }) => {
        const c = await rec.record(request);
        course = merge(course, c.body as Record<string, unknown>);
        return ok({ course });
      })
    );
    const { user } = renderWithProviders(<InstituteCoursesPage />, { path: instPath('/institute/courses'), route: '/organizations/:organizationId/institute/courses' });
    await settle();
    await user.click(page().getByRole('button', { name: 'Edit course' }));
    expect(field('Duration (months, optional)')).toHaveValue(6);
    await user.clear(field('Duration (months, optional)'));
    await user.selectOptions(field<HTMLSelectElement>('Branch (optional)'), '');
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/courses/co-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/courses/co-1`)[0].body).toMatchObject({ durationMonths: null, branchId: null, name: 'Full Stack Development' });
    await settle();
    const row = page().getByText('Full Stack Development').closest('tr') as HTMLElement;
    expect(row).not.toHaveTextContent('6 months');
  });

  it('[TC-QA5A-INST-034] editing a batch: cleared Capacity is sent as null; the mandatory Course stays set', async () => {
    instituteSession('owner');
    const rec = recorder();
    let batch: InstituteBatch = makeBatch({ capacity: 40 });
    server.use(
      http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [makeBranch()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [makeCourse()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [batch], pagination: pagination(1) })),
      http.put(`${API}/organizations/:id/batches/:batchId`, async ({ request }) => {
        const c = await rec.record(request);
        batch = merge(batch, c.body as Record<string, unknown>);
        return ok({ batch });
      })
    );
    const { user } = renderWithProviders(<InstituteBatchesPage />, { path: instPath('/institute/batches'), route: '/organizations/:organizationId/institute/batches' });
    await settle();
    await user.click(page().getByRole('button', { name: 'Edit batch' }));
    expect(field('Capacity (optional)')).toHaveValue(40);
    await user.clear(field('Capacity (optional)'));
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/batches/ba-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/batches/ba-1`)[0].body).toMatchObject({ capacity: null, courseId: 'co-1' });
    await settle();
    await user.click(page().getByRole('button', { name: 'Edit batch' }));
    expect(field('Capacity (optional)')).toHaveValue(null);
  });
});

describe('Interview template edit: clearing description and optional interview settings (QA-5, QA-BL-290)', () => {
  it('[TC-QA5A-INST-035] cleared Description is sent as null, cleared Difficulty / Question Limit are dropped from interviewConfig, other settings kept', async () => {
    instituteSession('owner');
    const rec = recorder();
    let tpl: InstituteInterviewTemplate = makeTemplate();
    server.use(
      http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [makeCourse()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [makeBatch()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/question-sets`, () => ok({ questionSets: [makeQuestionSet()], pagination: pagination(1, 1, 100) })),
      http.get(`${API}/organizations/:id/interview-templates`, () => ok({ templates: [tpl], pagination: pagination(1) })),
      http.put(`${API}/organizations/:id/interview-templates/:templateId`, async ({ request }) => {
        const c = await rec.record(request);
        const body = c.body as Record<string, unknown>;
        tpl = { ...merge(tpl, { ...body, interviewConfig: undefined }), interviewConfig: (body.interviewConfig ?? undefined) as InstituteInterviewTemplate['interviewConfig'] };
        return ok({ template: tpl });
      })
    );
    const { user } = renderWithProviders(<InstituteTemplatesPage />, { path: instPath('/institute/templates'), route: '/organizations/:organizationId/institute/templates' });
    await settle();
    await user.click(page().getByRole('button', { name: 'Edit template' }));
    await user.clear(field<HTMLTextAreaElement>('Description (optional)'));
    await user.selectOptions(field<HTMLSelectElement>('Difficulty (optional)'), '');
    await user.clear(field('Question Limit (optional, 1-50)'));
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/interview-templates/tp-1`)).toHaveLength(1));
    const body = rec.find('PUT', `/organizations/${INST}/interview-templates/tp-1`)[0].body as Record<string, unknown>;
    expect(body.description).toBeNull();
    expect(body.interviewConfig).toEqual({ language: 'en-IN' });
    await settle();
    const row = page().getByText('Frontend Mock Round').closest('tr') as HTMLElement;
    expect(row).not.toHaveTextContent('intermediate');
    expect(row).not.toHaveTextContent('limit 5');
  });
});
