/**
 * QA-3 WS5: Coding assessment questions (M12 coding).
 * Pages: pages/employer/EmployerCodingQuestionsPage.tsx, pages/employer/EmployerCodingQuestionDetailPage.tsx
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerCodingQuestionsPage from '../../pages/employer/EmployerCodingQuestionsPage';
import EmployerCodingQuestionDetailPage from '../../pages/employer/EmployerCodingQuestionDetailPage';
import type {
  EmployerCodingQuestion,
  EmployerCodingQuestionSummary,
  EmployerCodingTestCase,
  EmployerJob,
} from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import {
  API,
  ARCHIVED_COMPANY,
  INSTITUTE,
  NOW,
  ORG,
  answerConfirm,
  captureRequests,
  ok,
  server,
  settle,
  sidebarNotificationsHandler,
  signInAs,
  signInInstituteOwner,
} from './helpers';

const summary = (overrides: Partial<EmployerCodingQuestionSummary> = {}): EmployerCodingQuestionSummary => ({
  id: 'cq-1',
  title: 'Two Sum',
  difficulty: 'easy',
  supportedLanguages: ['javascript', 'python'],
  status: 'ready',
  jobId: 'job-1',
  testCaseCount: 4,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const job = (overrides: Partial<EmployerJob> = {}): EmployerJob => ({
  id: 'job-1',
  organizationId: ORG,
  title: 'Backend Engineer',
  status: 'open',
  createdByMembershipId: 'mem-owner',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const question = (overrides: Partial<EmployerCodingQuestion> = {}): EmployerCodingQuestion => ({
  id: 'cq-1',
  organizationId: ORG,
  jobId: 'job-1',
  questionVersion: 'v1',
  title: 'Two Sum',
  description: 'Return indexes of two numbers adding up to target.',
  difficulty: 'easy',
  supportedLanguages: ['javascript'],
  competencyNames: ['Problem Solving'],
  skills: ['Arrays'],
  constraints: ['n <= 10^5'],
  examples: [{ input: '[2,7,11,15], 9', output: '[0,1]' }],
  starterCode: { javascript: 'function twoSum(nums, target) {}' },
  functionSignature: { name: 'twoSum', parameters: [{ name: 'nums', type: 'number[]' }], returnType: 'number[]' },
  timeLimitMs: 2000,
  memoryLimitMb: 256,
  status: 'draft',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const testCase = (overrides: Partial<EmployerCodingTestCase> = {}): EmployerCodingTestCase => ({
  id: 'tc-1',
  codingQuestionId: 'cq-1',
  type: 'sample',
  input: '[2,7], 9',
  expectedOutput: '[0,1]',
  weight: 1,
  order: 1,
  status: 'active',
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

// ---------------------------------------------------------------------------
// List page
// ---------------------------------------------------------------------------

let listStore: EmployerCodingQuestionSummary[] = [];
function codingList(list: EmployerCodingQuestionSummary[], jobs: EmployerJob[] = [job()]) {
  listStore = list;
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/coding-questions`, () => ok({ questions: listStore })),
    http.get(`${API}/organizations/:organizationId/jobs`, () => ok({ jobs, pagination: { page: 1, limit: 100, total: jobs.length, pages: 1 } }))
  );
}

async function renderList(org = ORG) {
  const r = renderWithProviders(<EmployerCodingQuestionsPage />, {
    path: `/organizations/${org}/employer/coding-questions`,
    route: '/organizations/:organizationId/employer/coding-questions',
    extraRoutes: undefined,
  });
  await settle();
  return r;
}

async function openCreateForm() {
  const r = await renderList();
  await r.user.click(screen.getByRole('button', { name: 'Create' }));
  return r;
}

describe('EmployerCodingQuestionsPage', () => {
  it('[TC-FE-CODE-001] lists questions with difficulty, languages, status, test-case count and link type', async () => {
    signInAs('COMPANY_OWNER');
    codingList([summary(), summary({ id: 'cq-2', title: 'LRU Cache', difficulty: 'hard', status: 'draft', interviewId: 'iv-1', testCaseCount: 0 })]);
    await renderList();
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByRole('link', { name: 'Two Sum' })).toHaveAttribute('href', `/organizations/${ORG}/employer/coding-questions/cq-1`);
    expect(within(rows[0]).getByText('javascript, python')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Job-level')).toBeInTheDocument();
    expect(within(rows[1]).getByText('hard')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Interview-linked')).toBeInTheDocument();
    expect(within(rows[1]).getByText('0')).toBeInTheDocument();
  });

  it('[TC-FE-CODE-002] empty list reads "No coding questions yet."', async () => {
    signInAs('COMPANY_OWNER');
    codingList([]);
    await renderList();
    expect(screen.getByText('No coding questions yet.')).toBeInTheDocument();
  });

  it.each([
    ['TC-FE-CODE-003', 'COMPANY_OWNER', true],
    ['TC-FE-CODE-004', 'RECRUITER', true],
    ['TC-FE-CODE-005', 'COMPANY_TRAINER', true],
    ['TC-FE-CODE-006', 'ORG_MEMBER', false],
  ] as const)('[%s] %s can list; Create and the jobs lookup follow interviews:manage (allowed=%s)', async (_id, role, allowed) => {
    signInAs(role);
    codingList([summary()]);
    const cap = captureRequests();
    await renderList();
    expect(screen.getByRole('link', { name: 'Two Sum' })).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Create' })).toBe(allowed);
    expect(cap.find('GET', '/jobs').length > 0).toBe(allowed);
    cap.stop();
  });

  it('[TC-FE-CODE-007] Create Draft stays disabled until job, title, description and at least one language are set', async () => {
    signInAs('COMPANY_OWNER');
    codingList([]);
    const { user } = await openCreateForm();
    const submit = screen.getByRole('button', { name: 'Create Draft' });
    expect(submit).toBeDisabled();
    await user.selectOptions(screen.getByDisplayValue('Select a job...'), 'job-1');
    await user.type(screen.getByPlaceholderText('Two Sum'), 'Valid Parentheses');
    expect(submit).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Problem statement...'), 'Check bracket balance.');
    expect(submit).toBeEnabled();
    await user.click(screen.getByRole('checkbox', { name: 'javascript' }));
    expect(screen.getByRole('checkbox', { name: 'javascript' })).not.toBeChecked();
    expect(submit).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'python' }));
    expect(submit).toBeEnabled();
  });

  it('[TC-FE-CODE-008] creates a draft with the chosen settings and navigates to its editor', async () => {
    signInAs('COMPANY_OWNER');
    codingList([], [job(), job({ id: 'job-2', title: 'Frontend Engineer' })]);
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/coding-questions`, async ({ request }) => {
        sent = await request.json();
        return ok(question({ id: 'cq-new' }), 201);
      })
    );
    const { user } = await openCreateForm();
    await user.selectOptions(screen.getByDisplayValue('Select a job...'), 'job-2');
    await user.type(screen.getByPlaceholderText('Two Sum'), 'Valid Parentheses');
    await user.type(screen.getByPlaceholderText('Problem statement...'), 'Check bracket balance.');
    await user.selectOptions(screen.getByDisplayValue('Medium'), 'hard');
    await user.click(screen.getByRole('checkbox', { name: 'typescript' }));
    const [time, memory] = screen.getAllByRole('spinbutton');
    await user.clear(time);
    await user.type(time, '3000');
    await user.clear(memory);
    await user.type(memory, '512');
    await user.click(screen.getByRole('button', { name: 'Create Draft' }));
    await settle();
    expect(sent).toEqual({
      jobId: 'job-2',
      title: 'Valid Parentheses',
      description: 'Check bracket balance.',
      difficulty: 'hard',
      supportedLanguages: ['javascript', 'typescript'],
      timeLimitMs: 3000,
      memoryLimitMb: 512,
    });
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/coding-questions/cq-new`);
  });

  it('[TC-FE-CODE-009] time and memory inputs carry the documented bounds (500-10000 ms, 16-1024 MB)', async () => {
    signInAs('COMPANY_OWNER');
    codingList([]);
    await openCreateForm();
    const [time, memory] = screen.getAllByRole('spinbutton');
    expect(time).toHaveAttribute('min', '500');
    expect(time).toHaveAttribute('max', '10000');
    expect(memory).toHaveAttribute('min', '16');
    expect(memory).toHaveAttribute('max', '1024');
  });

  it('[TC-FE-CODE-010] backend validation errors (e.g. out-of-range limit) are shown and the form stays open', async () => {
    signInAs('COMPANY_OWNER');
    codingList([]);
    server.use(http.post(`${API}/organizations/:organizationId/coding-questions`, () => fail(400, 'timeLimitMs must be between 500 and 10000')));
    const { user } = await openCreateForm();
    await user.selectOptions(screen.getByDisplayValue('Select a job...'), 'job-1');
    await user.type(screen.getByPlaceholderText('Two Sum'), 'X');
    await user.type(screen.getByPlaceholderText('Problem statement...'), 'Y');
    await user.click(screen.getByRole('button', { name: 'Create Draft' }));
    await settle();
    expect(screen.getByText('timeLimitMs must be between 500 and 10000')).toBeInTheDocument();
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/coding-questions`);
  });

  it('[TC-FE-CODE-011] list failure shows the error and Try Again reloads', async () => {
    signInAs('COMPANY_OWNER');
    codingList([]);
    server.use(http.get(`${API}/organizations/:organizationId/coding-questions`, () => fail(500, 'Coding service unavailable')));
    const { user } = await renderList();
    expect(screen.getByText('Coding service unavailable')).toBeInTheDocument();
    codingList([summary()]);
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('link', { name: 'Two Sum' })).toBeInTheDocument();
  });

  it('[TC-FE-CODE-012] archived organization: list stays visible but Create is hidden', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    codingList([summary()]);
    await renderList();
    expect(screen.getByRole('link', { name: 'Two Sum' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create' })).not.toBeInTheDocument();
  });

  it('[TC-FE-CODE-013] an institute organization sees "Not available" for coding assessments', async () => {
    signInInstituteOwner();
    server.use(sidebarNotificationsHandler());
    await renderList(INSTITUTE.id);
    expect(screen.getByText("You don't have access to coding assessments.")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Detail page
// ---------------------------------------------------------------------------

let qStore: EmployerCodingQuestion | null = null;
let tcStore: EmployerCodingTestCase[] = [];
function codingDetail(q: EmployerCodingQuestion | null, cases: EmployerCodingTestCase[] = [testCase()]) {
  qStore = q;
  tcStore = cases;
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/coding-questions/:id`, () => (qStore ? ok(qStore) : fail(404, 'Coding question not found'))),
    http.get(`${API}/organizations/:organizationId/coding-questions/:id/test-cases`, () => ok({ testCases: tcStore }))
  );
}

async function renderDetail() {
  const r = renderWithProviders(<EmployerCodingQuestionDetailPage />, {
    path: `/organizations/${ORG}/employer/coding-questions/cq-1`,
    route: '/organizations/:organizationId/employer/coding-questions/:codingQuestionId',
  });
  await settle();
  return r;
}

describe('EmployerCodingQuestionDetailPage', () => {
  it('[TC-FE-CODE-014] hydrates the draft editor from the question (one item per line, starter code per language)', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question({ competencyNames: ['Problem Solving', 'Data Structures'] }));
    await renderDetail();
    expect(screen.getByRole('heading', { name: 'Two Sum' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Return indexes of two numbers adding up to target.')).toBeEnabled();
    expect(screen.getByDisplayValue('Problem Solving\nData Structures', { normalizer: (v) => v })).toBeInTheDocument();
    expect(screen.getByDisplayValue('function twoSum(nums, target) {}')).toBeInTheDocument();
    expect(screen.getByDisplayValue('twoSum')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
  });

  it('[TC-FE-CODE-015] Save Changes sends trimmed line lists, drops blank examples and the edited signature', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question());
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.patch(`${API}/organizations/:organizationId/coding-questions/:id`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return ok(question({ title: String(sent.title) }));
      })
    );
    const { user } = await renderDetail();
    const skills = screen.getByDisplayValue('Arrays');
    await user.clear(skills);
    await user.type(skills, '  Arrays  {Enter}{Enter}Hash Maps');
    await user.click(screen.getByRole('button', { name: /Add Example/ }));
    const title = screen.getByDisplayValue('Two Sum');
    await user.clear(title);
    await user.type(title, 'Two Sum II');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await settle();
    expect(sent).not.toBeNull();
    expect(sent!.title).toBe('Two Sum II');
    expect(sent!.skills).toEqual(['Arrays', 'Hash Maps']);
    expect(sent!.examples).toEqual([{ input: '[2,7,11,15], 9', output: '[0,1]' }]);
    expect(sent!.functionSignature).toEqual({ name: 'twoSum', returnType: 'number[]', parameters: [{ name: 'nums', type: 'number[]' }] });
    expect(screen.getByRole('heading', { name: 'Two Sum II' })).toBeInTheDocument();
  });

  it('[TC-FE-CODE-016] clearing the function name omits functionSignature from the update', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question());
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.patch(`${API}/organizations/:organizationId/coding-questions/:id`, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return ok(question({ functionSignature: undefined }));
      })
    );
    const { user } = await renderDetail();
    await user.clear(screen.getByDisplayValue('twoSum'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await settle();
    expect(sent).not.toBeNull();
    expect('functionSignature' in sent!).toBe(false);
  });

  it('[TC-FE-CODE-017] save failure is shown next to the Save button', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question());
    server.use(http.patch(`${API}/organizations/:organizationId/coding-questions/:id`, () => fail(409, 'Only draft questions can be edited')));
    const { user } = await renderDetail();
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await settle();
    expect(screen.getByText('Only draft questions can be edited')).toBeInTheDocument();
  });

  it('[TC-FE-CODE-018] test cases table shows Sample/Hidden badges and weights; empty state when none', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question(), [testCase(), testCase({ id: 'tc-2', type: 'hidden', input: '[3,3], 6', weight: 5, order: 2 })]);
    await renderDetail();
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('Sample')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Hidden')).toBeInTheDocument();
    expect(within(rows[1]).getByText('5')).toBeInTheDocument();
  });

  it('[TC-FE-CODE-019] Add Test Case requires input and expected output, posts the case and reloads the table', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question({ examples: [] }), []);
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/coding-questions/:id/test-cases`, async ({ request }) => {
        sent = await request.json();
        tcStore = [testCase({ id: 'tc-9', type: 'hidden', input: '[1,2], 3', expectedOutput: '[0,1]', weight: 3 })];
        return ok(tcStore[0], 201);
      })
    );
    const { user } = await renderDetail();
    expect(screen.getByText('No test cases yet.')).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Add Test Case' });
    expect(add).toBeDisabled();
    await user.selectOptions(screen.getByDisplayValue('Sample (candidate-visible)'), 'hidden');
    await user.type(screen.getByPlaceholderText('Input'), '[[1,2], 3');
    expect(add).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Expected Output'), '[[0,1]');
    const weight = screen.getByPlaceholderText('Weight');
    await user.clear(weight);
    await user.type(weight, '3');
    await user.click(add);
    await settle();
    expect(sent).toEqual({ type: 'hidden', input: '[1,2], 3', expectedOutput: '[0,1]', weight: 3 });
    expect(within(screen.getAllByRole('row')[1]).getByText('Hidden')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Input')).toHaveValue('');
  });

  it('[TC-FE-CODE-020] removing a test case sends DELETE and reloads', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question(), [testCase()]);
    let removed = '';
    server.use(
      http.delete(`${API}/organizations/:organizationId/coding-questions/:id/test-cases/:tcId`, ({ params }) => {
        removed = String(params.tcId);
        tcStore = [];
        return ok(testCase({ status: 'archived' }));
      })
    );
    const { user } = await renderDetail();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await settle();
    expect(removed).toBe('tc-1');
    expect(screen.getByText('No test cases yet.')).toBeInTheDocument();
  });

  it('[TC-FE-CODE-021] Mark Ready failure (e.g. no hidden test case) is shown; success turns the editor read-only', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question());
    server.use(http.post(`${API}/organizations/:organizationId/coding-questions/:id/ready`, () => fail(409, 'At least one hidden test case is required')));
    const { user } = await renderDetail();
    await user.click(screen.getByRole('button', { name: 'Mark Ready' }));
    await settle();
    expect(screen.getByText('At least one hidden test case is required')).toBeInTheDocument();
    server.use(http.post(`${API}/organizations/:organizationId/coding-questions/:id/ready`, () => ok(question({ status: 'ready' }))));
    await user.click(screen.getByRole('button', { name: 'Mark Ready' }));
    await settle();
    expect(screen.getByText('This question is ready and read-only except archive.')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Two Sum')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Test Case' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark Ready' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
  });

  it('[TC-FE-CODE-022] Archive asks for confirmation and, when confirmed, removes all manage actions', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question({ status: 'ready' }));
    const confirm = answerConfirm(false);
    let archived = 0;
    server.use(
      http.post(`${API}/organizations/:organizationId/coding-questions/:id/archive`, () => {
        archived += 1;
        return ok(question({ status: 'archived' }));
      })
    );
    const { user } = await renderDetail();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(archived).toBe(0);
    confirm.mockImplementation(() => true);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await settle();
    expect(archived).toBe(1);
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(screen.getByText('This question is archived and read-only except archive.')).toBeInTheDocument();
  });

  it('[TC-FE-CODE-023] a ready question is fully read-only for editing (inputs disabled, no add/remove)', async () => {
    signInAs('RECRUITER');
    codingDetail(question({ status: 'ready' }), [testCase()]);
    await renderDetail();
    expect(screen.getByDisplayValue('Return indexes of two numbers adding up to target.')).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'javascript' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Example/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-CODE-024] load failure (404) shows the message with Try Again', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(null, []);
    const { user } = await renderDetail();
    expect(screen.getByText('Coding question not found')).toBeInTheDocument();
    codingDetail(question());
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'Two Sum' })).toBeInTheDocument();
  });

  it('[TC-FE-CODE-025] test-case load failure shows its own error without hiding the editor', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question());
    server.use(http.get(`${API}/organizations/:organizationId/coding-questions/:id/test-cases`, () => fail(500, 'Test cases unavailable')));
    await renderDetail();
    expect(screen.getByText('Test cases unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
  });

  it('[TC-FE-CODE-026] ORG_MEMBER sees no Mark Ready / Archive actions on a draft', async () => {
    signInAs('ORG_MEMBER');
    codingDetail(question());
    await renderDetail();
    expect(screen.getByRole('heading', { name: 'Two Sum' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark Ready' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });

  it('[TC-FE-CODE-027] adding and removing examples and parameters updates the editor rows', async () => {
    signInAs('COMPANY_OWNER');
    codingDetail(question({ examples: [], functionSignature: undefined }));
    const { user } = await renderDetail();
    expect(screen.queryByPlaceholderText('Output')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Add Example/ }));
    await user.click(screen.getByRole('button', { name: /Add Example/ }));
    expect(screen.getAllByPlaceholderText('Output')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: /Add Parameter/ }));
    expect(screen.getByPlaceholderText('Parameter name')).toBeInTheDocument();
  });
});
