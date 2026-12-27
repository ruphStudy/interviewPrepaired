/**
 * QA-6B student consent flow (QA-BL-009 follow-up, approved; module M07/M08). QA-5C stopped an institute linking a
 * student record to a person's own EnterSkill account (consent_required, link-user 409). The institute can now send a
 * link invitation to the student record's email; the link is written only when the account holder accepts while
 * signed in with that verified address. Covers success, wrong account, unverified account, expiry, revoke, re-use,
 * already linked, concurrent accepts, decline, suspended institute and cross-tenant attempts; QA-5C direct-link
 * behaviour stays intact.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { authHeader, createUser, tokenFor } from '../helpers/factories';
import { captureEmails, EmailSink, extractLinkToken } from '../helpers/emailSink';
import { as, createInstituteWorld, createStudent, InstituteWorld, Json } from './fixtures';
import InstituteStudent from '../../../src/models/InstituteStudent.model';
import InstituteStudentLinkInvitation from '../../../src/models/InstituteStudentLinkInvitation.model';
import Organization from '../../../src/models/Organization.model';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { User } from '../../../src/models/user.model';
import { OrganizationStatus } from '../../../src/constants/organization';
import { EmailTemplateCode } from '../../../src/constants/email';
import { IUser } from '../../../src/models/user.model';
import { InstituteStudentLinkInvitationStatus } from '../../../src/constants/instituteStudentLinkInvitation';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

let world: InstituteWorld;
beforeAll(async () => {
  world = await createInstituteWorld();
});

const linkUrl = (w: InstituteWorld, studentId: string, suffix = '') => `${w.base}/students/${studentId}/link-invitation${suffix}`;
const pub = (token: string, suffix = '') => `/api/v1/student-link-invitations/${token}${suffix}`;

interface Invited {
  person: IUser;
  personToken: string;
  studentId: string;
  token: string;
}

/** A person with their OWN verified account, a consent_required student record for them, and a sent invitation. */
async function invitedStudent(w: InstituteWorld = world, label = 'consent'): Promise<Invited> {
  const person = await createUser({ label });
  const created = await as(w.owner.token).post(`${w.base}/students`, { firstName: 'Consent', email: person.email });
  expect(created.status).toBe(201);
  expect(created.body.data.accountLinkStatus).toBe('consent_required');
  const studentId = created.body.data.student.id as string;
  const sent = await as(w.owner.token).post(linkUrl(w, studentId));
  expect(sent.status).toBe(201);
  const token = extractLinkToken(mail.latestTo(person.email), 'student-link');
  return { person, personToken: await tokenFor(person), studentId, token };
}

const accept = (token: string, bearer: string) => api().post(pub(token, '/accept')).set(authHeader(bearer));
const decline = (token: string, bearer: string) => api().post(pub(token, '/decline')).set(authHeader(bearer));
const studentRow = (id: string) => InstituteStudent.findById(id).lean();

describe('Student link invitation — institute side', () => {
  it('[TC-QA6B-STU-001] sending an invitation for a consent_required student emails a single-use link (token stored only as a hash) and shows status pending', async () => {
    const { person, studentId, token } = await invitedStudent();
    const message = mail.latestTo(person.email);
    expect(message.subject).toContain(world.organization.name);
    expect(message.text).toContain('/student-link/');

    const row = await InstituteStudentLinkInvitation.findOne({ studentId }).lean();
    expect(row).toMatchObject({ status: 'pending', email: person.email, sendCount: 1 });
    expect(row!.tokenHash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(await EmailDelivery.findOne({ templateCode: EmailTemplateCode.STUDENT_LINK_INVITATION, recipient: person.email }).lean()).toMatchObject({ status: 'sent' });

    const status = await as(world.admin.token).get(linkUrl(world, studentId));
    expect(status.status).toBe(200);
    expect(status.body.data.invitation).toMatchObject({ status: 'pending', email: person.email, sendCount: 1 });
    expect(JSON.stringify(status.body)).not.toContain('tokenHash');
    expect(await OrganizationProvisioningAudit.exists({ action: 'student_link_invited', organizationId: world.organization._id })).toBeTruthy();
  });

  it('[TC-QA6B-STU-002] at most one pending invitation per student record: a second send is 409 STUDENT_LINK_INVITATION_PENDING; resend rotates the token (old link dead) and revoke ends it', async () => {
    const { person, studentId, token } = await invitedStudent(world, 'consent-rotate');
    const again = await as(world.owner.token).post(linkUrl(world, studentId));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('STUDENT_LINK_INVITATION_PENDING');
    expect(await InstituteStudentLinkInvitation.countDocuments({ studentId, status: InstituteStudentLinkInvitationStatus.PENDING })).toBe(1);

    const resent = await as(world.owner.token).post(linkUrl(world, studentId, '/resend'));
    expect(resent.status).toBe(200);
    expect(resent.body.data.invitation).toMatchObject({ status: 'pending', sendCount: 2 });
    const newToken = extractLinkToken(mail.latestTo(person.email), 'student-link');
    expect(newToken).not.toBe(token);
    expect((await api().get(pub(token))).status).toBe(404);
    expect((await api().get(pub(newToken))).status).toBe(200);

    const revoked = await as(world.owner.token).post(linkUrl(world, studentId, '/revoke'));
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.invitation.status).toBe('revoked');
    const used = await accept(newToken, await tokenFor(person));
    expect(used.status).toBe(409);
    expect(used.body.code).toBe('STUDENT_LINK_INVITATION_NOT_USABLE');
    expect((await studentRow(studentId))!.userId).toBeUndefined();
    expect((await as(world.owner.token).post(linkUrl(world, studentId, '/revoke'))).status).toBe(409);
    expect((await as(world.owner.token).post(linkUrl(world, studentId, '/resend'))).body.code).toBe('STUDENT_LINK_INVITATION_NOT_PENDING');
  });

  it('[TC-QA6B-STU-003] invitations are refused for a linked record (409 STUDENT_ALREADY_LINKED), a record without email (400) and without organization:update (trainer, member 403)', async () => {
    const own = await createUser({ label: 'consent-linked' });
    // An account this institute created is linked directly (QA-5C behaviour unchanged).
    const provisioned = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Direct', email: `direct-${own._id}@qa.example.com` });
    expect(provisioned.body.data.accountLinkStatus).toBe('linked_new_user');
    const linked = await as(world.owner.token).post(linkUrl(world, provisioned.body.data.student.id));
    expect(linked.status).toBe(409);
    expect(linked.body.code).toBe('STUDENT_ALREADY_LINKED');

    const noEmail = await createStudent(world, { firstName: 'NoEmail' });
    const refused = await as(world.owner.token).post(linkUrl(world, noEmail.id));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('STUDENT_EMAIL_REQUIRED');

    const { studentId } = await invitedStudent(world, 'consent-perm');
    for (const actor of [world.trainer, world.member]) {
      expect((await as(actor.token).post(linkUrl(world, studentId, '/resend'))).status).toBe(403);
      expect((await as(actor.token).post(linkUrl(world, studentId, '/revoke'))).status).toBe(403);
    }
  });

  it('[TC-QA6B-STU-004] QA-5C direct linking is unchanged: link-user on a person\'s own account is still 409 EXISTING_ACCOUNT_CONSENT_REQUIRED, and the message points to the invitation', async () => {
    const person = await createUser({ label: 'consent-direct' });
    const student = await createStudent(world, { firstName: 'Own', email: person.email });
    const res = await as(world.owner.token).post(`${world.base}/students/${student.id}/link-user`, {});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EXISTING_ACCOUNT_CONSENT_REQUIRED');
    expect(res.body.message).toMatch(/link invitation/i);
  });

  it('[TC-QA6B-STU-005] the people import keeps counting the person\'s own account as notLinked and its reason points to the link invitation', async () => {
    const person = await createUser({ label: 'consent-import' });
    const file = Buffer.from(`name,email,userType\nImport Person,${person.email},STUDENT\n`, 'utf8');
    const res = await api().post(`${world.base}/people/import/commit`).set(authHeader(world.owner.token)).attach('file', file, 'people.csv');
    expect(res.status).toBe(200);
    expect(res.body.data.notLinked).toBe(1);
    expect(JSON.stringify(res.body.data.results)).toMatch(/link invitation/i);
  });
});

describe('Student link invitation — account holder side', () => {
  it('[TC-QA6B-STU-010] the invited, verified account holder accepts: the record is linked to them, the invitation is accepted, an audit event is recorded and the token cannot be reused', async () => {
    const { person, personToken, studentId, token } = await invitedStudent(world, 'consent-accept');
    const preview = await api().get(pub(token));
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ institute: { name: world.organization.name } });
    expect(preview.body.data.email).not.toBe(person.email);
    expect(JSON.stringify(preview.body)).not.toContain(studentId);

    const res = await accept(token, personToken);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'accepted', studentId, institute: { name: world.organization.name } });
    expect((await studentRow(studentId))!.userId!.toString()).toBe(person._id.toString());
    expect(await InstituteStudentLinkInvitation.findOne({ studentId }).lean()).toMatchObject({ status: 'accepted', acceptedByUserId: person._id });
    expect(await OrganizationProvisioningAudit.exists({ action: 'student_link_accepted', targetUserId: person._id, organizationId: world.organization._id })).toBeTruthy();

    // The linked student now sees the institute in the student portal.
    const portal = await api().get('/api/v1/student-portal/dashboard').set(authHeader(personToken));
    expect(portal.status).toBe(200);
    expect(JSON.stringify(portal.body)).toContain(world.organization.name);

    const replay = await accept(token, personToken);
    expect(replay.status).toBe(409);
    expect((await as(world.owner.token).get(linkUrl(world, studentId))).body.data.invitation.status).toBe('accepted');
  });

  it('[TC-QA6B-STU-011] a different signed-in account (mismatched email) is refused 403 STUDENT_LINK_EMAIL_MISMATCH and nothing is linked', async () => {
    const { studentId, token } = await invitedStudent(world, 'consent-mismatch');
    const other = await createUser({ label: 'consent-intruder' });
    const res = await accept(token, await tokenFor(other));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('STUDENT_LINK_EMAIL_MISMATCH');
    expect((await decline(token, await tokenFor(other))).status).toBe(403);
    expect((await studentRow(studentId))!.userId).toBeUndefined();
    expect((await InstituteStudentLinkInvitation.findOne({ studentId }).lean())!.status).toBe('pending');
  });

  it('[TC-QA6B-STU-012] an unverified account with the invited email is refused (403 EMAIL_NOT_VERIFIED); unauthenticated accept is 401', async () => {
    const { person, studentId, token } = await invitedStudent(world, 'consent-unverified');
    await User.updateOne({ _id: person._id }, { $set: { isVerified: false }, $unset: { emailVerifiedAt: 1 } });
    const res = await accept(token, await tokenFor(person));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect((await api().post(pub(token, '/accept'))).status).toBe(401);
    expect((await studentRow(studentId))!.userId).toBeUndefined();
  });

  it('[TC-QA6B-STU-013] an expired invitation is refused (410) for preview and accept, is shown as expired to the institute, and a new one can then be sent', async () => {
    const { personToken, studentId, token } = await invitedStudent(world, 'consent-expired');
    await InstituteStudentLinkInvitation.updateOne({ studentId, status: InstituteStudentLinkInvitationStatus.PENDING }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await api().get(pub(token))).status).toBe(410);
    expect((await accept(token, personToken)).status).toBe(410);
    expect((await studentRow(studentId))!.userId).toBeUndefined();
    expect((await as(world.owner.token).get(linkUrl(world, studentId))).body.data.invitation.status).toBe('expired');
    expect((await as(world.owner.token).post(linkUrl(world, studentId))).status).toBe(201);
  });

  it('[TC-QA6B-STU-014] decline: the invitation becomes declined (audited), nothing is linked, the token cannot be accepted afterwards and the institute sees "declined"', async () => {
    const { person, personToken, studentId, token } = await invitedStudent(world, 'consent-decline');
    const res = await decline(token, personToken);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('declined');
    expect((await accept(token, personToken)).status).toBe(409);
    expect((await studentRow(studentId))!.userId).toBeUndefined();
    expect((await as(world.owner.token).get(linkUrl(world, studentId))).body.data.invitation).toMatchObject({ status: 'declined', declinedAt: expect.any(String) });
    expect(await OrganizationProvisioningAudit.exists({ action: 'student_link_declined', targetUserId: person._id })).toBeTruthy();
  });

  it('[TC-QA6B-STU-015] concurrent accepts of one invitation: exactly one succeeds, the record is linked once', async () => {
    const { person, personToken, studentId, token } = await invitedStudent(world, 'consent-race');
    const results = await Promise.all([accept(token, personToken), accept(token, personToken), accept(token, personToken)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect((await studentRow(studentId))!.userId!.toString()).toBe(person._id.toString());
    expect(await OrganizationProvisioningAudit.countDocuments({ action: 'student_link_accepted', targetUserId: person._id })).toBe(1);
  });

  it('[TC-QA6B-STU-016] a record linked meanwhile (or an account already holding another record of this institute) is refused 409 and the invitation stays pending', async () => {
    const first = await invitedStudent(world, 'consent-double');
    // A second record of the same institute with the same email, already linked to this person.
    const other = await createStudent(world, { firstName: 'Twin' });
    await InstituteStudent.updateOne({ _id: other.id }, { $set: { userId: first.person._id } });
    const res = await accept(first.token, first.personToken);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('STUDENT_ALREADY_LINKED');
    expect((await studentRow(first.studentId))!.userId).toBeUndefined();
    expect((await InstituteStudentLinkInvitation.findOne({ studentId: first.studentId }).lean())!.status).toBe('pending');
  });

  it('[TC-QA6B-STU-017] a suspended or archived institute: preview and accept are refused (409 STUDENT_LINK_INSTITUTE_UNAVAILABLE), sending is refused, decline still works', async () => {
    const w = await createInstituteWorld();
    const { personToken, studentId, token } = await invitedStudent(w, 'consent-suspended');
    await Organization.updateOne({ _id: w.organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
    expect((await api().get(pub(token))).body.code).toBe('STUDENT_LINK_INSTITUTE_UNAVAILABLE');
    const res = await accept(token, personToken);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('STUDENT_LINK_INSTITUTE_UNAVAILABLE');
    expect((await studentRow(studentId))!.userId).toBeUndefined();
    expect((await as(w.owner.token).post(linkUrl(w, studentId, '/resend'))).status).toBe(409);

    await Organization.updateOne({ _id: w.organization._id }, { $set: { status: OrganizationStatus.ARCHIVED } });
    expect((await accept(token, personToken)).body.code).toBe('STUDENT_LINK_INSTITUTE_UNAVAILABLE');
    expect((await decline(token, personToken)).status).toBe(200);
  });

  it('[TC-QA6B-STU-018] cross-tenant: another institute cannot read, send, resend or revoke for this institute\'s student (404), and an outsider gets 403', async () => {
    const { studentId } = await invitedStudent(world, 'consent-tenant');
    const otherWorld = await createInstituteWorld();
    for (const path of [linkUrl(otherWorld, studentId), linkUrl(otherWorld, studentId, '/resend'), linkUrl(otherWorld, studentId, '/revoke')]) {
      const res = path.endsWith('link-invitation') ? await as(otherWorld.owner.token).get(path) : await as(otherWorld.owner.token).post(path);
      expect(res.status).toBe(404);
    }
    expect((await as(otherWorld.owner.token).post(linkUrl(otherWorld, studentId))).status).toBe(404);
    expect((await as(world.outsider.token).get(linkUrl(world, studentId))).status).toBe(403);
    expect((await InstituteStudentLinkInvitation.findOne({ studentId }).lean())!.status).toBe('pending');
  });

  it('[TC-QA6B-STU-019] the invitation stops working when the institute changes the student\'s email after sending (409 not usable)', async () => {
    const { personToken, studentId, token } = await invitedStudent(world, 'consent-email-change');
    expect((await as(world.owner.token).put(`${world.base}/students/${studentId}`, { email: `changed-${studentId}@qa.example.com` })).status).toBe(200);
    const res = await accept(token, personToken);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('STUDENT_LINK_INVITATION_NOT_USABLE');
    expect((await studentRow(studentId))!.userId).toBeUndefined();
  });

  it('[TC-QA6B-STU-020] an unknown or malformed token is 404 / 400 and reveals nothing', async () => {
    expect((await api().get(pub('a'.repeat(64)))).status).toBe(404);
    expect((await api().get(pub('not-a-token'))).status).toBe(400);
    const someone = await createUser({ label: 'consent-unknown' });
    expect((await accept('b'.repeat(64), await tokenFor(someone))).status).toBe(404);
  });
});

export type { Json };
