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

describe('Invitation lists are administrative (QA-BL-038)', () => {
  /** An organization of `type` with one pending staff invitation, and a member of every role. */
  async function orgWithPendingInvite(type: OrganizationType, path: 'trainers' | 'recruiters') {
    const { organization, owner } = await createOrganization({ type });
    const tokens: Record<string, string> = { owner: await tokenFor(owner) };
    for (const role of [OrganizationMemberRole.ADMIN, OrganizationMemberRole.TRAINER, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.MEMBER]) {
      const user = await createUser({ label: `${path}-${role}` });
      await addMember(organization, user, role);
      tokens[role] = await tokenFor(user);
    }
    tokens.outsider = await tokenFor(await createUser({ label: `${path}-outsider` }));
    const invitee = testEmail(`${path}-pending`);
    const invited = await api().post(`/api/v1/organizations/${organization._id}/${path}/invite`).set(authHeader(tokens.owner)).send({ email: invitee });
    expect(invited.status).toBe(201);
    return { orgId: organization._id.toString(), url: `/api/v1/organizations/${organization._id}/${path}/invitations`, tokens, invitee };
  }

  it.each([
    ['TC-PEOPLE-INV-ACL-001', OrganizationType.INSTITUTE, 'trainers' as const],
    ['TC-PEOPLE-INV-ACL-002', OrganizationType.COMPANY, 'recruiters' as const],
  ])('[%s] %s /%s/invitations: owner and admin can list; trainer, recruiter, member and outsiders are refused and see no invitee data', async (_id, type, path) => {
    const { url, tokens, invitee } = await orgWithPendingInvite(type, path);
    for (const who of ['owner', 'admin']) {
      const res = await api().get(url).set(authHeader(tokens[who]));
      expect({ who, status: res.status }).toEqual({ who, status: 200 });
      expect(JSON.stringify(res.body)).toContain(invitee);
    }
    for (const who of ['trainer', 'recruiter', 'member']) {
      const res = await api().get(url).set(authHeader(tokens[who]));
      expect({ who, status: res.status, message: res.body.message }).toEqual({ who, status: 403, message: 'You do not have permission to perform this action' });
      expect(JSON.stringify(res.body)).not.toContain(invitee);
    }
    const outsider = await api().get(url).set(authHeader(tokens.outsider));
    expect(outsider.status).toBe(403);
    expect(JSON.stringify(outsider.body)).not.toContain(invitee);
    expect((await api().get(url)).status).toBe(401);
  });

  it.each([
    ['TC-PEOPLE-INV-ACL-003', OrganizationType.INSTITUTE, 'trainers' as const],
    ['TC-PEOPLE-INV-ACL-004', OrganizationType.COMPANY, 'recruiters' as const],
  ])('[%s] %s: nothing was broadened — trainer, recruiter and member still cannot invite %s or read the generic invitation list', async (_id, type, path) => {
    const { orgId, tokens } = await orgWithPendingInvite(type, path);
    for (const who of ['trainer', 'recruiter', 'member']) {
      const invite = await api().post(`/api/v1/organizations/${orgId}/${path}/invite`).set(authHeader(tokens[who])).send({ email: testEmail('nope') });
      const generic = await api().get(`/api/v1/organizations/${orgId}/invitations`).set(authHeader(tokens[who]));
      expect({ who, invite: invite.status, generic: generic.status }).toEqual({ who, invite: 403, generic: 403 });
    }
  });
});
