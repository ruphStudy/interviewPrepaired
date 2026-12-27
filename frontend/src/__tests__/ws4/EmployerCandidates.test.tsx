import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import EmployerCandidatesPage from '../../pages/employer/EmployerCandidatesPage';
import EmployerCandidateFormPage from '../../pages/employer/EmployerCandidateFormPage';
import { EMPTY_CANDIDATE_FORM, candidateFormToPayload, candidateToFormState, parseTagsText } from '../../pages/employer/candidateFormUtils';
import type { EmployerCandidate, EmployerPeopleImportCommitResult, EmployerPeopleImportPreviewResult } from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server, type RoleCode } from '../../test/fakeBackend';
import { INST, ORG, controlAfterLabel, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';
import { makeCandidate } from './fixtures';

const CANDIDATES: EmployerCandidate[] = [
  makeCandidate(),
  makeCandidate({ id: 'cand-2', firstName: 'Lata', lastName: 'Iyer', email: 'lata@qa.example.com', phone: undefined, headline: undefined, currentCompany: undefined, currentTitle: undefined, location: undefined, totalExperienceYears: undefined, source: 'import', status: 'inactive' }),
];

interface ListOpts {
  role?: RoleCode;
  candidates?: EmployerCandidate[];
  total?: number;
  orgId?: string;
  archived?: boolean;
}

function renderList({ role = 'COMPANY_OWNER', candidates = CANDIDATES, total, orgId = ORG, archived = false }: ListOpts = {}) {
  SESSIONS[role]();
  if (archived) actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/${orgId}/candidates`, async ({ request }) => {
      await rec.record(request);
      return ok({ candidates, pagination: pagination(total ?? candidates.length) });
    })
  );
  const view = renderWithProviders(<EmployerCandidatesPage />, { path: orgPath('/employer/candidates', orgId), route: '/organizations/:organizationId/employer/candidates' });
  return { ...view, rec };
}

const listReady = async () => {
  await screen.findByRole('table');
  await settle();
};
const rowFor = (name: string) => screen.getByRole('row', { name: `Open ${name}` });

describe('EmployerCandidatesPage — list (M10)', () => {
  it('[TC-FE-EMP-060] folds role, location/experience and source into their related cells (UI-7)', async () => {
    renderList();
    await listReady();
    const row = rowFor('Kabir Mehta');
    const cells = within(row).getAllByRole('cell');
    expect(cells).toHaveLength(5);
    expect(cells[0]).toHaveTextContent('Kabir Mehta');
    expect(cells[0]).toHaveTextContent('Backend engineer');
    expect(cells[1]).toHaveTextContent('+91 98888 77777');
    expect(cells[2]).toHaveTextContent('SDE II at Globex');
    expect(cells[2]).toHaveTextContent('Bengaluru · 5 yrs');
    expect(cells[3]).toHaveTextContent('Active');
    expect(cells[3]).toHaveTextContent('Referral');
    const sparse = within(rowFor('Lata Iyer')).getAllByRole('cell');
    expect(sparse[2].textContent).toBe('—');
    expect(sparse[3]).toHaveTextContent('Inactive');
    expect(sparse[3]).toHaveTextContent('Import');
  });

  it('[TC-FE-EMP-061] rows are keyboard-reachable and open the candidate with Enter (UI-7 regression); clicking also opens it', async () => {
    const { user } = renderList();
    await listReady();
    const row = rowFor('Kabir Mehta');
    expect(row).toHaveAttribute('tabindex', '0');
    row.focus();
    expect(row).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/candidates/cand-1`);
  });

  it('[TC-FE-EMP-062] other keys do not open a row; a mouse click opens the second candidate', async () => {
    const { user } = renderList();
    await listReady();
    fireEvent.keyDown(rowFor('Kabir Mehta'), { key: ' ' });
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/candidates`);
    await user.click(rowFor('Lata Iyer'));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/candidates/cand-2`);
  });

  it('[TC-FE-EMP-063] search, status and source filters are sent and reset paging', async () => {
    const { user, rec } = renderList({ total: 41 });
    await listReady();
    expect(screen.getByText('Page 1 of 3 · 41 total')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(rec.calls.at(-1)?.query.page).toBe('2'));
    await user.type(screen.getByPlaceholderText(/Search name, email/), 'k');
    const [status, source] = screen.getAllByRole('combobox');
    await user.selectOptions(status, 'archived');
    await user.selectOptions(source, 'agency');
    await waitFor(() => expect(rec.calls.at(-1)?.query).toEqual({ page: '1', limit: '20', status: 'archived', source: 'agency', search: 'k' }));
  });

  it('[TC-FE-EMP-064] ORG_MEMBER (no candidates:view) gets "No access" and candidate data is never requested (QA-BL-006)', async () => {
    const { rec } = renderList({ role: 'ORG_MEMBER' });
    expect(await screen.findByText("You don't have permission to view candidates.")).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-065] RECRUITER can view and manage candidates (Import and New Candidate)', async () => {
    const { user } = renderList({ role: 'RECRUITER' });
    await listReady();
    expect(screen.getByRole('button', { name: /Import File/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /New Candidate/ }));
    expect(currentLocation()).toBe(`/organizations/${ORG}/employer/candidates/new`);
  });

  it('[TC-FE-EMP-066] an archived company keeps candidates viewable but hides import and creation', async () => {
    renderList({ archived: true });
    await listReady();
    expect(screen.getByText(/Candidates remain viewable, but creating or managing candidates is disabled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Import File/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Candidate/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-067] an institute organization gets "Not available" instead of the candidate list', async () => {
    renderList({ role: 'INSTITUTE_OWNER', orgId: INST });
    expect(await screen.findByText('Candidates are only available for company organizations.')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-068] the empty state invites a manager to add the first candidate', async () => {
    renderList({ candidates: [] });
    expect(await screen.findByText('No candidates yet')).toBeInTheDocument();
    expect(screen.getByText('Add your first candidate to get started.')).toBeInTheDocument();
    expect(screen.queryByText(/Page 1 of/)).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-069] a failed load shows the reason and Try Again recovers', async () => {
    SESSIONS.COMPANY_OWNER();
    let healthy = false;
    server.use(http.get(`${API}/organizations/${ORG}/candidates`, () => (healthy ? ok({ candidates: CANDIDATES, pagination: pagination(2) }) : fail(503, 'Candidate store unavailable'))));
    const { user } = renderWithProviders(<EmployerCandidatesPage />, { path: orgPath('/employer/candidates'), route: '/organizations/:organizationId/employer/candidates' });
    expect(await screen.findByText('Candidate store unavailable')).toBeInTheDocument();
    await settle();
    healthy = true;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('row', { name: 'Open Kabir Mehta' })).toBeInTheDocument();
  });
});

const PREVIEW: EmployerPeopleImportPreviewResult = {
  totalRows: 4,
  validRows: 2,
  invalidRows: 1,
  newUsers: 1,
  existingUsers: 1,
  duplicateRows: 1,
  userTypeCounts: { RECRUITER: 1, CANDIDATE: 3 },
  rows: [
    { index: 1, name: 'Nia New', email: 'nia@qa.example.com', userType: 'CANDIDATE', status: 'valid_new_user' },
    { index: 2, name: 'Eli Existing', email: 'eli@qa.example.com', userType: 'RECRUITER', status: 'valid_existing_user' },
    { index: 3, name: 'Dup Row', email: 'nia@qa.example.com', userType: 'CANDIDATE', status: 'duplicate_in_file', reason: 'Email repeated on row 1' },
    { index: 4, name: 'Bad Row', email: 'not-an-email', status: 'invalid', reason: 'Invalid email' },
  ],
};
const COMMIT: EmployerPeopleImportCommitResult = {
  total: 4, created: 1, linkedExisting: 1, alreadyExisted: 0, invited: 1, conflict: 1, failed: 1,
  results: [],
};

function openImport(preview: EmployerPeopleImportPreviewResult = PREVIEW) {
  const view = renderList();
  const rec = view.rec;
  server.use(
    http.post(`${API}/organizations/${ORG}/employer-people/import/preview`, async ({ request }) => {
      await rec.record(request);
      return ok(preview);
    }),
    http.post(`${API}/organizations/${ORG}/employer-people/import/commit`, async ({ request }) => {
      await rec.record(request);
      return ok(COMMIT);
    })
  );
  return view;
}
const csv = (name = 'people.csv') => new File(['name,email,userType\nNia New,nia@qa.example.com,CANDIDATE\n'], name, { type: 'text/csv' });
const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;

describe('EmployerCandidatesPage — people import (M10)', () => {
  it('[TC-FE-EMP-070] Preview stays disabled until a CSV/XLSX file is chosen; the picker accepts only .csv and .xlsx', async () => {
    const { user } = openImport();
    await listReady();
    await user.click(screen.getByRole('button', { name: /Import File/ }));
    expect(screen.getByRole('heading', { name: 'Import Recruiters & Candidates' })).toBeInTheDocument();
    expect(fileInput()).toHaveAttribute('accept', '.csv,.xlsx');
    expect(screen.getByRole('button', { name: 'Preview' })).toBeDisabled();
    await user.upload(fileInput(), csv());
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();
  });

  it('[TC-FE-EMP-071] preview shows totals, per-type counts and each row status with its reason; Confirm counts valid rows', async () => {
    const { user, rec } = openImport();
    await listReady();
    await user.click(screen.getByRole('button', { name: /Import File/ }));
    await user.upload(fileInput(), csv());
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('button', { name: 'Confirm Import (2 rows)' })).toBeEnabled();
    const tile = (label: string) => screen.getByText(label, { selector: 'div' }).previousElementSibling?.textContent;
    expect(tile('Total')).toBe('4');
    expect(tile('Duplicates')).toBe('1');
    expect(tile('Recruiters')).toBe('1');
    expect(tile('Candidates')).toBe('3');
    expect(screen.getByText('New account')).toBeInTheDocument();
    expect(screen.getByText('Existing account')).toBeInTheDocument();
    expect(screen.getByText('Duplicate in file')).toHaveAttribute('title', 'Email repeated on row 1');
    expect(screen.getByText('Invalid', { selector: 'span' })).toHaveAttribute('title', 'Invalid email');
    expect(rec.find('POST', '/import/preview')).toHaveLength(1);
    expect(rec.find('POST', '/import/commit')).toHaveLength(0);
  });

  it('[TC-FE-EMP-072] confirming the import shows the outcome counts with the conflict/failure note and refreshes the list', async () => {
    const { user, rec } = openImport();
    await listReady();
    const listCallsBefore = rec.find('GET', '/candidates').length;
    await user.click(screen.getByRole('button', { name: /Import File/ }));
    await user.upload(fileInput(), csv());
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm Import (2 rows)' }));
    expect(await screen.findByText(/Failed\/conflicting rows were not imported/)).toBeInTheDocument();
    expect(screen.getByText('Linked', { selector: 'div' }).previousElementSibling?.textContent).toBe('1');
    expect(screen.getByText('Conflicts', { selector: 'div' }).previousElementSibling?.textContent).toBe('1');
    await waitFor(() => expect(rec.find('GET', '/candidates').length).toBe(listCallsBefore + 1));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('heading', { name: 'Import Recruiters & Candidates' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-073] a preview with no valid rows cannot be confirmed (boundary: 0 valid)', async () => {
    const { user } = openImport({ ...PREVIEW, validRows: 0, rows: [PREVIEW.rows[3]], totalRows: 1, newUsers: 0, existingUsers: 0, duplicateRows: 0, invalidRows: 1, userTypeCounts: {} });
    await listReady();
    await user.click(screen.getByRole('button', { name: /Import File/ }));
    await user.upload(fileInput(), csv());
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('button', { name: 'Confirm Import (0 rows)' })).toBeDisabled();
  });

  it('[TC-FE-EMP-074] a rejected file shows the backend error, and choosing another file clears the old preview', async () => {
    const { user } = openImport();
    await listReady();
    await user.click(screen.getByRole('button', { name: /Import File/ }));
    await user.upload(fileInput(), csv());
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('button', { name: 'Confirm Import (2 rows)' });
    await user.upload(fileInput(), csv('people-v2.csv'));
    expect(screen.queryByRole('button', { name: /Confirm Import/ })).not.toBeInTheDocument();
    server.use(http.post(`${API}/organizations/${ORG}/employer-people/import/preview`, () => fail(400, 'A file may contain at most 200 rows')));
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText('A file may contain at most 200 rows')).toBeInTheDocument();
  });

  it('[TC-FE-EMP-075] Download Template fetches the CSV template as a blob and triggers a download; a failure is shown', async () => {
    const { user } = openImport();
    let templateCalls = 0;
    server.use(
      http.get(`${API}/organizations/${ORG}/employer-people/import/template`, () => {
        templateCalls += 1;
        return templateCalls === 1 ? new HttpResponse('name,email,userType\n', { headers: { 'Content-Type': 'text/csv' } }) : fail(500, 'Template unavailable');
      })
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await listReady();
    await user.click(screen.getByRole('button', { name: /Import File/ }));
    await user.click(screen.getByRole('button', { name: /Download Template/ }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const anchor = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe('employer-people-import-template.csv');
    await user.click(screen.getByRole('button', { name: /Download Template/ }));
    // The blob error body is not parsed, so the generic client message is shown.
    expect(await screen.findByText('An error occurred')).toBeInTheDocument();
  });
});

function renderCandidateForm(role: RoleCode = 'COMPANY_OWNER') {
  SESSIONS[role]();
  const rec = recorder();
  server.use(
    http.post(`${API}/organizations/${ORG}/candidates`, async ({ request }) => {
      await rec.record(request);
      return ok({ candidate: makeCandidate({ id: 'cand-new' }) }, 201);
    })
  );
  const view = renderWithProviders(<EmployerCandidateFormPage />, { path: orgPath('/employer/candidates/new'), route: '/organizations/:organizationId/employer/candidates/new' });
  return { ...view, rec };
}

describe('EmployerCandidateFormPage (M10)', () => {
  it('[TC-FE-EMP-080] first and last name are required, then email; nothing is sent until both checks pass', async () => {
    const { user, rec, container } = renderCandidateForm();
    await screen.findByRole('heading', { name: 'New Candidate' });
    await user.type(controlAfterLabel(container, 'First Name'), 'Kabir');
    await user.click(screen.getByRole('button', { name: 'Create Candidate' }));
    expect(await screen.findByText('First name and last name are required')).toBeInTheDocument();
    await user.type(controlAfterLabel(container, 'Last Name'), '  ');
    await user.click(screen.getByRole('button', { name: 'Create Candidate' }));
    expect(screen.getByText('First name and last name are required')).toBeInTheDocument();
    await user.type(controlAfterLabel(container, 'Last Name'), 'Mehta');
    await user.click(screen.getByRole('button', { name: 'Create Candidate' }));
    expect(await screen.findByText('Email is required')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  it('[TC-FE-EMP-081] creates a candidate with trimmed text, numeric fields, source and tags, then opens the profile', async () => {
    const { user, rec, container } = renderCandidateForm();
    await screen.findByRole('heading', { name: 'New Candidate' });
    const f = (label: string) => controlAfterLabel(container, label);
    await user.type(f('First Name'), ' Kabir ');
    await user.type(f('Last Name'), 'Mehta');
    await user.type(f('Email'), 'kabir@qa.example.com');
    await user.type(f('Total Experience (years)'), '0');
    await user.selectOptions(f('Source'), 'agency');
    await user.type(f('Notice Period (days)'), '30');
    await user.type(f('Tags (comma or newline separated, optional)'), 'node, react{enter}  ,aws');
    await user.click(screen.getByRole('button', { name: 'Create Candidate' }));
    await waitFor(() => expect(currentLocation()).toBe(`/organizations/${ORG}/employer/candidates/cand-new`));
    expect(rec.calls[0].body).toEqual({
      firstName: 'Kabir',
      lastName: 'Mehta',
      email: 'kabir@qa.example.com',
      totalExperienceYears: 0,
      noticePeriodDays: 30,
      source: 'agency',
      tags: ['node', 'react', 'aws'],
    });
  });

  it('[TC-FE-EMP-082] a duplicate email rejected by the backend is shown and the form stays open', async () => {
    SESSIONS.COMPANY_OWNER();
    server.use(http.post(`${API}/organizations/${ORG}/candidates`, () => fail(409, 'A candidate with this email already exists')));
    const { user, container } = renderWithProviders(<EmployerCandidateFormPage />, { path: orgPath('/employer/candidates/new'), route: '/organizations/:organizationId/employer/candidates/new' });
    await screen.findByRole('heading', { name: 'New Candidate' });
    await user.type(controlAfterLabel(container, 'First Name'), 'Kabir');
    await user.type(controlAfterLabel(container, 'Last Name'), 'Mehta');
    await user.type(controlAfterLabel(container, 'Email'), 'kabir@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Create Candidate' }));
    expect(await screen.findByText('A candidate with this email already exists')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Candidate' })).toBeEnabled();
  });

  it('[TC-FE-EMP-083] ORG_MEMBER (no interviews:manage) cannot open the candidate create form', async () => {
    renderCandidateForm('ORG_MEMBER');
    expect(await screen.findByText("You don't have permission to create candidates.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create Candidate' })).not.toBeInTheDocument();
  });

  it('[TC-FE-EMP-084] an archived company shows "creating candidates is disabled"', async () => {
    SESSIONS.COMPANY_OWNER();
    actAsOrganization({ ...COMPANY, status: 'archived' }, 'owner');
    renderWithProviders(<EmployerCandidateFormPage />, { path: orgPath('/employer/candidates/new'), route: '/organizations/:organizationId/employer/candidates/new' });
    expect(await screen.findByText('This organization is archived — creating candidates is disabled.')).toBeInTheDocument();
  });
});

describe('candidateFormUtils (M10)', () => {
  it('[TC-FE-EMP-085] parseTagsText splits on commas/newlines and drops blanks; tags round-trip as a comma list', () => {
    expect(parseTagsText('a,\r\nb ,, c\n')).toEqual(['a', 'b', 'c']);
    expect(candidateToFormState(makeCandidate({ tags: ['x', 'y'] })).tagsText).toBe('x, y');
    expect(candidateToFormState(makeCandidate({ tags: [] })).tagsText).toBe('');
  });

  it('[TC-FE-EMP-086] candidateToFormState keeps zero numbers and blanks missing optionals; payload converts back', () => {
    const state = candidateToFormState(makeCandidate({ totalExperienceYears: 0, noticePeriodDays: undefined, phone: undefined }));
    expect(state.totalExperienceYears).toBe('0');
    expect(state.noticePeriodDays).toBe('');
    expect(state.phone).toBe('');
    const payload = candidateFormToPayload(state);
    expect(payload.totalExperienceYears).toBe(0);
    expect(payload.noticePeriodDays).toBeUndefined();
    expect(payload.source).toBe('referral');
  });

  it('[TC-FE-EMP-087] candidateFormToPayload trims, omits blank optionals and never sends status or ownership fields', () => {
    const payload = candidateFormToPayload({ ...EMPTY_CANDIDATE_FORM, firstName: ' A ', lastName: ' B ', email: ' a@b.example.com ', expectedSalary: '1500000', salaryCurrency: '  ' });
    expect(payload).toMatchObject({ firstName: 'A', lastName: 'B', email: 'a@b.example.com', expectedSalary: 1500000, salaryCurrency: undefined, source: undefined, tags: [] });
    expect(Object.keys(payload)).not.toEqual(expect.arrayContaining(['status', 'organizationId', 'createdByMembershipId']));
  });
});

describe('QA-5 shared Modal adoption — people import', () => {
  it('[TC-QA5A-SHELL-032] the people-import dialog is a named modal dialog; Escape closes it and focus returns to Import File', async () => {
    const { user } = openImport();
    await listReady();
    const opener = screen.getByRole('button', { name: /Import File/ });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Import Recruiters & Candidates' });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.tab({ shift: true });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
