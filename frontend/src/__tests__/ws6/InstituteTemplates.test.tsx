import { describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { http } from 'msw';
import InstituteTemplatesPage from '../../pages/institute/InstituteTemplatesPage';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteInterviewTemplate, OrgQuestionSetPayload, OrgQuestionSetSummary } from '../../api/instituteApi';
import {
  INST,
  TS,
  field,
  instPath,
  instituteSession,
  makeBatch,
  makeCourse,
  makeQuestionSet,
  makeTemplate,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/templates';
const COURSES = [makeCourse(), makeCourse({ id: 'co-2', name: 'Data Analytics' })];
const BATCHES = [makeBatch(), makeBatch({ id: 'ba-2', name: 'DA Evening', courseId: 'co-2' })];

function setup(opts: { role?: InstituteRole; templates?: InstituteInterviewTemplate[]; questionSets?: OrgQuestionSetSummary[] } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  const rows = opts.templates ?? [
    makeTemplate(),
    makeTemplate({ id: 'tp-2', name: 'Analytics Screen', description: undefined, courseId: 'co-2', interviewConfig: undefined, status: 'inactive' }),
  ];
  server.use(
    http.get(`${API}/organizations/:id/courses`, () => ok({ courses: COURSES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/batches`, () => ok({ batches: BATCHES, pagination: pagination(2, 1, 100) })),
    http.get(`${API}/organizations/:id/question-sets`, async ({ request }) => {
      await rec.record(request);
      const sets = opts.questionSets ?? [makeQuestionSet(), makeQuestionSet({ id: 'qs-2', name: 'SQL Joins', totalQuestions: 12 })];
      return ok({ questionSets: sets, pagination: pagination(sets.length, 1, 100) });
    }),
    http.post(`${API}/organizations/:id/question-sets`, async ({ request }) => {
      const c = await rec.record(request);
      const b = c.body as OrgQuestionSetPayload;
      return ok(
        {
          questionSet: {
            ...makeQuestionSet({ id: 'qs-new', name: b.name ?? '', totalQuestions: b.questions?.length ?? 0 }),
            questions: b.questions ?? [],
          },
        },
        201
      );
    }),
    http.get(`${API}/organizations/:id/interview-templates`, async ({ request }) => {
      await rec.record(request);
      return ok({ templates: rows, pagination: pagination(rows.length) });
    }),
    http.post(`${API}/organizations/:id/interview-templates`, async ({ request }) => {
      await rec.record(request);
      return ok({ template: makeTemplate({ id: 'tp-new' }) }, 201);
    }),
    http.put(`${API}/organizations/:id/interview-templates/:templateId`, async ({ request }) => {
      await rec.record(request);
      return ok({ template: makeTemplate() });
    }),
    http.delete(`${API}/organizations/:id/interview-templates/:templateId`, async ({ request }) => {
      await rec.record(request);
      return ok({});
    })
  );
  const view = renderWithProviders(<InstituteTemplatesPage />, { path: instPath('/institute/templates'), route: ROUTE });
  return { ...view, rec, posts: () => rec.find('POST', `/organizations/${INST}/interview-templates`) };
}

describe('InstituteTemplatesPage (M07)', () => {
  it('[TC-FE-INST-103] lists templates with question set and size, scope and interview config', async () => {
    const { rec } = setup();
    await settle();
    const first = page().getByText('Frontend Mock Round').closest('tr') as HTMLElement;
    expect(first).toHaveTextContent('JavaScript Basics (8)');
    expect(first).toHaveTextContent('Org-wide');
    expect(first).toHaveTextContent('intermediate · en-IN · limit 5');
    const second = page().getByText('Analytics Screen').closest('tr') as HTMLElement;
    expect(second).toHaveTextContent('Data Analytics');
    expect(second).toHaveTextContent('inactive');
    expect(rec.find('GET', `/organizations/${INST}/question-sets`)[0].query).toEqual({ limit: '100' });
  });

  it('[TC-FE-INST-104] filters templates by course, batch and status', async () => {
    const { user, rec } = setup();
    await settle();
    await user.selectOptions(page().getByDisplayValue('All courses'), 'co-2');
    await user.selectOptions(page().getByDisplayValue('All batches'), 'ba-2');
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'active');
    await waitFor(() =>
      expect(rec.find('GET', `/organizations/${INST}/interview-templates`).at(-1)?.query).toEqual({
        page: '1',
        limit: '20',
        courseId: 'co-2',
        batchId: 'ba-2',
        status: 'active',
      })
    );
  });

  it('[TC-FE-INST-105] requires a name and then a question set before saving', async () => {
    const { user, posts } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    expect(page().getByRole('alert')).toHaveTextContent('Name is required');
    await user.type(field('Name'), 'Mock 2');
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    expect(page().getByRole('alert')).toHaveTextContent('Question set is required');
    expect(posts()).toHaveLength(0);
  });

  it('[TC-FE-INST-106] creates a template with a batch (course follows the batch) and a full interview config', async () => {
    const { user, posts } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.type(field('Name'), 'Data Round');
    await user.selectOptions(field<HTMLSelectElement>('Question Set'), 'SQL Joins (12 questions)');
    await user.selectOptions(field<HTMLSelectElement>('Batch (optional)'), 'ba-2');
    expect(field<HTMLSelectElement>('Course (set by batch)')).toHaveValue('co-2');
    expect(field<HTMLSelectElement>('Course (set by batch)')).toBeDisabled();
    await user.selectOptions(field<HTMLSelectElement>('Difficulty (optional)'), 'advanced');
    await user.selectOptions(field<HTMLSelectElement>('Style (optional)'), 'technical');
    await user.selectOptions(field<HTMLSelectElement>('Language (optional)'), 'hi-IN');
    await user.type(field('Question Limit (optional, 1-50)'), '10');
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({
      name: 'Data Round',
      description: null,
      questionSetId: 'qs-2',
      courseId: 'co-2',
      batchId: 'ba-2',
      interviewConfig: { difficulty: 'advanced', style: 'technical', language: 'hi-IN', questionLimit: 10 },
    });
  });

  it('[TC-FE-INST-107] an untouched interview config is sent as null and scope fields as null (org-wide)', async () => {
    const { user, posts } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.type(field('Name'), 'Org Round');
    await user.selectOptions(field<HTMLSelectElement>('Question Set'), 'qs-1');
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ name: 'Org Round', description: null, questionSetId: 'qs-1', courseId: null, batchId: null, interviewConfig: null });
  });

  it('[TC-FE-INST-108] the question limit is bounded 1-50: 51 is blocked by the field, 50 is accepted', async () => {
    const { user, posts } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.type(field('Name'), 'Limit Round');
    await user.selectOptions(field<HTMLSelectElement>('Question Set'), 'qs-1');
    const limit = field('Question Limit (optional, 1-50)');
    await user.type(limit, '51');
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    expect(limit.validity.rangeOverflow).toBe(true);
    expect(posts()).toHaveLength(0);
    await user.clear(limit);
    await user.type(limit, '50');
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toMatchObject({ interviewConfig: { questionLimit: 50 } });
  });

  it('[TC-FE-INST-109] the inline question-set creator validates, trims rows, drops blank ones and selects the new set', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.click(page().getByRole('button', { name: '+ Create Question Set' }));
    await user.click(page().getByRole('button', { name: 'Create Question Set' }));
    expect(page().getByRole('alert')).toHaveTextContent('Name is required');
    await user.type(page().getByPlaceholderText('Question set name'), '  React Hooks  ');
    await user.click(page().getByRole('button', { name: 'Create Question Set' }));
    expect(page().getByRole('alert')).toHaveTextContent('At least one question is required');
    await user.type(page().getByPlaceholderText('Question 1'), '  What does useEffect do?  ');
    await user.click(page().getByRole('button', { name: /Add Question/ }));
    await user.click(page().getByRole('button', { name: /Add Question/ }));
    await user.type(page().getByPlaceholderText('Question 2'), 'When is useMemo useful?');
    await user.type(page().getAllByPlaceholderText('Reference answer (optional)')[1], ' Expensive computations ');
    expect(page().getAllByRole('button', { name: 'Remove question' })).toHaveLength(3);
    await user.click(page().getByRole('button', { name: 'Create Question Set' }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/question-sets`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/question-sets`)[0].body).toEqual({
      name: 'React Hooks',
      questions: [
        { questionText: 'What does useEffect do?' },
        { questionText: 'When is useMemo useful?', referenceAnswer: 'Expensive computations' },
      ],
    });
    expect(await page().findByDisplayValue('React Hooks (2 questions)')).toBeInTheDocument();
    expect(page().queryByPlaceholderText('Question set name')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-110] shows an error when the question set cannot be created and keeps the entered rows', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/question-sets`, () => fail(409, 'A question set with this name already exists')));
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.click(page().getByRole('button', { name: '+ Create Question Set' }));
    await user.type(page().getByPlaceholderText('Question set name'), 'JavaScript Basics');
    await user.type(page().getByPlaceholderText('Question 1'), 'What is hoisting?');
    await user.click(page().getByRole('button', { name: 'Create Question Set' }));
    expect(await page().findByText('A question set with this name already exists')).toBeInTheDocument();
    expect(page().getByPlaceholderText('Question 1')).toHaveValue('What is hoisting?');
  });

  it('[TC-FE-INST-111] shows "No question sets yet" when the organization has none', async () => {
    const { user } = setup({ questionSets: [] });
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    expect(page().getByText('No question sets yet — create one above.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-112] edit pre-fills the template including its config and saves with PUT', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getAllByRole('button', { name: 'Edit template' })[0]);
    expect(field('Name')).toHaveValue('Frontend Mock Round');
    expect(field<HTMLSelectElement>('Question Set')).toHaveValue('qs-1');
    expect(field<HTMLSelectElement>('Difficulty (optional)')).toHaveValue('intermediate');
    expect(field('Question Limit (optional, 1-50)')).toHaveValue(5);
    await user.click(page().getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.find('PUT', `/organizations/${INST}/interview-templates/tp-1`)).toHaveLength(1));
    expect(rec.find('PUT', `/organizations/${INST}/interview-templates/tp-1`)[0].body).toMatchObject({
      name: 'Frontend Mock Round',
      description: 'Thirty minute React round',
      interviewConfig: { difficulty: 'intermediate', language: 'en-IN', questionLimit: 5 },
    });
  });

  it('[TC-FE-INST-113] deactivates an active template after confirmation; inactive ones have no deactivate action', async () => {
    const { user, rec } = setup();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await settle();
    expect(page().getAllByRole('button', { name: 'Deactivate template' })).toHaveLength(1);
    await user.click(page().getByRole('button', { name: 'Deactivate template' }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/interview-templates/tp-1`)).toHaveLength(1));
  });

  it('[TC-FE-INST-114] shows a server error when the template cannot be saved', async () => {
    const { user } = setup();
    server.use(http.post(`${API}/organizations/:id/interview-templates`, () => fail(400, 'Question set not found in this organization')));
    await settle();
    await user.click(page().getByRole('button', { name: /Add Template/ }));
    await user.type(field('Name'), 'Broken');
    await user.selectOptions(field<HTMLSelectElement>('Question Set'), 'qs-1');
    await user.click(page().getByRole('button', { name: 'Create Template' }));
    expect(await page().findByRole('alert')).toHaveTextContent('Question set not found in this organization');
  });

  it('[TC-FE-INST-115] a trainer (question-sets:manage) can create templates', async () => {
    setup({ role: 'trainer' });
    await settle();
    expect(page().getByRole('button', { name: /Add Template/ })).toBeInTheDocument();
    expect(page().getAllByRole('button', { name: 'Edit template' }).length).toBeGreaterThan(0);
  });

  it('[TC-FE-INST-116] an institute member (no question-sets:view) gets "No access" and templates are never requested', async () => {
    const { rec } = setup({ role: 'member' });
    await settle();
    expect(page().getByText("You don't have permission to view interview templates.")).toBeInTheDocument();
    expect(rec.find('GET', `/organizations/${INST}/interview-templates`)).toHaveLength(0);
  });

  it('[TC-FE-INST-117] shows the empty state when no template matches', async () => {
    setup({ templates: [] });
    await settle();
    expect(page().getByText('No templates match these filters.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-118] a company owner sees that interview templates are institute-only', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteTemplatesPage />, { path: `/organizations/${COMPANY.id}/institute/templates`, route: ROUTE });
    await settle();
    expect(page().getByText('Interview templates are only available for institute organizations.')).toBeInTheDocument();
  });

  it('[TC-FE-INST-119] a template list failure shows the error with Try Again', async () => {
    const { user } = setup();
    let calls = 0;
    server.use(
      http.get(`${API}/organizations/:id/interview-templates`, () => {
        calls += 1;
        return calls <= 2 ? fail(500, 'Templates unavailable') : ok({ templates: [makeTemplate({ createdAt: TS })], pagination: pagination(1) });
      })
    );
    await settle();
    expect(page().getByText("Couldn't load templates")).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('Frontend Mock Round')).toBeInTheDocument();
  });
});
