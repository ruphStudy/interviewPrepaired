import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import EmployerCandidateDetailPage from '../../pages/employer/EmployerCandidateDetailPage';
import type { CandidateResume, EmployerCandidate, EmployerCandidateStatus, EmployerJobApplication } from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { ORG, controlAfterLabel, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';
import { makeCandidate } from './fixtures';

const T = '2026-12-01T10:00:00.000Z';
const BASE = `/organizations/${ORG}/candidates/cand-1`;

const resume = (version: number, isCurrent = true): CandidateResume => ({
  id: `res-${version}`,
  candidateId: 'cand-1',
  version,
  isCurrent,
  originalFileName: `kabir-cv-v${version}.pdf`,
  mimeType: 'application/pdf',
  fileSize: 245760,
  fileExtension: '.pdf',
  sourceType: 'upload' as CandidateResume['sourceType'],
  uploadedByMembershipId: 'mem-owner',
  createdAt: T,
});

const jobApplication: EmployerJobApplication = {
  id: 'app-1',
  organizationId: ORG,
  jobId: 'job-1',
  candidateId: 'cand-1',
  job: { id: 'job-1', title: 'Senior Backend Engineer', jobCode: 'BE-101', status: 'open' },
  candidate: { id: 'cand-1', firstName: 'Kabir', lastName: 'Mehta', email: 'kabir@qa.example.com', status: 'active' },
  status: 'screening',
  source: 'manual',
  appliedAt: T,
  createdByMembershipId: 'mem-owner',
  createdAt: T,
  updatedAt: T,
};

interface Opts {
  role?: RoleCode;
  candidate?: EmployerCandidate;
  resumes?: CandidateResume[];
  archivedOrg?: boolean;
}

function renderCandidate({ role = 'COMPANY_OWNER', candidate = makeCandidate(), resumes = [], archivedOrg = false }: Opts = {}) {
  SESSIONS[role]();
  if (archivedOrg) actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
  const rec = recorder();
  let current = candidate;
  let list = resumes;
  server.use(
    http.get(`${API}${BASE}`, async ({ request }) => {
      await rec.record(request);
      return ok({ candidate: current });
    }),
    http.put(`${API}${BASE}`, async ({ request }) => {
      const c = await rec.record(request);
      current = { ...current, ...(c.body as Partial<EmployerCandidate>) };
      return ok({ candidate: current });
    }),
    http.post(`${API}${BASE}/status`, async ({ request }) => {
      const c = await rec.record(request);
      current = { ...current, status: (c.body as { status: EmployerCandidateStatus }).status };
      return ok({ candidate: current });
    }),
    http.delete(`${API}${BASE}/privacy`, async ({ request }) => {
      await rec.record(request);
      current = { ...current, firstName: 'Deleted', lastName: 'Candidate', email: 'deleted-cand-1@anonymized.invalid', phone: undefined };
      return ok({ candidate: current });
    }),
    http.get(`${API}${BASE}/resumes`, async ({ request }) => {
      await rec.record(request);
      return ok({ current: list.find((r) => r.isCurrent) ?? null, history: list });
    }),
    http.post(`${API}${BASE}/resumes`, async ({ request }) => {
      await rec.record(request);
      const next = resume(list.length + 1);
      list = [next, ...list.map((r) => ({ ...r, isCurrent: false }))];
      return ok({ resume: next }, 201);
    }),
    http.get(`${API}${BASE}/resumes/analysis`, () => ok({ analysis: null })),
    http.get(`${API}${BASE}/resumes/:resumeId/file`, () => new HttpResponse(new Blob(['%PDF-1.4 fake']), { headers: { 'Content-Type': 'application/pdf' } })),
    http.get(`${API}/organizations/${ORG}/applications`, async ({ request }) => {
      await rec.record(request);
      return ok({ applications: [jobApplication], pagination: pagination(1) });
    }),
    http.get(`${API}${BASE}/source-attributions`, () => ok({ attributions: [] }))
  );
  const view = renderWithProviders(<EmployerCandidateDetailPage />, {
    path: orgPath('/employer/candidates/cand-1'),
    route: '/organizations/:organizationId/employer/candidates/:candidateId',
  });
  return { ...view, rec };
}

const loaded = async (name = 'Kabir Mehta') => {
  await screen.findByRole('heading', { level: 1, name });
  await settle();
};
const statusActions = () => within(screen.getByText('Status Actions').parentElement as HTMLElement).getAllByRole('button').map((b) => b.textContent);
const resumeCard = () => screen.getByRole('heading', { name: 'Resume' }).closest('.card') as HTMLElement;
const fileInput = () => resumeCard().querySelector('input[type="file"]') as HTMLInputElement;
/** Hands the page a file the way a picker or drag-and-drop would, without the `accept` filter. */
const chooseFile = (file: File) => {
  const input = fileInput();
  const files = Object.assign([file], { item: (i: number) => (i === 0 ? file : null) });
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  fireEvent.change(input);
};

describe('EmployerCandidateDetailPage — core (M10)', () => {
  it('[TC-FE-EMP-090] shows the candidate with status, headline and the transitions allowed from Active', async () => {
    renderCandidate();
    await loaded();
    expect(screen.getByText('Backend engineer', { selector: 'p' })).toBeInTheDocument();
    expect(statusActions()).toEqual(['Deactivate', 'Archive']);
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete Candidate Data/ })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-091] deactivating sends the status and the actions switch to Activate/Archive', async () => {
    const { user, rec } = renderCandidate();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByText('Status updated to Inactive.')).toBeInTheDocument();
    expect(rec.find('POST', '/status')[0].body).toEqual({ status: 'inactive' });
    expect(statusActions()).toEqual(['Activate', 'Archive']);
  });

  it('[TC-FE-EMP-092] archiving asks for confirmation; once archived the candidate is read-only and can only be restored', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { user, rec } = renderCandidate();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(confirm).toHaveBeenCalledWith('Are you sure you want to archive this candidate?');
    expect(rec.find('POST', '/status')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('This candidate is archived and read-only. Restore to active to make edits.')).toBeInTheDocument();
    expect(statusActions()).toEqual(['Restore to Active']);
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(resumeCard()).getByText('This candidate is archived — resume upload is disabled.')).toBeInTheDocument();
    expect(fileInput()).toBeNull();
  });

  it('[TC-FE-EMP-093] a rejected status change shows the backend reason', async () => {
    const { user } = renderCandidate();
    await loaded();
    server.use(http.post(`${API}${BASE}/status`, () => fail(409, 'Candidate has an active interview and cannot be deactivated')));
    await user.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByText('Candidate has an active interview and cannot be deactivated')).toBeInTheDocument();
    expect(statusActions()).toEqual(['Deactivate', 'Archive']);
  });

  it('[TC-FE-EMP-094] editing validates names and email, then saves the payload and shows "Candidate saved."', async () => {
    const { user, rec, container } = renderCandidate();
    await loaded();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(controlAfterLabel(container, 'Last Name'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('First name and last name are required')).toBeInTheDocument();
    await user.type(controlAfterLabel(container, 'Last Name'), 'Kapoor');
    await user.clear(controlAfterLabel(container, 'Email'));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Email is required')).toBeInTheDocument();
    expect(rec.find('PUT', BASE)).toHaveLength(0);
    await user.type(controlAfterLabel(container, 'Email'), 'kabir.k@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Candidate saved.')).toBeInTheDocument();
    expect(rec.find('PUT', BASE)[0].body).toMatchObject({ firstName: 'Kabir', lastName: 'Kapoor', email: 'kabir.k@qa.example.com', source: 'referral' });
    expect(screen.getByRole('heading', { level: 1, name: 'Kabir Kapoor' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-095] resume upload rejects unsupported types and files over 5 MB before any request', async () => {
    const { rec } = renderCandidate();
    await loaded();
    expect(fileInput()).toHaveAttribute('accept', '.pdf,.docx,.doc,.txt');
    const upload = within(resumeCard()).getByRole('button', { name: 'Upload Resume' });
    expect(upload).toBeDisabled();
    // The OS picker honours `accept`, but drag-and-drop / "All files" can still hand the page any file.
    const exe = new File(['MZ'], 'cv.exe', { type: 'application/octet-stream' });
    chooseFile(exe);
    expect(await within(resumeCard()).findByText('Unsupported file type. Supported formats: .pdf, .docx, .doc, .txt')).toBeInTheDocument();
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'cv.pdf', { type: 'application/pdf' });
    chooseFile(big);
    expect(await within(resumeCard()).findByText('File exceeds the maximum size of 5MB')).toBeInTheDocument();
    expect(upload).toBeDisabled();
    expect(rec.find('POST', '/resumes')).toHaveLength(0);
  });

  it('[TC-FE-EMP-096] a valid file at exactly 5 MB is accepted; uploading shows success and the new current version', async () => {
    const { user, rec } = renderCandidate({ resumes: [resume(1)] });
    await loaded();
    expect(within(resumeCard()).getAllByText('kabir-cv-v1.pdf').length).toBeGreaterThan(0);
    const exact = new File([new Uint8Array(5 * 1024 * 1024)], 'Kabir CV.PDF', { type: 'application/pdf' });
    chooseFile(exact);
    const upload = within(resumeCard()).getByRole('button', { name: 'Upload New Version' });
    expect(upload).toBeEnabled();
    await user.click(upload);
    expect(await within(resumeCard()).findByText('Resume uploaded successfully.')).toBeInTheDocument();
    expect(rec.find('POST', '/resumes')).toHaveLength(1);
    expect((await within(resumeCard()).findAllByText('v2')).length).toBeGreaterThan(0);
    expect(within(resumeCard()).getAllByText('kabir-cv-v2.pdf').length).toBeGreaterThan(0);
  });

  it('[TC-FE-EMP-097] View / Download fetches the file with the session token and saves it under its original name', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { user } = renderCandidate({ resumes: [resume(1)] });
    await loaded();
    await user.click(within(resumeCard()).getByRole('button', { name: /View \/ Download/ }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect((click.mock.instances[0] as unknown as HTMLAnchorElement).download).toBe('kabir-cv-v1.pdf');
  });

  it('[TC-FE-EMP-098] privacy deletion needs explicit confirmation, then anonymizes the profile', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { user, rec } = renderCandidate();
    await loaded();
    await user.click(screen.getByRole('button', { name: /Delete Candidate Data/ }));
    expect(confirm.mock.calls[0][0]).toMatch(/This cannot be undone\./);
    expect(rec.find('DELETE', '/privacy')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: /Delete Candidate Data/ }));
    expect(await screen.findByText('Candidate data anonymized successfully.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Deleted Candidate' })).toBeInTheDocument();
  });

  it('[TC-FE-EMP-099] ORG_MEMBER (no candidates:view) gets "No access" and the candidate is never requested', async () => {
    const { rec } = renderCandidate({ role: 'ORG_MEMBER' });
    expect(await screen.findByText(/You don't have permission to view/)).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-100] RECRUITER manages the candidate (edit, status, upload) like the owner', async () => {
    renderCandidate({ role: 'RECRUITER' });
    await loaded();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(statusActions()).toEqual(['Deactivate', 'Archive']);
    expect(fileInput()).not.toBeNull();
  });

  it('[TC-FE-EMP-101] an archived organization makes the candidate read-only: no edit, status, privacy or upload controls', async () => {
    renderCandidate({ archivedOrg: true });
    await loaded();
    expect(screen.getByText('This organization is archived. This candidate is read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByText('Status Actions')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete Candidate Data/ })).not.toBeInTheDocument();
    expect(within(resumeCard()).getByText('This organization is archived — resume upload is disabled.')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-102] lists the candidate\'s job applications (filtered by candidateId) with links to the job', async () => {
    const { rec } = renderCandidate();
    await loaded();
    const link = await screen.findByRole('link', { name: 'Senior Backend Engineer' });
    expect(link).toHaveAttribute('href', `/organizations/${ORG}/employer/jobs/job-1`);
    expect(rec.find('GET', '/applications')[0].query).toMatchObject({ candidateId: 'cand-1', page: '1' });
  });

  it('[TC-FE-EMP-103] a missing candidate shows "Couldn\'t load candidate" with the reason', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.get(`${API}${BASE}`, () => fail(404, 'Candidate not found')));
    renderWithProviders(<EmployerCandidateDetailPage />, { path: orgPath('/employer/candidates/cand-1'), route: '/organizations/:organizationId/employer/candidates/:candidateId' });
    expect(await screen.findByText("Couldn't load candidate")).toBeInTheDocument();
    expect(screen.getByText('Candidate not found')).toBeInTheDocument();
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/candidates/cand-1`);
  });
});

describe('QA-BL-283 source attributions name who recorded them', () => {
  it('[TC-QA5A-EMP-078] each attribution reads "recorded by <name>" ("Former member" without a name), never the membership id', async () => {
    renderCandidate();
    server.use(
      http.get(`${API}${BASE}/source-attributions`, () =>
        ok({
          attributions: [
            { id: 'sa-2', candidateId: 'cand-1', source: 'agency', agencyName: 'QA Agency', recordedByMembershipId: 'mem-rec-11', recordedByName: 'Asha Recruiter', createdAt: '2026-12-02T10:00:00.000Z' },
            { id: 'sa-1', candidateId: 'cand-1', source: 'referral', recordedByMembershipId: 'mem-gone-22', createdAt: '2026-12-01T10:00:00.000Z' },
          ],
        })
      )
    );
    expect(await screen.findByText(/recorded by Asha Recruiter/)).toBeInTheDocument();
    expect(screen.getByText(/recorded by Former member/)).toBeInTheDocument();
    await settle();
    expect(document.body.textContent).not.toMatch(/mem-rec-11|mem-gone-22|by membership/);
  });
});
