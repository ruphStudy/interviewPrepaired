// QA-BL-173 — Trainer invitation action failures are mishandled.
// Resend: onClick calls instituteApi.resendTrainerInvitation(...).then(fetch)
// with no catch, so a failure is an unhandled promise rejection and the user
// gets no feedback. Revoke: a failure is written to the page-level `error`
// state, which replaces the whole trainer list with "Couldn't load trainers".
import { describe, expect, it } from 'vitest';
import { within } from '@testing-library/react';
import { http } from 'msw';
import InstituteTrainersPage from '../../pages/institute/InstituteTrainersPage';
import { renderWithProviders } from '../../test/render';
import { API, fail, ok, server } from '../../test/fakeBackend';
import { instPath, instituteSession, makeInvitation, makeTrainer, page, pagination, settle, trackNetwork } from '../ws6/helpers';

trackNetwork();

function setup() {
  instituteSession('owner');
  const invitations = [makeInvitation()];
  server.use(
    http.get(`${API}/organizations/:id/trainers/invitations`, () => ok({ invitations, pagination: pagination(1, 1, 50) })),
    http.get(`${API}/organizations/:id/trainers`, () => ok({ trainers: [makeTrainer()], pagination: pagination(1) })),
    http.post(`${API}/organizations/:id/trainers/invite`, () => fail(429, 'Too many invitations sent. Try again later.')),
    http.delete(`${API}/organizations/:id/invitations/:invitationId`, () => fail(409, 'Invitation was already accepted'))
  );
  return renderWithProviders(<InstituteTrainersPage />, {
    path: instPath('/institute/trainers'),
    route: '/organizations/:organizationId/institute/trainers',
  });
}

const inviteRow = (email: string) => within(page().getByText(email).closest('.flex.items-center.justify-between') as HTMLElement);

describe('QA-BL-173 trainer invitation action failures', () => {
  it('[TC-FE-INST-176] a failed Resend shows the server message to the user', async () => {
    const { user } = setup();
    await settle();
    const email = makeInvitation().email;
    await user.click(inviteRow(email).getByRole('button', { name: /Resend/ }));
    await settle();
    expect(page().getByText('Too many invitations sent. Try again later.')).toBeInTheDocument();
    expect(page().getByText('Tara Trainer')).toBeInTheDocument();
  });

  it('[TC-FE-INST-177] a failed Revoke shows the message without replacing the trainer list with a load error', async () => {
    const { user } = setup();
    await settle();
    const email = makeInvitation().email;
    await user.click(inviteRow(email).getByRole('button', { name: /Revoke/ }));
    await settle();
    expect(page().getByText('Invitation was already accepted')).toBeInTheDocument();
    expect(page().queryByText("Couldn't load trainers")).not.toBeInTheDocument();
    expect(page().getByText('Tara Trainer')).toBeInTheDocument();
  });
});
