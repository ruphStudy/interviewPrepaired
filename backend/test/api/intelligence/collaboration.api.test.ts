/**
 * QA Phase 2 (group H, M13) — employer collaboration inbox (24B/24C):
 * notes with @mentions and collaborator assignments made by one role produce
 * in-app notifications/mentions for exactly the right recipient, who can page,
 * filter and mark them read. Recipients are always the ACTING membership;
 * other members and other organizations never see them.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createCandidate, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerCollaborationNotification from '../../../src/models/EmployerCollaborationNotification.model';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';

const orgBase = (orgId: string) => `/api/v1/organizations/${orgId}`;

let org: IOrganization;
let ownerMember: IOrganizationMember;
let ownerToken: string;
let recruiterMember: IOrganizationMember;
let recruiterToken: string;
let viewerMember: IOrganizationMember;
let viewerToken: string;
let inactiveMember: IOrganizationMember;
let otherOrg: IOrganization;
let otherOwnerToken: string;
let otherOwnerMember: IOrganizationMember;
let applicationId: string;

async function createApplication(organization: IOrganization, createdBy: IOrganizationMember): Promise<string> {
  const candidate = await createCandidate(organization, createdBy, { firstName: 'Avery' });
  const job = await EmployerJob.create({ organizationId: organization._id, title: 'QA Collaboration Role', createdByMembershipId: createdBy._id });
  const application = await EmployerJobApplication.create({
    organizationId: organization._id,
    jobId: job._id,
    candidateId: candidate._id,
    status: EmployerJobApplicationStatus.SCREENING,
    appliedAt: new Date(),
    createdByMembershipId: createdBy._id,
  });
  return application._id.toString();
}

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerMember = a.ownerMember;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'collab-recruiter', name: 'Riley Recruiter' });
  recruiterMember = await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const viewer = await createUserWithToken({ label: 'collab-viewer' });
  viewerMember = await addMember(org, viewer.user, OrganizationMemberRole.MEMBER);
  viewerToken = viewer.token;
  const inactive = await createUserWithToken({ label: 'collab-inactive' });
  inactiveMember = await addMember(org, inactive.user, OrganizationMemberRole.RECRUITER, OrganizationMemberStatus.INACTIVE);
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
  otherOwnerMember = b.ownerMember;
  applicationId = await createApplication(org, ownerMember);
});

describe('Mentions and notifications produced by notes (24A/24C)', () => {
  let noteId: string;

  it('[TC-COLLAB-001] owner note mentioning recruiter, an inactive member, an org B member and self notifies only the active in-org others; mentioning a view-only member is refused', async () => {
    // Phase 2D / QA-BL-135: a plain member (no candidates:view) is no longer a valid mention target — the mention would
    // expose the note body and candidate name in their inbox. The whole note is refused (400), nothing is written.
    const refused = await api()
      .post(`${orgBase(org._id.toString())}/applications/${applicationId}/notes`)
      .set(authHeader(ownerToken))
      .send({ body: 'Please review the system design answer.', mentionMembershipIds: [recruiterMember._id, viewerMember._id].map(String) })
      .expect(400);
    expect(refused.body.code).toBe('TARGET_LACKS_CANDIDATE_ACCESS');
    expect(await EmployerCollaborationNotification.countDocuments({ organizationId: org._id })).toBe(0);

    const res = await api()
      .post(`${orgBase(org._id.toString())}/applications/${applicationId}/notes`)
      .set(authHeader(ownerToken))
      .send({
        body: 'Please review the system design answer.',
        mentionMembershipIds: [recruiterMember._id, inactiveMember._id, otherOwnerMember._id, ownerMember._id, recruiterMember._id].map(String),
      })
      .expect(201);
    noteId = res.body.data.note.id;
    expect(res.body.data.note.mentions.map((m: { membershipId: string }) => m.membershipId).sort()).toEqual([recruiterMember._id.toString(), ownerMember._id.toString()].sort());
    const rows = await EmployerCollaborationNotification.find({ sourceId: noteId }).lean();
    expect(rows.map((r) => r.recipientMembershipId.toString()).sort()).toEqual([recruiterMember._id.toString()]);
    expect(rows.every((r) => r.type === 'note_mention' && r.actorMembershipId.toString() === ownerMember._id.toString())).toBe(true);
  });

  it('[TC-COLLAB-002] the recruiter sees the mention with safe context (job title, candidate name, author display name, note body)', async () => {
    const res = await api().get(`${orgBase(org._id.toString())}/collaboration/mentions`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.pagination).toEqual({ page: 1, limit: 20, total: 1, pages: 1 });
    expect(res.body.data.mentions[0]).toMatchObject({
      noteId,
      body: 'Please review the system design answer.',
      applicationId,
      jobTitle: 'QA Collaboration Role',
      candidate: { firstName: 'Avery', lastName: 'Candidate' },
      author: { membershipId: ownerMember._id.toString(), displayName: 'QA owner' },
    });
    expect(JSON.stringify(res.body.data)).not.toContain('@qa.example.com');
  });

  it('[TC-COLLAB-003] the recruiter notification list shows the unread mention with actor display name; the author has none', async () => {
    const res = await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.unreadCount).toBe(1);
    expect(res.body.data.notifications[0]).toMatchObject({
      type: 'note_mention',
      read: false,
      applicationId,
      candidate: { firstName: 'Avery', lastName: 'Candidate' },
      context: { noteId },
      actor: { membershipId: ownerMember._id.toString(), displayName: 'QA owner' },
    });
    const own = await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(ownerToken)).expect(200);
    expect(own.body.data).toMatchObject({ notifications: [], unreadCount: 0 });
  });

  it('[TC-COLLAB-004] a collaborator assignment notifies the assignee (not the assigner) once, even if the same assignment is repeated', async () => {
    const body = { membershipId: recruiterMember._id.toString(), collaborationRole: 'interviewer' };
    await api().post(`${orgBase(org._id.toString())}/applications/${applicationId}/collaborators`).set(authHeader(ownerToken)).send(body).expect(200);
    await api().put(`${orgBase(org._id.toString())}/applications/${applicationId}/collaborators`).set(authHeader(ownerToken)).send({ ...body, collaborationRole: 'reviewer' }).expect(200);
    const rows = await EmployerCollaborationNotification.find({ type: 'collaborator_assigned', applicationId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].recipientMembershipId.toString()).toBe(recruiterMember._id.toString());
    const res = await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(recruiterToken)).query({ unreadOnly: 'true' }).expect(200);
    expect(res.body.data.unreadCount).toBe(2);
    expect(res.body.data.notifications.map((n: { type: string }) => n.type)).toEqual(['collaborator_assigned', 'note_mention']);
    expect(res.body.data.notifications[0].context).toEqual({ collaborationRole: 'reviewer' });
  });

  it('[TC-COLLAB-005] pagination pages through notifications newest first with correct totals', async () => {
    for (let i = 0; i < 3; i += 1) {
      await api()
        .post(`${orgBase(org._id.toString())}/applications/${applicationId}/notes`)
        .set(authHeader(ownerToken))
        .send({ body: `Follow-up note ${i}`, mentionMembershipIds: [recruiterMember._id.toString()] })
        .expect(201);
    }
    const p1 = await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(recruiterToken)).query({ page: 1, limit: 2 }).expect(200);
    const p3 = await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(recruiterToken)).query({ page: 3, limit: 2 }).expect(200);
    expect(p1.body.data.pagination).toEqual({ page: 1, limit: 2, total: 5, pages: 3 });
    expect(p1.body.data.notifications).toHaveLength(2);
    expect(p3.body.data.notifications).toHaveLength(1);
    const ids = new Set([...p1.body.data.notifications, ...p3.body.data.notifications].map((n: { id: string }) => n.id));
    expect(ids.size).toBe(3);
    const mentions = await api().get(`${orgBase(org._id.toString())}/collaboration/mentions`).set(authHeader(recruiterToken)).query({ page: 2, limit: 3 }).expect(200);
    expect(mentions.body.data.pagination).toEqual({ page: 2, limit: 3, total: 4, pages: 2 });
    expect(mentions.body.data.mentions.map((m: { body: string }) => m.body)).toEqual(['Please review the system design answer.']);
  });
});

describe('Marking notifications read (24C)', () => {
  it('[TC-COLLAB-006] mark-one is idempotent (readAt never overwritten) and only the recipient can mark it', async () => {
    // Phase 2D / QA-BL-135: a view-only member can no longer be mentioned, so the viewer's notification is seeded as a
    // legacy one (created before the policy, or before the member was demoted) — exactly the case marking-read must cover.
    const application = (await EmployerJobApplication.findById(applicationId).lean())!;
    const note = (await EmployerCollaborationNotification.findOne({ organizationId: org._id, type: 'note_mention' }).lean())!;
    const row = await EmployerCollaborationNotification.create({
      organizationId: org._id,
      recipientMembershipId: viewerMember._id,
      type: 'note_mention',
      applicationId: application._id,
      jobId: application.jobId,
      candidateId: application.candidateId,
      sourceId: note.sourceId,
      actorMembershipId: ownerMember._id,
    });
    const id = row._id.toString();
    await api().patch(`${orgBase(org._id.toString())}/collaboration/notifications/${id}/read`).set(authHeader(recruiterToken)).expect(404);
    await api().patch(`${orgBase(otherOrg._id.toString())}/collaboration/notifications/${id}/read`).set(authHeader(otherOwnerToken)).expect(404);
    expect((await EmployerCollaborationNotification.findById(id).lean())?.readAt).toBeUndefined();
    const first = await api().patch(`${orgBase(org._id.toString())}/collaboration/notifications/${id}/read`).set(authHeader(viewerToken)).expect(200);
    const second = await api().patch(`${orgBase(org._id.toString())}/collaboration/notifications/${id}/read`).set(authHeader(viewerToken)).expect(200);
    expect(first.body.data).toMatchObject({ id, read: true });
    expect(second.body.data.readAt).toBe(first.body.data.readAt);
  });

  it('[TC-COLLAB-007] read-all marks only the acting member\'s unread notifications and reports the count; a repeat updates none', async () => {
    const viewerUnreadBefore = await EmployerCollaborationNotification.countDocuments({ recipientMembershipId: viewerMember._id, readAt: { $exists: false } });
    const res = await api().post(`${orgBase(org._id.toString())}/collaboration/notifications/read-all`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data).toEqual({ updatedCount: 5 });
    const again = await api().post(`${orgBase(org._id.toString())}/collaboration/notifications/read-all`).set(authHeader(recruiterToken)).expect(200);
    expect(again.body.data).toEqual({ updatedCount: 0 });
    expect(await EmployerCollaborationNotification.countDocuments({ recipientMembershipId: viewerMember._id, readAt: { $exists: false } })).toBe(viewerUnreadBefore);
    const list = await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(recruiterToken)).query({ unreadOnly: 'true' }).expect(200);
    expect(list.body.data).toMatchObject({ notifications: [], unreadCount: 0 });
  });

  it('[TC-COLLAB-008] malformed notification id is 400; unknown id is 404', async () => {
    await api().patch(`${orgBase(org._id.toString())}/collaboration/notifications/nope/read`).set(authHeader(recruiterToken)).expect(400);
    await api().patch(`${orgBase(org._id.toString())}/collaboration/notifications/${new Types.ObjectId().toString()}/read`).set(authHeader(recruiterToken)).expect(404);
  });
});

describe('Collaboration isolation and permissions', () => {
  it('[TC-COLLAB-009] org B staff see none of org A mentions or notifications and cannot add notes to org A applications', async () => {
    const mentions = await api().get(`${orgBase(otherOrg._id.toString())}/collaboration/mentions`).set(authHeader(otherOwnerToken)).expect(200);
    const notes = await api().get(`${orgBase(otherOrg._id.toString())}/collaboration/notifications`).set(authHeader(otherOwnerToken)).expect(200);
    expect(mentions.body.data.mentions).toEqual([]);
    expect(notes.body.data.notifications).toEqual([]);
    await api().get(`${orgBase(org._id.toString())}/collaboration/notifications`).set(authHeader(otherOwnerToken)).expect(403);
    await api().post(`${orgBase(otherOrg._id.toString())}/applications/${applicationId}/notes`).set(authHeader(otherOwnerToken)).send({ body: 'x' }).expect(404);
  });

  it('[TC-COLLAB-010] a view-only member can read their own inbox but cannot write notes that would notify others', async () => {
    await api().get(`${orgBase(org._id.toString())}/collaboration/mentions`).set(authHeader(viewerToken)).expect(200);
    await api()
      .post(`${orgBase(org._id.toString())}/applications/${applicationId}/notes`)
      .set(authHeader(viewerToken))
      .send({ body: 'x', mentionMembershipIds: [recruiterMember._id.toString()] })
      .expect(403);
  });

  it('[TC-COLLAB-011] collaboration inbox is company-only (institute 400) and requires authentication (401)', async () => {
    const inst = await createOrganization({ type: OrganizationType.INSTITUTE });
    await api().get(`${orgBase(inst.organization._id.toString())}/collaboration/notifications`).set(authHeader(await tokenFor(inst.owner))).expect(400);
    await api().get(`${orgBase(org._id.toString())}/collaboration/mentions`).expect(401);
  });
});
