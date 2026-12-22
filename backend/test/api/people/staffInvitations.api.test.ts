/**
 * Institute trainer and employer recruiter invitations over real HTTP (QA Phase 1B).
 * QA-BL-045: the trainer invitation list must be reachable (it was shadowed by /trainers/:membershipId), without
 * breaking the trainer detail route that shares its prefix.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { createUser, createOrganization, addMember, tokenFor, authHeader, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

describe('Institute trainer routes (QA-BL-045)', () => {
  it('[TC-INST-TRN-INV-002] the owner invites a trainer, lists it at /trainers/invitations, and the trainer detail route still resolves real membership ids', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const ownerToken = await tokenFor(owner);
    const base = `/api/v1/organizations/${organization._id}/trainers`;

    const invitee = testEmail('trainer-invitee');
    const invited = await api().post(`${base}/invite`).set(authHeader(ownerToken)).send({ email: invitee, name: 'QA Trainer' });
    expect(invited.status).toBe(201);

    const list = await api().get(`${base}/invitations`).set(authHeader(ownerToken));
    expect(list.status).toBe(200);
    expect(list.body.data.invitations.map((i: { email: string }) => i.email)).toContain(invitee);
    expect(JSON.stringify(list.body)).not.toMatch(/"token"|tokenHash/);

    const trainerUser = await createUser({ label: 'existing-trainer' });
    const membership = await addMember(organization, trainerUser, OrganizationMemberRole.TRAINER);
    const detail = await api().get(`${base}/${membership._id}`).set(authHeader(ownerToken));
    expect(detail.status).toBe(200);
    expect(detail.body.data.trainer).toBeDefined();

    // A malformed id on the detail route is still a validation error, and an unknown well-formed id is not found.
    expect((await api().get(`${base}/not-an-id`).set(authHeader(ownerToken))).status).toBe(400);
    expect((await api().get(`${base}/${organization._id}`).set(authHeader(ownerToken))).status).toBe(404);
  });
});
