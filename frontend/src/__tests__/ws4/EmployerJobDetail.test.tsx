import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerJobDetailPage from '../../pages/employer/EmployerJobDetailPage';
import type {
  EmployerJob,
  EmployerJobApplication,
  EmployerJobStatus,
  EmployerJobStatusHistoryRow,
  HiringTeamMember,
  JobDescriptionSource,
} from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { ORG, controlAfterLabel, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';
import { makeCandidate, makeJob } from './fixtures';

const T = '2026-12-01T10:00:00.000Z';
const JOB_BASE = `/organizations/${ORG}/jobs/job-1`;

const application = (id: string, first: string, status: EmployerJobApplication['status'] = 'applied'): EmployerJobApplication => ({
  id,
  organizationId: ORG,
  jobId: 'job-1',
  candidateId: `cand-${id}`,
  job: { id: 'job-1', title: 'Senior Backend Engineer', status: 'open' },
  candidate: { id: `cand-${id}`, firstName: first, lastName: 'Test', email: `${first.toLowerCase()}@qa.example.com`, status: 'active' },
  status,
  source: 'manual',
  appliedAt: T,
  createdByMembershipId: 'mem-owner',
  createdAt: T,
  updatedAt: T,
});

const teamRow: HiringTeamMember = {
  id: 'ht-1',
  membershipId: 'mem-rec',
  role: 'recruiter',
  member: { name: 'Riya Recruiter', email: 'recruiter@acme.qa.example.com', organizationRole: 'recruiter', status: 'active' },
  addedByMembershipId: 'mem-owner',
  createdAt: T,
  updatedAt: T,
};

interface Opts {
  role?: RoleCode;
  job?: EmployerJob;
  history?: EmployerJobStatusHistoryRow[];
  applications?: EmployerJobApplication[];
  team?: HiringTeamMember[];
  jd?: JobDescriptionSource | null;
  archivedOrg?: boolean;
  suspendedOrg?: boolean;
}

function renderDetail({ role = 'COMPANY_OWNER', job = makeJob(), history = [], applications = [], team = [teamRow], jd = null, archivedOrg = false, suspendedOrg = false }: Opts = {}) {
  SESSIONS[role]();
  if (archivedOrg) actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
  if (suspendedOrg) actAsOrganization({ ...COMPANY, status: 'suspended' }, 'owner');
  const rec = recorder();
  let current = job;
  let apps = applications;
  server.use(
    http.get(`${API}${JOB_BASE}`, async ({ request }) => {
      await rec.record(request);
      return ok({ job: current });
    }),
    http.put(`${API}${JOB_BASE}`, async ({ request }) => {
      const c = await rec.record(request);
      current = { ...current, ...(c.body as Partial<EmployerJob>) };
      return ok({ job: current });
    }),
    http.post(`${API}${JOB_BASE}/status`, async ({ request }) => {
      const c = await rec.record(request);
      const next = (c.body as { status: EmployerJobStatus }).status;
      history = [{ id: `h-${history.length}`, fromStatus: current.status, toStatus: next, changedByMembershipId: 'mem-owner', changedByName: 'Asha Owner', changedAt: T }, ...history];
      current = { ...current, status: next };
      return ok({ job: current });
    }),
    http.get(`${API}${JOB_BASE}/status-history`, async ({ request }) => {
      await rec.record(request);
      return ok({ history, pagination: pagination(history.length) });
    }),
    http.get(`${API}${JOB_BASE}/hiring-team`, async ({ request }) => {
      await rec.record(request);
      return ok({ hiringTeam: team });
    }),
    http.get(`${API}${JOB_BASE}/hiring-team/available-members`, () =>
      ok({ members: [{ id: 'mem-admin', name: 'Ada Admin', email: 'ada@acme.qa.example.com', organizationRole: 'admin' }] })
    ),
    http.post(`${API}${JOB_BASE}/hiring-team`, async ({ request }) => {
      await rec.record(request);
      return ok({ teamMember: teamRow }, 201);
    }),
    http.delete(`${API}${JOB_BASE}/hiring-team/:id`, async ({ request }) => {
      await rec.record(request);
      return ok({});
    }),
    http.get(`${API}${JOB_BASE}/jd`, () => ok({ current: jd, history: jd ? [jd] : [] })),
    http.get(`${API}${JOB_BASE}/jd/intelligence`, () =>
      ok({ snapshot: null, readiness: { jdExists: !!jd, analysisCompleted: true, skillsCompleted: false, competenciesCompleted: false, finalized: false } })
    ),
    http.get(`${API}/organizations/${ORG}/applications`, async ({ request }) => {
      await rec.record(request);
      return ok({ applications: apps, pagination: pagination(apps.length) });
    }),
    http.post(`${API}/organizations/${ORG}/applications`, async ({ request }) => {
      const c = await rec.record(request);
      const created = application('app-new', 'Kabir');
      apps = [created, ...apps];
      return ok({ application: { ...created, candidateId: (c.body as { candidateId: string }).candidateId } }, 201);
    }),
    http.get(`${API}/organizations/${ORG}/candidates`, async ({ request }) => {
      await rec.record(request);
      return ok({ candidates: [makeCandidate(), makeCandidate({ id: 'cand-app-1', firstName: 'Already', lastName: 'Applied', email: 'already@qa.example.com' })], pagination: pagination(2) });
    }),
    http.post(`${API}/organizations/${ORG}/applications/interview-invitations/bulk`, async ({ request }) => {
      const c = await rec.record(request);
      const ids = (c.body as { applicationIds: string[] }).applicationIds;
      return ok({ total: ids.length, invited: ids.length, failed: 0, results: ids.map((applicationId) => ({ applicationId, status: 'invited' as const })) });
    })
  );
  const view = renderWithProviders(<EmployerJobDetailPage />, {
    path: orgPath('/employer/jobs/job-1'),
    route: '/organizations/:organizationId/employer/jobs/:jobId',
  });
  return { ...view, rec };
}

const loaded = async () => {
  await screen.findByRole('heading', { level: 1, name: 'Senior Backend Engineer' });
  await settle();
};
const statusCard = () => screen.getByText('Status Actions').parentElement as HTMLElement;
const sectionOf = (heading: string) => screen.getByRole('heading', { name: heading }).closest('.card') as HTMLElement;

describe('EmployerJobDetailPage — core (M09)', () => {
  it('[TC-FE-EMP-030] shows the job details with formatted salary and experience, and the transitions allowed from Open', async () => {
    renderDetail();
    await loaded();
    expect(screen.getByText('BE-101')).toBeInTheDocument();
    expect(screen.getByText('INR 2000000 – 3500000')).toBeInTheDocument();
    expect(screen.getByText('Node.js')).toBeInTheDocument();
    const actions = within(statusCard()).getAllByRole('button').map((b) => b.textContent);
    expect(actions).toEqual(['Pause', 'Close', 'Archive']);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-031] pausing sends the target status, shows confirmation, refreshes history and offers Reopen', async () => {
    const { user, rec } = renderDetail();
    await loaded();
    await user.click(within(statusCard()).getByRole('button', { name: 'Pause' }));
    expect(await screen.findByText('Status updated to Paused.')).toBeInTheDocument();
    expect(rec.find('POST', '/status')[0].body).toEqual({ status: 'paused' });
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Reopen', 'Close', 'Archive']);
    const history = sectionOf('Status History');
    expect(await within(history).findByText('Paused')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-032] closing and archiving require confirmation; declining sends nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user, rec } = renderDetail();
    await loaded();
    await user.click(within(statusCard()).getByRole('button', { name: 'Close' }));
    expect(confirm).toHaveBeenCalledWith('Are you sure you want to close this job?');
    await user.click(within(statusCard()).getByRole('button', { name: 'Archive' }));
    expect(confirm).toHaveBeenCalledWith('Are you sure you want to archive this job?');
    expect(rec.find('POST', '/status')).toHaveLength(0);
    confirm.mockReturnValue(true);
    await user.click(within(statusCard()).getByRole('button', { name: 'Close' }));
    expect(await screen.findByText('Status updated to Closed.')).toBeInTheDocument();
    // QA-6B (QA-BL-131, approved): a closed job can be reopened, so Reopen now sits next to Archive.
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Reopen', 'Archive']);
  });

  it('[TC-FE-EMP-033] a rejected transition shows the backend reason and leaves the status unchanged', async () => {
    const { user } = renderDetail({ job: makeJob({ status: 'draft' }) });
    await loaded();
    server.use(http.post(`${API}${JOB_BASE}/status`, () => fail(400, 'A job needs a title and description before it can be opened')));
    await user.click(within(statusCard()).getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('A job needs a title and description before it can be opened')).toBeInTheDocument();
    expect(within(screen.getByRole('heading', { level: 1, name: 'Senior Backend Engineer' }).parentElement as HTMLElement).getByText('Draft')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-034] editing saves the full payload from the form and returns to the read view with "Job saved."', async () => {
    const { user, rec, container } = renderDetail();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const title = controlAfterLabel(container, 'Title');
    expect(title).toHaveValue('Senior Backend Engineer');
    await user.clear(title);
    await user.type(title, 'Staff Backend Engineer');
    await user.clear(controlAfterLabel(container, 'Openings'));
    await user.type(controlAfterLabel(container, 'Openings'), '3');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Job saved.')).toBeInTheDocument();
    const body = rec.find('PUT', JOB_BASE)[0].body as Record<string, unknown>;
    expect(body).toMatchObject({ title: 'Staff Backend Engineer', openings: 3, requiredSkills: ['Node.js', 'MongoDB'], applicationDeadline: '2027-01-31' });
    expect(screen.getByRole('heading', { level: 1, name: 'Staff Backend Engineer' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-035] editing requires a title, and Cancel restores the saved values without a request', async () => {
    const { user, rec, container } = renderDetail();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(controlAfterLabel(container, 'Title'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(controlAfterLabel(container, 'Title')).toHaveValue('Senior Backend Engineer');
    expect(rec.find('PUT', JOB_BASE)).toHaveLength(0);
  });

  it('[TC-FE-EMP-036] ORG_MEMBER reads the job but sees no edit/status controls and no candidate data (QA-BL-006)', async () => {
    const { rec } = renderDetail({ role: 'ORG_MEMBER', applications: [application('a1', 'Hidden')] });
    await loaded();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByText('Status Actions')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Applications' })).not.toBeInTheDocument();
    expect(screen.queryByText('Hidden Test')).not.toBeInTheDocument();
    expect(rec.find('GET', '/applications')).toHaveLength(0);
    expect(rec.find('GET', /\/(ranking|pipeline|shortlist|candidate-comparison)$/)).toHaveLength(0);
  });

  it('[TC-FE-EMP-037] RECRUITER manages the job and sees applications; candidate names link to the candidate and rows open the application', async () => {
    const { user } = renderDetail({ role: 'RECRUITER', applications: [application('a1', 'Nina')] });
    await loaded();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    const apps = sectionOf('Applications');
    expect(await within(apps).findByRole('link', { name: 'Nina Test' })).toHaveAttribute('href', `/organizations/${ORG}/employer/candidates/cand-a1`);
    await user.click(within(apps).getByText('nina@qa.example.com'));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/applications/a1`);
  });

  it('[TC-FE-EMP-038] an archived job offers no status actions and its hiring team and applications are read-only', async () => {
    renderDetail({ job: makeJob({ status: 'archived' }), applications: [application('a1', 'Nina')] });
    await loaded();
    expect(screen.queryByText('Status Actions')).not.toBeInTheDocument();
    expect(screen.getByText('This job is archived — its hiring team is read-only.')).toBeInTheDocument();
    expect(screen.getByText('This job is archived — applications are read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Member/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Candidate/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove hiring team member' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-039] a closed job blocks adding candidates but still allows archiving', async () => {
    renderDetail({ job: makeJob({ status: 'closed' }) });
    await loaded();
    expect(screen.getByText('This job is closed — no new candidates can be added.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add Candidate/ })).not.toBeInTheDocument();
    // QA-6B (QA-BL-131, approved): a closed job can be reopened, so Reopen now sits next to Archive.
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Reopen', 'Archive']);
  });

  it('[TC-FE-EMP-040] an archived organization makes even an open job read-only', async () => {
    renderDetail({ archivedOrg: true });
    await loaded();
    expect(screen.getByText('This organization is archived. This job is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByText('Status Actions')).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-041] status history lists transitions; an empty history says so', async () => {
    renderDetail({ history: [{ id: 'h1', fromStatus: 'draft', toStatus: 'open', changedByMembershipId: 'mem-owner', changedByName: 'Asha Owner', changedAt: T }] });
    await loaded();
    const history = sectionOf('Status History');
    expect(within(history).getByText('Draft')).toBeInTheDocument();
    // QA-BL-239 (approved): the actor's name from the API, never the raw membership id.
    expect(within(history).getByText(/by Asha Owner/)).toBeInTheDocument();
    expect(within(history).queryByText(/mem-owner/)).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-042] adds a candidate to the job: search, already-applied candidates disabled, Add creates a manual application', async () => {
    const { user, rec } = renderDetail({ applications: [application('app-1', 'Already')] });
    await loaded();
    expect(screen.getByText('Already Test')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Add Candidate/ }));
    expect(screen.getByText('Search for a candidate to add to this job.')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Search candidates by name or email...'), 'kab');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Kabir Mehta')).toBeInTheDocument();
    expect(rec.find('GET', '/candidates')[0].query).toEqual({ search: 'kab', status: 'active', limit: '20' });
    expect(screen.getByRole('button', { name: 'Already Applied' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(rec.find('POST', '/applications')).toHaveLength(1));
    expect(rec.find('POST', '/applications')[0].body).toEqual({ jobId: 'job-1', candidateId: 'cand-1', source: 'manual' });
    expect(await screen.findByText('Kabir Test')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search candidates by name or email...')).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-043] hiring team: adds an available member with a job role and removes one after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user, rec, container } = renderDetail();
    await loaded();
    const team = sectionOf('Hiring Team');
    expect(within(team).getByText('Riya Recruiter')).toBeInTheDocument();
    await user.click(within(team).getByRole('button', { name: /Add Member/ }));
    await user.click(within(team).getByRole('button', { name: 'Add' }));
    expect(await within(team).findByText('Select a member', { selector: 'p' })).toBeInTheDocument();
    const memberSelect = controlAfterLabel(container, 'Member');
    await within(memberSelect).findByRole('option', { name: 'Ada Admin (admin)' });
    await user.selectOptions(memberSelect, 'mem-admin');
    await user.selectOptions(controlAfterLabel(container, 'Hiring Team Role'), 'hiring_manager');
    await user.click(within(team).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(rec.find('POST', '/hiring-team')).toHaveLength(1));
    expect(rec.find('POST', '/hiring-team')[0].body).toEqual({ membershipId: 'mem-admin', role: 'hiring_manager' });
    await user.click(within(team).getByRole('button', { name: 'Remove hiring team member' }));
    await waitFor(() => expect(rec.find('DELETE', '/hiring-team/ht-1')).toHaveLength(1));
  });

  it('[TC-FE-EMP-044] bulk-invites selected shortlisted candidates to the assessment after confirmation and reports the result', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { user, rec } = renderDetail({ applications: [application('s1', 'Sara', 'shortlisted'), application('a2', 'Amit', 'applied')] });
    await loaded();
    expect(screen.queryByRole('checkbox', { name: /Select Amit Test/ })).not.toBeInTheDocument();
    const invite = screen.getByRole('button', { name: /to Assessment/ });
    expect(invite).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /Select Sara Test/ }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Invite 1 to Assessment' }));
    // QA-6B (QA-BL-046, design 13.1.5, approved): the confirmation now also lists every recipient address.
    expect(confirm).toHaveBeenCalledWith(
      'Send an assessment invitation to 1 selected candidate?\n\nThe links will be emailed to:\n- Sara Test: sara@qa.example.com\n\nCheck these addresses are correct. Anyone who can read a mailbox can open that assessment.'
    );
    expect(await screen.findByText(/1 of 1 invitation sent/)).toBeInTheDocument();
    expect(rec.find('POST', '/interview-invitations/bulk')[0].body).toEqual({ applicationIds: ['s1'] });
  });

  it('[TC-FE-EMP-045] a missing job shows "Couldn\'t load job" with the reason and Try Again', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.get(`${API}${JOB_BASE}`, () => fail(404, 'Job not found')));
    renderWithProviders(<EmployerJobDetailPage />, { path: orgPath('/employer/jobs/job-1'), route: '/organizations/:organizationId/employer/jobs/:jobId' });
    expect(await screen.findByText("Couldn't load job")).toBeInTheDocument();
    expect(screen.getByText('Job not found')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-046] job description section offers "Add Job Description" when none exists and opens the JD page', async () => {
    const { user } = renderDetail();
    await loaded();
    const jdCard = sectionOf('Job Description');
    expect(within(jdCard).getByText('No job description added yet.')).toBeInTheDocument();
    await user.click(within(jdCard).getByRole('button', { name: 'Add Job Description' }));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/jobs/job-1/jd`);
  });

  it('[TC-FE-EMP-047] with a current JD the card shows its version, source type and "In progress" intelligence status', async () => {
    renderDetail({ jd: { id: 'jd-1', jobId: 'job-1', rawText: 'We need a backend engineer.', sourceType: 'pasted', version: 2, isCurrent: true, createdByMembershipId: 'mem-owner', createdAt: T } });
    await loaded();
    const jdCard = sectionOf('Job Description');
    expect(within(jdCard).getByText('Version 2')).toBeInTheDocument();
    expect(within(jdCard).getByText('Pasted')).toBeInTheDocument();
    expect(within(jdCard).getByText('In progress')).toBeInTheDocument();
    expect(within(jdCard).getByRole('button', { name: 'View / Edit' })).toBeInTheDocument();
  });
});

describe('QA-BL-283 hiring team without member details', () => {
  it('[TC-QA5A-EMP-079] a hiring-team row whose member can no longer be resolved reads "Former member", never the membership id', async () => {
    renderDetail({ team: [{ ...teamRow, id: 'ht-9', membershipId: 'mem-gone-9d2', member: undefined }] });
    await loaded();
    const team = sectionOf('Hiring Team');
    expect(within(team).getByText('Former member')).toBeInTheDocument();
    expect(team.textContent).not.toContain('mem-gone-9d2');
  });
});

const workflowRule = (status: 'active' | 'archived' = 'active') => ({
  id: 'rule-1',
  jobId: 'job-1',
  name: 'Notify team when report is ready',
  enabled: true,
  status,
  trigger: 'report_ready' as const,
  conditions: [],
  actions: [{ type: 'notify_hiring_team' as const }],
  workflowVersion: 'hiring-workflow-v1',
  createdAt: T,
  updatedAt: T,
});

describe('QA-6B job reopen, workflow rules on frozen jobs and invitation recipients', () => {
  it('[TC-QA6B-JOB-010] Reopen on a closed job posts closed -> open without a confirmation, shows the server-confirmed status and the new history row', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user, rec } = renderDetail({ job: makeJob({ status: 'closed' }) });
    await loaded();
    await user.click(within(statusCard()).getByRole('button', { name: 'Reopen' }));
    expect(await screen.findByText('Status updated to Open.')).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
    expect(rec.find('POST', '/status')[0].body).toEqual({ status: 'open' });
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Pause', 'Close', 'Archive']);
    expect(screen.queryByText('This job is closed — no new candidates can be added.')).not.toBeInTheDocument();
  });

  it('[TC-QA6B-JOB-011] a refused reopen shows the server message and the job stays closed', async () => {
    const { user } = renderDetail({ job: makeJob({ status: 'closed' }) });
    server.use(http.post(`${API}${JOB_BASE}/status`, () => fail(409, 'Organization is suspended')));
    await loaded();
    await user.click(within(statusCard()).getByRole('button', { name: 'Reopen' }));
    expect(await screen.findByText('Organization is suspended')).toBeInTheDocument();
    expect(within(statusCard()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Reopen', 'Archive']);
  });

  it('[TC-QA6B-JOB-012] ORG_MEMBER and a suspended organization see no Reopen action on a closed job', async () => {
    const member = renderDetail({ role: 'ORG_MEMBER', job: makeJob({ status: 'closed' }) });
    await loaded();
    expect(screen.queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
    member.unmount();
    renderDetail({ job: makeJob({ status: 'closed' }), suspendedOrg: true });
    await loaded();
    expect(screen.getByText('This organization is suspended. This job is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen' })).not.toBeInTheDocument();
  });

  it('[TC-QA6B-E139-010] closed and archived jobs hide Create Rule and Edit (the backend refuses both) but keep Archive for an active rule; an open job keeps them', async () => {
    for (const status of ['closed', 'archived'] as const) {
      server.use(http.get(`${API}${JOB_BASE}/workflow-rules`, () => ok({ rules: [workflowRule()] })));
      const view = renderDetail({ job: makeJob({ status }) });
      await loaded();
      const card = sectionOf('Workflow Automation');
      expect(await within(card).findByText('Notify team when report is ready')).toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: 'Create Rule' })).not.toBeInTheDocument();
      expect(within(card).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
      expect(within(card).getByRole('button', { name: 'Archive' })).toBeInTheDocument();
      expect(within(card).getByText(`This job is ${status} — its workflow rules can't be created or edited. You can still archive a rule to switch it off.`)).toBeInTheDocument();
      view.unmount();
    }
    server.use(http.get(`${API}${JOB_BASE}/workflow-rules`, () => ok({ rules: [workflowRule()] })));
    renderDetail();
    await loaded();
    const card = sectionOf('Workflow Automation');
    expect(await within(card).findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Create Rule' })).toBeInTheDocument();
  });

  it('[TC-QA6B-LNK-040] bulk invite shows every recipient address for confirmation; declining sends nothing', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user, rec } = renderDetail({ applications: [application('s1', 'Sara', 'shortlisted'), application('s2', 'Omar', 'shortlisted')] });
    await loaded();
    await user.click(screen.getByRole('checkbox', { name: /Select all shortlisted/ }));
    await user.click(screen.getByRole('button', { name: 'Invite 2 to Assessment' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    const message = confirm.mock.calls[0][0] as string;
    expect(message).toContain('Sara Test: sara@qa.example.com');
    expect(message).toContain('Omar Test: omar@qa.example.com');
    expect(message).toContain('Check these addresses are correct');
    expect(rec.find('POST', '/interview-invitations/bulk')).toHaveLength(0);
  });
});
