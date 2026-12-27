import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerJobsPage from '../../pages/employer/EmployerJobsPage';
import EmployerJobFormPage from '../../pages/employer/EmployerJobFormPage';
import { EMPTY_JOB_FORM, jobFormToPayload, jobToFormState, parseListText } from '../../pages/employer/jobFormUtils';
import type { EmployerJob } from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, INSTITUTE, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { INST, ORG, controlAfterLabel, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';
import { makeJob } from './fixtures';

const JOBS: EmployerJob[] = [
  makeJob(),
  makeJob({ id: 'job-2', title: 'Data Analyst', jobCode: undefined, department: undefined, location: undefined, workplaceType: undefined, employmentType: undefined, openings: undefined, status: 'draft' }),
];

interface JobsOpts {
  role?: RoleCode;
  jobs?: EmployerJob[];
  total?: number;
  orgId?: string;
}

function renderJobs({ role = 'COMPANY_OWNER', jobs = JOBS, total, orgId = ORG }: JobsOpts = {}) {
  SESSIONS[role]();
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/${orgId}/jobs`, async ({ request }) => {
      await rec.record(request);
      return ok({ jobs, pagination: pagination(total ?? jobs.length) });
    })
  );
  const view = renderWithProviders(<EmployerJobsPage />, { path: orgPath('/employer/jobs', orgId), route: '/organizations/:organizationId/employer/jobs' });
  return { ...view, rec };
}

describe('EmployerJobsPage (M09)', () => {
  it('[TC-FE-EMP-001] lists jobs with code, department, location, type, openings and status; clicking a row opens the job', async () => {
    const { user } = renderJobs();
    await screen.findByText('Senior Backend Engineer');
    await settle();
    const row = screen.getByText('Senior Backend Engineer').closest('tr') as HTMLElement;
    expect(within(row).getByText('BE-101')).toBeInTheDocument();
    expect(within(row).getByText('Engineering')).toBeInTheDocument();
    expect(within(row).getByText('Hybrid · Full-time')).toBeInTheDocument();
    expect(within(row).getByText('2')).toBeInTheDocument();
    expect(within(row).getByText('Open')).toBeInTheDocument();
    await user.click(row);
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/job-1`);
  });

  it('[TC-FE-EMP-002] missing optional job fields render as a dash, never "undefined"', async () => {
    renderJobs();
    await screen.findByText('Data Analyst');
    await settle();
    const row = screen.getByText('Data Analyst').closest('tr') as HTMLElement;
    expect(within(row).getAllByText('—')).toHaveLength(5);
    expect(within(row).getByText('Draft')).toBeInTheDocument();
    expect(row.textContent).not.toMatch(/undefined|NaN/);
  });

  it('[TC-FE-EMP-003] search, status, department, workplace and employment filters are sent to the API and reset paging', async () => {
    const { user, rec } = renderJobs({ total: 45 });
    await screen.findByText('Senior Backend Engineer');
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.calls.at(-1)?.query.page).toBe('2'));
    await user.type(screen.getByPlaceholderText(/Search title, code/), 'ba');
    const [status, workplace, employment] = screen.getAllByRole('combobox');
    await user.selectOptions(status, 'paused');
    await user.type(screen.getByPlaceholderText('Department'), 'QA');
    await user.selectOptions(workplace, 'remote');
    await user.selectOptions(employment, 'contract');
    await waitFor(() =>
      expect(rec.calls.at(-1)?.query).toEqual({ page: '1', limit: '20', status: 'paused', department: 'QA', workplaceType: 'remote', employmentType: 'contract', search: 'ba' })
    );
  });

  it('[TC-FE-EMP-004] paginates 45 jobs (3 pages of 20) with disabled edges', async () => {
    const { user } = renderJobs({ total: 45 });
    expect(await screen.findByText('Page 1 of 3 · 45 total')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await user.click(await screen.findByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Page 3 of 3 · 45 total')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('[TC-FE-EMP-005] empty list invites a manager to create the first job and New Job opens the form', async () => {
    const { user } = renderJobs({ jobs: [] });
    expect(await screen.findByText('No jobs yet')).toBeInTheDocument();
    expect(screen.getByText('Create your first job posting to get started.')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: /New Job/ });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[1]);
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/new`);
  });

  it('[TC-FE-EMP-006] ORG_MEMBER can read jobs (organization:view) but gets no create controls, even in the empty state', async () => {
    renderJobs({ role: 'ORG_MEMBER', jobs: [] });
    expect(await screen.findByText('No job postings match these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Job/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-007] RECRUITER (interviews:manage) can create jobs', async () => {
    renderJobs({ role: 'RECRUITER' });
    await screen.findByText('Senior Backend Engineer');
    expect(screen.getByRole('button', { name: /New Job/ })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-008] a failed load shows the server reason and Try Again recovers', async () => {
    SESSIONS.COMPANY_OWNER();
    let healthy = false;
    server.use(
      http.get(`${API}/organizations/${ORG}/jobs`, () => (healthy ? ok({ jobs: JOBS, pagination: pagination(2) }) : fail(500, 'Jobs service unavailable')))
    );
    const { user } = renderWithProviders(<EmployerJobsPage />, { path: orgPath('/employer/jobs'), route: '/organizations/:organizationId/employer/jobs' });
    expect(await screen.findByText("Couldn't load jobs")).toBeInTheDocument();
    await settle();
    expect(screen.getByText('Jobs service unavailable')).toBeInTheDocument();
    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Senior Backend Engineer')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-009] a 429 rate-limit response surfaces the backend message instead of a blank list', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.get(`${API}/organizations/${ORG}/jobs`, () => fail(429, 'Too many requests. Please try again in 30 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 30 })));
    renderWithProviders(<EmployerJobsPage />, { path: orgPath('/employer/jobs'), route: '/organizations/:organizationId/employer/jobs' });
    expect(await screen.findByText('Too many requests. Please try again in 30 seconds.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-010] an institute organization gets "Not available" and jobs are never requested', async () => {
    const { rec } = renderJobs({ role: 'INSTITUTE_OWNER', orgId: INST });
    expect(await screen.findByText('Jobs are only available for company organizations.')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-011] an archived company keeps jobs viewable but hides creation', async () => {
    SESSIONS.COMPANY_OWNER();
    actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
    server.use(http.get(`${API}/organizations/${ORG}/jobs`, () => ok({ jobs: JOBS, pagination: pagination(2) })));
    renderWithProviders(<EmployerJobsPage />, { path: orgPath('/employer/jobs'), route: '/organizations/:organizationId/employer/jobs' });
    expect(await screen.findByText('Senior Backend Engineer')).toBeInTheDocument();
    expect(screen.getByText(/This organization is archived. Jobs remain viewable/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Job/ })).not.toBeInTheDocument();
  });
});

function renderForm(role: RoleCode = 'COMPANY_OWNER', orgId = ORG) {
  SESSIONS[role]();
  const rec = recorder();
  server.use(
    http.post(`${API}/organizations/${orgId}/jobs`, async ({ request }) => {
      await rec.record(request);
      return ok({ job: makeJob({ id: 'job-new' }) }, 201);
    })
  );
  const view = renderWithProviders(<EmployerJobFormPage />, { path: orgPath('/employer/jobs/new', orgId), route: '/organizations/:organizationId/employer/jobs/new' });
  return { ...view, rec };
}

describe('EmployerJobFormPage (M09)', () => {
  it('[TC-FE-EMP-015] Title is required; nothing is sent while it is blank', async () => {
    const { user, rec, container } = renderForm();
    await screen.findByRole('heading', { name: 'New Job' });
    await user.type(controlAfterLabel(container, 'Title'), '   ');
    await user.click(screen.getByRole('button', { name: 'Create Job' }));
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-016] creates a job with parsed lists, numeric fields and deadline, then opens the new job', async () => {
    const { user, rec, container } = renderForm();
    await screen.findByRole('heading', { name: 'New Job' });
    const f = (label: string) => controlAfterLabel(container, label);
    await user.type(f('Title'), ' QA Lead ');
    await user.type(f('Job Code (optional)'), 'QA-7');
    await user.selectOptions(f('Workplace Type'), 'remote');
    await user.selectOptions(f('Employment Type'), 'contract');
    await user.type(f('Min Experience (years)'), '0');
    await user.type(f('Max Experience (years)'), '3');
    await user.type(f('Openings'), '1');
    await user.type(f('Required Skills (one per line, or comma-separated)'), 'Playwright, Vitest{enter}{enter}  Jest  ');
    await user.type(f('Salary Min (optional)'), '1000');
    await user.type(f('Currency (optional)'), ' inr ');
    await user.type(f('Application Deadline (optional)'), '2027-02-15');
    await user.click(screen.getByRole('button', { name: 'Create Job' }));
    await waitFor(() => expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/job-new`));
    expect(rec.calls[0].body).toEqual({
      title: 'QA Lead',
      jobCode: 'QA-7',
      workplaceType: 'remote',
      employmentType: 'contract',
      experienceMinYears: 0,
      experienceMaxYears: 3,
      openings: 1,
      responsibilities: [],
      requiredSkills: ['Playwright', 'Vitest', 'Jest'],
      preferredSkills: [],
      salaryMin: 1000,
      salaryCurrency: 'inr',
      applicationDeadline: '2027-02-15',
    });
  });

  it('[TC-FE-EMP-017] a backend validation error (e.g. min experience above max) is shown and the form stays editable', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.post(`${API}/organizations/${ORG}/jobs`, () => fail(400, 'experienceMinYears cannot be greater than experienceMaxYears')));
    const { user, container } = renderWithProviders(<EmployerJobFormPage />, { path: orgPath('/employer/jobs/new'), route: '/organizations/:organizationId/employer/jobs/new' });
    await screen.findByRole('heading', { name: 'New Job' });
    await user.type(controlAfterLabel(container, 'Title'), 'QA Lead');
    await user.type(controlAfterLabel(container, 'Min Experience (years)'), '9');
    await user.type(controlAfterLabel(container, 'Max Experience (years)'), '2');
    await user.click(screen.getByRole('button', { name: 'Create Job' }));
    expect(await screen.findByText('experienceMinYears cannot be greater than experienceMaxYears')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Job' })).toBeEnabled();
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/new`);
  });

  it('[TC-FE-EMP-018] ORG_MEMBER (no interviews:manage) cannot open the create form', async () => {
    renderForm('ORG_MEMBER');
    expect(await screen.findByText("You don't have permission to create jobs.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create Job' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-019] an archived company explains that job creation is disabled', async () => {
    SESSIONS.COMPANY_OWNER();
    actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
    renderWithProviders(<EmployerJobFormPage />, { path: orgPath('/employer/jobs/new'), route: '/organizations/:organizationId/employer/jobs/new' });
    expect(await screen.findByText('This organization is archived — creating jobs is disabled.')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-020] an institute owner gets "Not available" instead of the job form', async () => {
    renderForm('INSTITUTE_OWNER', INST);
    expect(await screen.findByText('Jobs are only available for company organizations.')).toBeInTheDocument();
    expect(INSTITUTE.type).toBe('institute');
  });

  it('[TC-FE-EMP-021] Cancel returns to the job list without creating anything', async () => {
    const { user, rec } = renderForm();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs`);
    expect(rec.calls).toHaveLength(0);
  });
});

describe('jobFormUtils (M09)', () => {
  it('[TC-FE-EMP-025] parseListText splits on commas and CR/LF newlines, trims and drops empty entries', () => {
    expect(parseListText('a, b\r\nc\n\n , d,')).toEqual(['a', 'b', 'c', 'd']);
    expect(parseListText('')).toEqual([]);
    expect(parseListText(' , \n ')).toEqual([]);
  });

  it('[TC-FE-EMP-026] jobToFormState keeps zero values, joins lists by newline, trims the deadline to a date and blanks missing fields', () => {
    const state = jobToFormState(makeJob({ experienceMinYears: 0, openings: 0, salaryMax: undefined, jobCode: undefined, preferredSkills: [] }));
    expect(state.experienceMinYears).toBe('0');
    expect(state.openings).toBe('0');
    expect(state.salaryMax).toBe('');
    expect(state.jobCode).toBe('');
    expect(state.requiredSkillsText).toBe('Node.js\nMongoDB');
    expect(state.preferredSkillsText).toBe('');
    expect(state.applicationDeadline).toBe('2027-01-31');
  });

  it('[TC-FE-EMP-027] jobFormToPayload converts numbers (including "0"), trims text, and sends empty lists for blank list fields', () => {
    const payload = jobFormToPayload({ ...EMPTY_JOB_FORM, title: '  T  ', openings: '0', salaryMax: '15', description: '   ' });
    expect(payload).toEqual({
      title: 'T',
      jobCode: undefined,
      department: undefined,
      location: undefined,
      workplaceType: undefined,
      employmentType: undefined,
      experienceMinYears: undefined,
      experienceMaxYears: undefined,
      openings: 0,
      description: undefined,
      responsibilities: [],
      requiredSkills: [],
      preferredSkills: [],
      salaryMin: undefined,
      salaryMax: 15,
      salaryCurrency: undefined,
      applicationDeadline: undefined,
    });
  });

  it('[TC-FE-EMP-028] a job survives a form round trip unchanged in every editable field', () => {
    const job = makeJob({ applicationDeadline: '2027-01-31' });
    const payload = jobFormToPayload(jobToFormState(job));
    expect(payload).toEqual({
      title: job.title,
      jobCode: job.jobCode,
      department: job.department,
      location: job.location,
      workplaceType: job.workplaceType,
      employmentType: job.employmentType,
      experienceMinYears: job.experienceMinYears,
      experienceMaxYears: job.experienceMaxYears,
      openings: job.openings,
      description: job.description,
      responsibilities: job.responsibilities,
      requiredSkills: job.requiredSkills,
      preferredSkills: job.preferredSkills,
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      salaryCurrency: job.salaryCurrency,
      applicationDeadline: '2027-01-31',
    });
  });
});
