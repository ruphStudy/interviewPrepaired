/**
 * QA Phase 2D — review fixes for the employer candidate-access, closed-job and anonymization policies.
 *
 *  - QA-BL-135 (M13): the collaboration inbox (mentions, notifications) stays on organization:view, but a role without
 *    candidates:view (plain member, or a recruiter later demoted) receives no candidate-derived content (note body,
 *    candidate name); new mentions and collaborator assignments targeting such a member are refused (400
 *    TARGET_LACKS_CANDIDATE_ACCESS).
 *  - QA-BL-136 (M09): a CLOSED job also freezes its JD AI pipeline (no provider call), its hiring team and its
 *    workflow-rule create/edit (409 JOB_CLOSED). Reads continue; archiving a workflow rule stays allowed.
 *  - QA-BL-137 (M10): an anonymized candidate cannot be edited (409 CANDIDATE_ANONYMIZED), and a repeat privacy
 *    deletion always sweeps the row's current non-placeholder identifiers from related records.
 *
 * Real records over HTTP against the in-memory database; AI goes to this file's own local OpenAI mock (loopback only).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { addMember, createUserWithToken } from '../helpers/factories';
import { as, companyWithStaff, CompanyContext, createCandidateViaApi, createJobViaApi, JD_TEXT, setJobStatus, testEmail } from './fixtures';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';
import OrganizationMember from '../../../src/models/OrganizationMember.model';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerJobApplicationNote from '../../../src/models/EmployerJobApplicationNote.model';
import EmployerJobApplicationCollaborator from '../../../src/models/EmployerJobApplicationCollaborator.model';
import EmployerCollaborationNotification from '../../../src/models/EmployerCollaborationNotification.model';
import EmployerJobHiringTeamMember from '../../../src/models/EmployerJobHiringTeamMember.model';
import EmployerHiringWorkflowRule from '../../../src/models/EmployerHiringWorkflowRule.model';
import EmployerJobDescriptionAnalysis from '../../../src/models/EmployerJobDescriptionAnalysis.model';
import { deletionPlaceholderEmail } from '../../../src/utils/deletionPlaceholder';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface OpenAIMock {
  baseURL: string;
  calls: Array<{ method: string; path: string }>;
  addFixture(f: { match?: RegExp | string; content?: unknown; status?: number; error?: string }): void;
  reset(): void;
  close(): Promise<void>;
}

let mock: OpenAIMock;
let previousBase: string | undefined;
beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});

const aiCalls = () => mock.calls.filter((c) => c.path === '/v1/chat/completions').length;

const ANALYSIS = {
  jobTitle: 'Backend Engineer',
  summary: 'Builds Node.js services.',
  rolePurpose: 'Own the API platform.',
  responsibilities: ['Build APIs'],
  requirements: { mandatory: ['3+ years Node.js'], preferred: [] },
  experience: { minYears: 3, maxYears: null, description: '3+ years' },
  education: [],
  domainKnowledge: [],
  technicalKeywords: ['Node.js'],
  toolsTechnologies: [],
  softSkillKeywords: [],
  location: null,
  workplaceType: null,
  employmentType: null,
  compensation: null,
  confidence: { overall: 0.9, ambiguousSections: [] },
};

const CANDIDATE_FIRST = 'Marisol';
const CANDIDATE_LAST = 'Okonkwo';
const NOTE_BODY = 'Marisol answered the caching question very well.';

async function applicationFor(ctx: CompanyContext): Promise<{ applicationId: string; candidateId: string; jobId: string }> {
  const candidateId = await createCandidateViaApi(ctx, { firstName: CANDIDATE_FIRST, lastName: CANDIDATE_LAST, email: testEmail('p2d-rf-cand') });
  const jobId = await createJobViaApi(ctx, { title: 'QA Review Fix Role' });
  const application = await EmployerJobApplication.create({
    organizationId: ctx.organization._id,
    jobId,
    candidateId,
    status: EmployerJobApplicationStatus.SCREENING,
    appliedAt: new Date(),
    createdByMembershipId: ctx.staff.owner.member._id,
  });
  return { applicationId: application._id.toString(), candidateId, jobId };
}

describe('QA-BL-135 — the collaboration inbox withholds candidate data from roles without candidates:view', () => {
  it('[TC-EMP-P2D-RF-001] mentioning a plain member is refused 400 TARGET_LACKS_CANDIDATE_ACCESS and nothing is written; mentioning a recruiter still works', async () => {
    const ctx = await companyWithStaff();
    const { applicationId } = await applicationFor(ctx);
    const url = `${ctx.base}/applications/${applicationId}/notes`;

    const refused = await api()
      .post(url)
      .set(as(ctx.staff.owner))
      .send({ body: NOTE_BODY, mentionMembershipIds: [ctx.staff.recruiter.member._id.toString(), ctx.staff.member.member._id.toString()] });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('TARGET_LACKS_CANDIDATE_ACCESS');
    expect(await EmployerJobApplicationNote.countDocuments({ applicationId })).toBe(0);
    expect(await EmployerCollaborationNotification.countDocuments({ applicationId })).toBe(0);

    // Every role that holds candidates:view is still a valid target.
    const ok = await api()
      .post(url)
      .set(as(ctx.staff.owner))
      .send({ body: NOTE_BODY, mentionMembershipIds: ['recruiter', 'trainer', 'admin'].map((r) => ctx.staff[r as 'recruiter'].member._id.toString()) });
    expect(ok.status).toBe(201);
    expect(ok.body.data.note.mentions).toHaveLength(3);
  });

  it('[TC-EMP-P2D-RF-002] adding a plain member as an application collaborator is refused 400 TARGET_LACKS_CANDIDATE_ACCESS; a recruiter can still be added', async () => {
    const ctx = await companyWithStaff();
    const { applicationId } = await applicationFor(ctx);
    const url = `${ctx.base}/applications/${applicationId}/collaborators`;

    for (const method of ['post', 'put'] as const) {
      const res = await api()[method](url).set(as(ctx.staff.recruiter)).send({ membershipId: ctx.staff.member.member._id.toString(), collaborationRole: 'observer' });
      expect({ method, status: res.status, code: res.body.code }).toEqual({ method, status: 400, code: 'TARGET_LACKS_CANDIDATE_ACCESS' });
    }
    expect(await EmployerJobApplicationCollaborator.countDocuments({ applicationId })).toBe(0);
    expect(await EmployerCollaborationNotification.countDocuments({ applicationId })).toBe(0);

    const ok = await api().post(url).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.recruiter.member._id.toString(), collaborationRole: 'reviewer' });
    expect(ok.status).toBe(200);
  });

  it('[TC-EMP-P2D-RF-003] a recruiter sees note body and candidate name in mentions and notifications; once demoted to member the same items are kept but redacted (candidateDetailsRestricted)', async () => {
    const ctx = await companyWithStaff();
    const { applicationId, candidateId } = await applicationFor(ctx);
    const person = await createUserWithToken({ label: 'p2d-rf-recruiter' });
    const membership = await addMember(ctx.organization, person.user, OrganizationMemberRole.RECRUITER);
    const h = as(person);

    await api()
      .post(`${ctx.base}/applications/${applicationId}/notes`)
      .set(as(ctx.staff.owner))
      .send({ body: NOTE_BODY, mentionMembershipIds: [membership._id.toString()] })
      .expect(201);
    await api()
      .post(`${ctx.base}/applications/${applicationId}/collaborators`)
      .set(as(ctx.staff.owner))
      .send({ membershipId: membership._id.toString(), collaborationRole: 'interviewer' })
      .expect(200);

    // Recruiter: unchanged, full context.
    const mentions = await api().get(`${ctx.base}/collaboration/mentions`).set(h).expect(200);
    expect(mentions.body.data.mentions).toHaveLength(1);
    expect(mentions.body.data.mentions[0]).toMatchObject({ applicationId, body: NOTE_BODY, candidate: { firstName: CANDIDATE_FIRST, lastName: CANDIDATE_LAST } });
    expect(mentions.body.data.mentions[0].candidateDetailsRestricted).toBeUndefined();
    const notifications = await api().get(`${ctx.base}/collaboration/notifications`).set(h).expect(200);
    expect(notifications.body.data.notifications).toHaveLength(2);
    for (const n of notifications.body.data.notifications) {
      expect(n.candidate).toEqual({ id: candidateId, firstName: CANDIDATE_FIRST, lastName: CANDIDATE_LAST });
      expect(n.candidateDetailsRestricted).toBeUndefined();
    }

    // Demoted to a plain member: the items stay (they can see they were mentioned/assigned) but carry no candidate data.
    await OrganizationMember.updateOne({ _id: membership._id }, { $set: { role: OrganizationMemberRole.MEMBER } });
    const restrictedMentions = await api().get(`${ctx.base}/collaboration/mentions`).set(h).expect(200);
    expect(restrictedMentions.body.data.pagination.total).toBe(1);
    const m = restrictedMentions.body.data.mentions[0];
    expect(m).toMatchObject({ applicationId, jobTitle: 'QA Review Fix Role', candidateDetailsRestricted: true, author: { membershipId: ctx.staff.owner.member._id.toString() } });
    expect(m.body).toBeUndefined();
    expect(m.candidate).toBeUndefined();

    const restricted = await api().get(`${ctx.base}/collaboration/notifications`).set(h).expect(200);
    expect(restricted.body.data.unreadCount).toBe(2);
    expect(restricted.body.data.notifications.map((n: { type: string }) => n.type).sort()).toEqual(['collaborator_assigned', 'note_mention']);
    for (const n of restricted.body.data.notifications) {
      expect(n.candidateDetailsRestricted).toBe(true);
      expect(n.candidate).toBeUndefined();
    }
    for (const body of [restrictedMentions.body, restricted.body]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain(CANDIDATE_FIRST);
      expect(text).not.toContain(CANDIDATE_LAST);
      expect(text).not.toContain(candidateId);
      expect(text).not.toContain('caching question');
    }
    // The member can still clear their inbox.
    await api().post(`${ctx.base}/collaboration/notifications/read-all`).set(h).expect(200);
  });
});

describe('QA-BL-136 — a closed job freezes its JD AI pipeline, hiring team and workflow-rule edits', () => {
  let ctx: CompanyContext;
  beforeAll(async () => {
    ctx = await companyWithStaff();
  });
  beforeEach(() => {
    mock.reset();
    mock.addFixture({ match: /job description analyst/, content: ANALYSIS });
  });

  async function jobWithJd(): Promise<{ jobId: string; url: string }> {
    const jobId = await createJobViaApi(ctx);
    const res = await api().post(`${ctx.base}/jobs/${jobId}/jd`).set(as(ctx.staff.owner)).send({ rawText: JD_TEXT, sourceType: 'pasted' });
    if (res.status !== 201) throw new Error(`jd create failed ${res.status}`);
    await setJobStatus(ctx, jobId, 'open');
    return { jobId, url: `${ctx.base}/jobs/${jobId}/jd` };
  }

  it('[TC-EMP-P2D-RF-004] analyze, extract skills, generate competencies and finalize on a closed job are 409 JOB_CLOSED with no AI provider call and nothing stored; reads continue', async () => {
    // Positive control: the mock is wired, an open job's analysis calls the provider once.
    const open = await jobWithJd();
    expect((await api().post(`${open.url}/analyze`).set(as(ctx.staff.recruiter))).status).toBe(200);
    expect(aiCalls()).toBe(1);
    mock.reset();

    const { jobId, url } = await jobWithJd();
    await setJobStatus(ctx, jobId, 'closed');
    for (const step of ['analyze', 'skills/extract', 'competencies/generate', 'intelligence/finalize']) {
      for (const who of [ctx.staff.owner, ctx.staff.recruiter]) {
        // eslint-disable-next-line no-await-in-loop
        const res = await api().post(`${url}/${step}`).set(as(who));
        expect({ step, status: res.status, code: res.body.code }).toEqual({ step, status: 409, code: 'JOB_CLOSED' });
      }
    }
    expect(aiCalls()).toBe(0);
    expect(await EmployerJobDescriptionAnalysis.countDocuments({ jobId })).toBe(0);
    expect((await api().get(url).set(as(ctx.staff.member))).status).toBe(200);
  });

  it('[TC-EMP-P2D-RF-005] hiring-team add, role change and removal on a closed job are 409 JOB_CLOSED and the team is unchanged; the team stays readable', async () => {
    const jobId = await createJobViaApi(ctx);
    await setJobStatus(ctx, jobId, 'open');
    const base = `${ctx.base}/jobs/${jobId}/hiring-team`;
    const added = await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.recruiter.member._id.toString(), role: 'hiring_manager' });
    expect(added.status).toBe(201);
    const teamMemberId = added.body.data.teamMember.id;
    await setJobStatus(ctx, jobId, 'closed');

    const attempts = [
      await api().post(base).set(as(ctx.staff.owner)).send({ membershipId: ctx.staff.trainer.member._id.toString(), role: 'interviewer' }),
      await api().put(`${base}/${teamMemberId}`).set(as(ctx.staff.owner)).send({ role: 'viewer' }),
      await api().delete(`${base}/${teamMemberId}`).set(as(ctx.staff.owner)),
    ];
    for (const res of attempts) {
      expect({ status: res.status, code: res.body.code }).toEqual({ status: 409, code: 'JOB_CLOSED' });
    }
    const rows = await EmployerJobHiringTeamMember.find({ jobId }).lean();
    expect(rows.map((r) => r.role)).toEqual(['hiring_manager']);
    expect((await api().get(base).set(as(ctx.staff.member))).status).toBe(200);
  });

  it('[TC-EMP-P2D-RF-006] workflow-rule create and edit on a closed job are 409 JOB_CLOSED; archiving an existing rule (switching automation off) is still allowed; rules stay readable', async () => {
    const jobId = await createJobViaApi(ctx);
    await setJobStatus(ctx, jobId, 'open');
    const url = `${ctx.base}/jobs/${jobId}/workflow-rules`;
    const rule = { name: 'Notify team', trigger: 'report_ready', actions: [{ type: 'notify_hiring_team' }] };
    const created = await api().post(url).set(as(ctx.staff.recruiter)).send(rule);
    expect(created.status).toBe(201);
    const ruleId = created.body.data.id;
    await setJobStatus(ctx, jobId, 'closed');

    const create = await api().post(url).set(as(ctx.staff.recruiter)).send({ ...rule, name: 'After close' });
    expect({ status: create.status, code: create.body.code }).toEqual({ status: 409, code: 'JOB_CLOSED' });
    const edit = await api().patch(`${url}/${ruleId}`).set(as(ctx.staff.recruiter)).send({ name: 'Renamed after close' });
    expect({ status: edit.status, code: edit.body.code }).toEqual({ status: 409, code: 'JOB_CLOSED' });
    expect(await EmployerHiringWorkflowRule.countDocuments({ jobId })).toBe(1);
    expect((await EmployerHiringWorkflowRule.findById(ruleId).lean())!.name).toBe('Notify team');

    expect((await api().get(url).set(as(ctx.staff.member))).status).toBe(200);
    const archived = await api().post(`${url}/${ruleId}/archive`).set(as(ctx.staff.recruiter));
    expect(archived.status).toBe(200);
    expect((await EmployerHiringWorkflowRule.findById(ruleId).lean())).toMatchObject({ status: 'archived', enabled: false });
  });
});

describe('QA-BL-137 — anonymized candidates are read-only and a repeat deletion sweeps re-added identifiers', () => {
  it('[TC-EMP-P2D-RF-007] PUT on an anonymized candidate is 409 CANDIDATE_ANONYMIZED for every editor role and the placeholders stay; a non-anonymized candidate is still editable', async () => {
    const ctx = await companyWithStaff();
    const id = await createCandidateViaApi(ctx, { email: testEmail('p2d-rf-anon') });
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner))).status).toBe(200);

    for (const who of [ctx.staff.owner, ctx.staff.admin, ctx.staff.recruiter]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await api().put(`${ctx.base}/candidates/${id}`).set(as(who)).send({ firstName: 'Real', lastName: 'Person', email: testEmail('p2d-rf-readd'), phone: '+1 555 010 4242' });
      expect({ status: res.status, code: res.body.code }).toEqual({ status: 409, code: 'CANDIDATE_ANONYMIZED' });
    }
    const stored = (await EmployerCandidate.findById(id).lean())!;
    expect(stored).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate', email: deletionPlaceholderEmail(id) });
    expect(stored.phone).toBeUndefined();
    const read = await api().get(`${ctx.base}/candidates/${id}`).set(as(ctx.staff.recruiter));
    expect(read.body.data.candidate).toMatchObject({ anonymized: true });

    const live = await createCandidateViaApi(ctx, { email: testEmail('p2d-rf-live') });
    expect((await api().put(`${ctx.base}/candidates/${live}`).set(as(ctx.staff.recruiter)).send({ headline: 'Staff Engineer' })).status).toBe(200);
  });

  it('[TC-EMP-P2D-RF-008] a repeat privacy deletion removes personal data written back onto an already-anonymized row from related records, without redacting the placeholder words', async () => {
    const ctx = await companyWithStaff();
    const { applicationId, candidateId, jobId } = await applicationFor(ctx);
    expect((await api().delete(`${ctx.base}/candidates/${candidateId}/privacy`).set(as(ctx.staff.owner))).status).toBe(200);
    const first = (await EmployerCandidate.findById(candidateId).lean())!;
    expect(first.anonymizedAt).toBeInstanceOf(Date);

    // Personal data written back by a path other than PUT (e.g. a write made before the edit guard existed), and a
    // recruiter note that names the person again.
    const readdedEmail = testEmail('p2d-rf-readded');
    await EmployerCandidate.updateOne({ _id: candidateId }, { $set: { firstName: 'Ingrid', lastName: 'Vasquez', email: readdedEmail, phone: '+1 555 010 3131' } });
    const note = await EmployerJobApplicationNote.create({
      organizationId: ctx.organization._id,
      applicationId,
      jobId,
      candidateId,
      body: `Called Ingrid Vasquez on +1 555 010 3131 and wrote to ${readdedEmail}. Deleted Candidate placeholder text stays.`,
      createdByMembershipId: ctx.staff.owner.member._id,
    });

    expect((await api().delete(`${ctx.base}/candidates/${candidateId}/privacy`).set(as(ctx.staff.owner))).status).toBe(200);
    const swept = (await EmployerJobApplicationNote.findById(note._id).lean())!.body;
    expect(swept).not.toContain('Ingrid');
    expect(swept).not.toContain('Vasquez');
    expect(swept).not.toContain(readdedEmail);
    expect(swept).not.toContain('555 010 3131');
    expect(swept).toContain('Deleted Candidate placeholder text stays.');

    const again = (await EmployerCandidate.findById(candidateId).lean())!;
    expect(again).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate', email: deletionPlaceholderEmail(candidateId) });
    expect(again.phone).toBeUndefined();
    expect(again.anonymizedAt!.getTime()).toBe(first.anonymizedAt!.getTime());
  });
});
