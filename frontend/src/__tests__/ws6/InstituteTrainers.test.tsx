import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import InstituteTrainersPage from '../../pages/institute/InstituteTrainersPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { Trainer, TrainerInvitation } from '../../api/instituteApi';
import {
  INST,
  instPath,
  instituteSession,
  makeInvitation,
  makeTrainer,
  page,
  pagination,
  recorder,
  settle,
  trackNetwork,
  type InstituteRole,
} from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/trainers';
const INVITATIONS: TrainerInvitation[] = [
  makeInvitation(),
  makeInvitation({ id: 'inv-2', email: 'late.trainer@qa.example.com', status: 'expired', expiresAt: '2026-11-01T00:00:00.000Z' }),
  makeInvitation({ id: 'inv-3', email: 'joined@qa.example.com', status: 'accepted' }),
  makeInvitation({ id: 'inv-4', email: 'revoked@qa.example.com', status: 'revoked' }),
];

function setup(opts: { role?: InstituteRole; trainers?: Trainer[]; total?: number } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  let invitations = [...INVITATIONS];
  const rows = opts.trainers ?? [
    makeTrainer(),
    makeTrainer({ membershipId: 'mem-tr-2', user: undefined, profile: null, status: 'inactive' }),
  ];
  server.use(
    http.get(`${API}/organizations/:id/trainers/invitations`, async ({ request }) => {
      await rec.record(request);
      return ok({ invitations, pagination: pagination(invitations.length, 1, 50) });
    }),
    http.get(`${API}/organizations/:id/trainers`, async ({ request }) => {
      await rec.record(request);
      return ok({ trainers: rows, pagination: pagination(opts.total ?? rows.length) });
    }),
    http.post(`${API}/organizations/:id/trainers/invite`, async ({ request }) => {
      const c = await rec.record(request);
      const email = (c.body as { email: string }).email;
      const invitation = makeInvitation({ id: `inv-${invitations.length + 1}`, email });
      invitations = [...invitations.filter((i) => i.email !== email), invitation];
      return ok({ invitation }, 201);
    }),
    http.delete(`${API}/organizations/:id/invitations/:invitationId`, async ({ request, params }) => {
      await rec.record(request);
      invitations = invitations.map((i) => (i.id === params.invitationId ? { ...i, status: 'revoked' } : i));
      return ok({ invitation: invitations.find((i) => i.id === params.invitationId) });
    })
  );
  const view = renderWithProviders(<InstituteTrainersPage />, { path: instPath('/institute/trainers'), route: ROUTE });
  return { ...view, rec, trainerCalls: () => rec.find('GET', `/organizations/${INST}/trainers`) };
}

const invitationsCard = () => within(page().getByRole('heading', { name: /^Invitations \(/ }).parentElement as HTMLElement);
const inviteRow = (email: string) => page().getByText(email).closest('.flex.items-center.justify-between') as HTMLElement;

describe('InstituteTrainersPage (M07)', () => {
  it('[TC-FE-INST-080] lists trainers with profile details, a fallback for a missing user, and opens a trainer on click', async () => {
    const { user, trainerCalls } = setup();
    await settle();
    const row = page().getByText('Tara Trainer').closest('tr') as HTMLElement;
    expect(row).toHaveTextContent('trainer@sunrise.qa.example.com');
    expect(row).toHaveTextContent('EMP-7');
    expect(row).toHaveTextContent('Senior Trainer');
    expect(row).toHaveTextContent('React, System Design');
    expect(page().getByText('Unknown user').closest('tr')).toHaveTextContent('inactive');
    expect(trainerCalls().at(-1)?.query).toEqual({ page: '1', limit: '20' });
    await user.click(row);
    expect(currentLocation()).toBe(`/organizations/${INST}/institute/trainers/mem-tr-1`);
  });

  it('[TC-FE-INST-081] searching and filtering by status send search, status and page 1', async () => {
    const { user, trainerCalls } = setup();
    await settle();
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'active');
    await user.type(page().getByPlaceholderText('Search name or email'), 'tara');
    await user.click(page().getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(trainerCalls().at(-1)?.query).toEqual({ page: '1', limit: '20', status: 'active', search: 'tara' }));
  });

  it('[TC-FE-INST-082] the owner sees pending and expired invitations only, with the right actions on each', async () => {
    const { rec } = setup();
    await settle();
    expect(rec.find('GET', `/organizations/${INST}/trainers/invitations`)[0].query).toEqual({ page: '1', limit: '50' });
    expect(page().getByRole('heading', { name: 'Invitations (2)' })).toBeInTheDocument();
    expect(page().queryByText('joined@qa.example.com')).not.toBeInTheDocument();
    expect(page().queryByText('revoked@qa.example.com')).not.toBeInTheDocument();
    const pending = within(inviteRow('new.trainer@sunrise.qa.example.com'));
    expect(pending.getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(pending.getByRole('button', { name: /Revoke/ })).toBeInTheDocument();
    expect(pending.getByText(/^Expires /)).toBeInTheDocument();
    const expired = within(inviteRow('late.trainer@qa.example.com'));
    expect(expired.getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(expired.queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
    expect(expired.getByText(/^Expired /)).toBeInTheDocument();
  });

  it('[TC-FE-INST-083] the invite dialog explains the email invitation and sends a trimmed email, omitting a blank name (UI-5 wording)', async () => {
    const { user, rec } = setup();
    await settle();
    expect(page().getByText(/Trainers join through an email invitation/)).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: /Invite Trainer/ }));
    const dialog = within(screen.getByRole('heading', { name: 'Invite Trainer' }).closest('.card') as HTMLElement);
    expect(dialog.getByText(/We'll email an invitation\. They join as a trainer once they accept it/)).toBeInTheDocument();
    const send = dialog.getByRole('button', { name: 'Send Invite' });
    expect(send).toBeDisabled();
    await user.type(document.querySelector('.fixed input[type="email"]') as HTMLInputElement, '  priya@qa.example.com ');
    expect(send).toBeEnabled();
    await user.click(send);
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/trainers/invite`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/trainers/invite`)[0].body).toEqual({ email: 'priya@qa.example.com' });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Invite Trainer' })).not.toBeInTheDocument());
    expect(await page().findByText('priya@qa.example.com')).toBeInTheDocument();
  });

  it('[TC-FE-INST-084] sends the optional name and keeps the dialog open with the server error on failure', async () => {
    const { user, rec } = setup();
    server.use(
      http.post(`${API}/organizations/:id/trainers/invite`, async ({ request }) => {
        await rec.record(request);
        return fail(409, 'This person is already a member of the organization');
      })
    );
    await settle();
    await user.click(page().getByRole('button', { name: /Invite Trainer/ }));
    const inputs = document.querySelectorAll('.fixed input');
    await user.type(inputs[0] as HTMLInputElement, 'Priya Nair');
    await user.type(inputs[1] as HTMLInputElement, 'priya@qa.example.com');
    await user.click(screen.getByRole('button', { name: 'Send Invite' }));
    expect(await screen.findByText('This person is already a member of the organization')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Invite Trainer' })).toBeInTheDocument();
    expect(rec.find('POST', `/organizations/${INST}/trainers/invite`)[0].body).toEqual({ name: 'Priya Nair', email: 'priya@qa.example.com' });
  });

  it('[TC-FE-INST-085] a malformed email is blocked by the email field before any request', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(page().getByRole('button', { name: /Invite Trainer/ }));
    const email = document.querySelector('.fixed input[type="email"]') as HTMLInputElement;
    await user.type(email, 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Send Invite' }));
    expect(email.validity.typeMismatch).toBe(true);
    expect(rec.find('POST', `/organizations/${INST}/trainers/invite`)).toHaveLength(0);
  });

  it('[TC-FE-INST-086] Resend re-invites the same email and refreshes the invitations', async () => {
    const { user, rec } = setup();
    await settle();
    const before = rec.find('GET', `/organizations/${INST}/trainers/invitations`).length;
    await user.click(within(inviteRow('late.trainer@qa.example.com')).getByRole('button', { name: /Resend/ }));
    await waitFor(() => expect(rec.find('POST', `/organizations/${INST}/trainers/invite`)).toHaveLength(1));
    expect(rec.find('POST', `/organizations/${INST}/trainers/invite`)[0].body).toEqual({ email: 'late.trainer@qa.example.com' });
    await waitFor(() => expect(rec.find('GET', `/organizations/${INST}/trainers/invitations`).length).toBe(before + 1));
    expect(within(inviteRow('late.trainer@qa.example.com')).getByText('pending')).toBeInTheDocument();
  });

  it('[TC-FE-INST-087] Revoke deletes the invitation and removes it from the list', async () => {
    const { user, rec } = setup();
    await settle();
    await user.click(within(inviteRow('new.trainer@sunrise.qa.example.com')).getByRole('button', { name: /Revoke/ }));
    await waitFor(() => expect(rec.find('DELETE', `/organizations/${INST}/invitations/inv-1`)).toHaveLength(1));
    await waitFor(() => expect(page().queryByText('new.trainer@sunrise.qa.example.com')).not.toBeInTheDocument());
    expect(invitationsCard().getByRole('heading', { name: 'Invitations (1)' })).toBeInTheDocument();
  });

  it('[TC-FE-INST-088] an institute admin (members:manage) can invite and manage invitations', async () => {
    setup({ role: 'admin' });
    await settle();
    expect(page().getByRole('button', { name: /Invite Trainer/ })).toBeInTheDocument();
    expect(page().getByRole('heading', { name: 'Invitations (2)' })).toBeInTheDocument();
  });

  it('[TC-FE-INST-089] a trainer (members:view only) sees the trainer list but no invite controls, and invitations are never requested', async () => {
    const { rec } = setup({ role: 'trainer' });
    await settle();
    expect(page().getByText('Tara Trainer')).toBeInTheDocument();
    expect(page().queryByRole('button', { name: /Invite Trainer/ })).not.toBeInTheDocument();
    expect(page().queryByRole('heading', { name: /^Invitations/ })).not.toBeInTheDocument();
    expect(rec.find('GET', `/organizations/${INST}/trainers/invitations`)).toHaveLength(0);
  });

  it('[TC-FE-INST-090] an institute member without members:view gets "No access"', async () => {
    setup({ role: 'member' });
    await settle();
    expect(page().getByRole('heading', { name: 'No access' })).toBeInTheDocument();
    expect(page().getByText("You don't have permission to view trainers.")).toBeInTheDocument();
    expect(page().queryByText('Tara Trainer')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-091] shows the empty state and the load error state', async () => {
    const { user } = setup({ trainers: [] });
    await settle();
    expect(page().getByText('No trainers match these filters.')).toBeInTheDocument();
    server.use(http.get(`${API}/organizations/:id/trainers`, () => fail(500, 'Trainer service down')));
    await user.selectOptions(page().getByDisplayValue('All statuses'), 'inactive');
    expect(await page().findByText("Couldn't load trainers")).toBeInTheDocument();
    expect(page().getByText('Trainer service down')).toBeInTheDocument();
  });

  it('[TC-FE-INST-092] a company owner gets "Not available" for trainers', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteTrainersPage />, { path: `/organizations/${COMPANY.id}/institute/trainers`, route: ROUTE });
    await settle();
    expect(page().getByText('Trainers are only available for institute organizations.')).toBeInTheDocument();
  });
});

describe('QA-5 shared Modal adoption — Invite Trainer', () => {
  it('[TC-QA5A-SHELL-033] Invite Trainer is now a named modal dialog (QA-BL-285) that wraps Shift+Tab, closes on the backdrop and returns focus', async () => {
    const { user } = setup();
    await settle();
    const opener = page().getByRole('button', { name: /Invite Trainer/ });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Invite Trainer' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
