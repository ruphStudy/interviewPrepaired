/**
 * QA-3 WS5: Employer Mentions page (M13 collaboration).
 * Page: pages/employer/EmployerMentionsPage.tsx
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerMentionsPage from '../../pages/employer/EmployerMentionsPage';
import type { EmployerCollaborationMentionItem } from '../../api/employerApi';
import { renderWithProviders } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import {
  API,
  INSTITUTE,
  NOW,
  ORG,
  captureRequests,
  ok,
  server,
  settle,
  sidebarNotificationsHandler,
  signInAs,
  signInInstituteOwner,
} from './helpers';

const ROUTE = '/organizations/:organizationId/employer/mentions';

const mention = (i: number, overrides: Partial<EmployerCollaborationMentionItem> = {}): EmployerCollaborationMentionItem => ({
  noteId: `note-${i}`,
  body: `Please review the system design answer #${i}`,
  applicationId: `app-${i}`,
  jobId: 'job-1',
  jobTitle: 'Backend Engineer',
  candidate: { firstName: 'Kabir', lastName: 'Khan' },
  author: { membershipId: 'mem-owner', displayName: 'Cora Owner' },
  createdAt: NOW,
  ...overrides,
});

/** Serves `total` mentions, 20 per page, honouring the page query. */
function mentionsBackend(total: number, make: (i: number) => EmployerCollaborationMentionItem = (i) => mention(i)) {
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/collaboration/mentions`, ({ request }) => {
      const url = new URL(request.url);
      const page = Number(url.searchParams.get('page') || '1');
      const limit = Number(url.searchParams.get('limit') || '20');
      const start = (page - 1) * limit;
      const list = Array.from({ length: Math.max(0, Math.min(limit, total - start)) }, (_, k) => make(start + k + 1));
      return ok({ mentions: list, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
    })
  );
}

async function renderPage(org = ORG) {
  const r = renderWithProviders(<EmployerMentionsPage />, { path: `/organizations/${org}/employer/mentions`, route: ROUTE });
  await settle();
  return r;
}

describe('EmployerMentionsPage', () => {
  it('[TC-FE-COLLAB-016] lists mentions with note body, author, candidate, job and a link to the application', async () => {
    signInAs('RECRUITER');
    mentionsBackend(2);
    await renderPage();
    const links = screen.getAllByRole('link', { name: /Please review the system design answer/ });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', `/organizations/${ORG}/employer/applications/app-1`);
    expect(within(links[0]).getByText(/Cora Owner · Kabir Khan · Backend Engineer/)).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-017] empty state reads "No mentions yet." and shows no pager', async () => {
    signInAs('COMPANY_OWNER');
    mentionsBackend(0);
    await renderPage();
    expect(screen.getByText('No mentions yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-018] exactly one page (20 items) shows no pager (boundary)', async () => {
    signInAs('COMPANY_OWNER');
    mentionsBackend(20);
    await renderPage();
    expect(screen.getAllByRole('link', { name: /Please review/ })).toHaveLength(20);
    expect(screen.queryByText(/Page 1 of/)).not.toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-019] paginates 21 items: Next loads page 2 and is then disabled; Previous returns to page 1', async () => {
    signInAs('COMPANY_OWNER');
    mentionsBackend(21);
    const cap = captureRequests();
    const { user } = await renderPage();
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await settle();
    expect(cap.find('GET', '/collaboration/mentions').at(-1)?.search.get('page')).toBe('2');
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Please review/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    await settle();
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    cap.stop();
  });

  it('[TC-FE-COLLAB-020] load failure shows the error and Try Again re-requests', async () => {
    signInAs('COMPANY_OWNER');
    server.use(sidebarNotificationsHandler(), http.get(`${API}/organizations/:organizationId/collaboration/mentions`, () => fail(500, 'Mentions service unavailable')));
    const { user } = await renderPage();
    expect(screen.getByText('Mentions service unavailable')).toBeInTheDocument();
    mentionsBackend(1);
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('link', { name: /Please review the system design answer #1/ })).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-021] a plain member (organization:view) can open the inbox; restricted items (QA-BL-135) render without candidate data', async () => {
    signInAs('ORG_MEMBER');
    mentionsBackend(
      1,
      () => ({ ...mention(1), body: undefined, candidate: undefined, candidateDetailsRestricted: true }) as unknown as EmployerCollaborationMentionItem
    );
    await renderPage();
    const link = screen.getByRole('link', { name: /Cora Owner/ });
    expect(link).toHaveAttribute('href', `/organizations/${ORG}/employer/applications/app-1`);
    expect(within(link).getByText(/Cora Owner · Backend Engineer/)).toBeInTheDocument();
    expect(screen.queryByText(/Kabir/)).not.toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-022] missing author name falls back to "Member"', async () => {
    signInAs('COMPANY_OWNER');
    mentionsBackend(1, (i) => mention(i, { author: { membershipId: 'm-x' }, jobTitle: undefined, candidate: undefined }));
    await renderPage();
    expect(screen.getByText(/^Member ·/)).toBeInTheDocument();
  });

  it('[TC-FE-COLLAB-023] is company-only: an institute organization sees "Not available" and no mentions request', async () => {
    signInInstituteOwner();
    server.use(sidebarNotificationsHandler());
    const cap = captureRequests();
    await renderPage(INSTITUTE.id);
    expect(screen.getByText('Mentions are only available for company organizations.')).toBeInTheDocument();
    expect(cap.find('GET', '/collaboration/mentions')).toHaveLength(0);
    cap.stop();
  });
});
