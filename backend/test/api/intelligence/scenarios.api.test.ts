/**
 * QA Phase 2 (group H, M12) — hiring-interview scenario definitions (28A):
 * CRUD, status lifecycle, validation against the interview's own rubric,
 * role permissions and cross-tenant isolation, all asserted against the
 * persisted EmployerInterviewScenario rows.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import Organization, { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerInterviewScenario from '../../../src/models/EmployerInterviewScenario.model';
import { createHiringInterview, createPracticeInterviewInOrg, HiringInterviewFixture, COMPETENCIES } from './fixtures';

const base = (orgId: string, interviewId: string) => `/api/v1/organizations/${orgId}/interviews/${interviewId}/scenarios`;

const validScenario = () => ({
  title: 'Production incident on checkout',
  description: 'Checkout latency doubled after a deploy; walk through triage.',
  category: 'incident',
  difficulty: 'medium',
  context: { situation: 'p95 latency doubled', candidateRole: 'On-call engineer', constraints: ['No rollback for 30 minutes', 'No rollback for 30 minutes'] },
  targetCompetencies: [COMPETENCIES[0], COMPETENCIES[2]],
  objectives: ['Identify the regression'],
  successEvidence: ['Uses metrics'],
  failureSignals: ['Guesses without data'],
});

let org: IOrganization;
let ownerMember: IOrganizationMember;
let ownerToken: string;
let recruiterToken: string;
let trainerToken: string;
let memberToken: string;
let hiring: HiringInterviewFixture;
let otherOrg: IOrganization;
let otherOwnerToken: string;
let otherHiring: HiringInterviewFixture;

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerMember = a.ownerMember;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'scn-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const trainer = await createUserWithToken({ label: 'scn-trainer' });
  await addMember(org, trainer.user, OrganizationMemberRole.TRAINER);
  trainerToken = trainer.token;
  const member = await createUserWithToken({ label: 'scn-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  hiring = await createHiringInterview(org, ownerMember);

  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
  otherHiring = await createHiringInterview(otherOrg, b.ownerMember);
});

describe('Scenario CRUD and lifecycle', () => {
  let scenarioId: string;

  it('[TC-SCN-001] owner creates a draft scenario; ids are resolved server-side and arrays are deduped', async () => {
    const res = await api()
      .post(base(org._id.toString(), hiring.interviewId))
      .set(authHeader(ownerToken))
      .send({ ...validScenario(), organizationId: otherOrg._id.toString(), jobId: new Types.ObjectId().toString() })
      .expect(201);
    const data = res.body.data;
    expect(data).toMatchObject({
      status: 'draft',
      interviewId: hiring.interviewId,
      applicationId: hiring.applicationId,
      jobId: hiring.jobId,
      blueprintId: hiring.blueprintId,
      rubricId: hiring.rubricId,
      scenarioVersion: 'scenario-v1',
      targetCompetencies: [COMPETENCIES[0], COMPETENCIES[2]],
    });
    expect(data.context.constraints).toEqual(['No rollback for 30 minutes']);
    scenarioId = data.id;
    const row = await EmployerInterviewScenario.findById(scenarioId).lean();
    expect(row?.organizationId.toString()).toBe(org._id.toString());
    expect(row?.createdByMembershipId.toString()).toBe(ownerMember._id.toString());
  });

  it('[TC-SCN-002] recruiter and trainer (interviews:manage) can create; list is newest first and complete', async () => {
    await api().post(base(org._id.toString(), hiring.interviewId)).set(authHeader(recruiterToken)).send({ ...validScenario(), title: 'Recruiter scenario' }).expect(201);
    await api().post(base(org._id.toString(), hiring.interviewId)).set(authHeader(trainerToken)).send({ ...validScenario(), title: 'Trainer scenario' }).expect(201);
    const list = await api().get(base(org._id.toString(), hiring.interviewId)).set(authHeader(memberToken)).expect(200);
    const titles = list.body.data.scenarios.map((s: { title: string }) => s.title);
    expect(titles).toEqual(['Trainer scenario', 'Recruiter scenario', 'Production incident on checkout']);
    expect(await EmployerInterviewScenario.countDocuments({ interviewId: hiring.interview._id })).toBe(3);
  });

  it('[TC-SCN-003] member (view only) can read a scenario but cannot create, update or archive', async () => {
    await api().get(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(memberToken)).expect(200);
    await api().post(base(org._id.toString(), hiring.interviewId)).set(authHeader(memberToken)).send(validScenario()).expect(403);
    await api().patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(memberToken)).send({ title: 'x' }).expect(403);
    await api().post(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}/archive`).set(authHeader(memberToken)).expect(403);
    const row = await EmployerInterviewScenario.findById(scenarioId).lean();
    expect(row?.title).toBe('Production incident on checkout');
    expect(row?.status).toBe('draft');
  });

  it('[TC-SCN-004] draft content is editable and the edit is persisted', async () => {
    const res = await api()
      .patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`)
      .set(authHeader(recruiterToken))
      .send({ title: 'Checkout incident (edited)', difficulty: 'hard' })
      .expect(200);
    expect(res.body.data).toMatchObject({ title: 'Checkout incident (edited)', difficulty: 'hard', status: 'draft' });
    const row = await EmployerInterviewScenario.findById(scenarioId).lean();
    expect(row?.title).toBe('Checkout incident (edited)');
    expect(row?.difficulty).toBe('hard');
  });

  it('[TC-SCN-005] draft -> ready, then content edits are rejected with 400 and nothing changes', async () => {
    await api().patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(ownerToken)).send({ status: 'ready' }).expect(200);
    const res = await api().patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(ownerToken)).send({ title: 'Too late' }).expect(400);
    expect(res.body.message).toBe('Scenario is not editable in its current status');
    expect((await EmployerInterviewScenario.findById(scenarioId).lean())?.title).toBe('Checkout incident (edited)');
  });

  it('[TC-SCN-006] status may only move draft -> ready here (ready -> draft and -> archived via PATCH are 400)', async () => {
    await api().patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(ownerToken)).send({ status: 'draft' }).expect(400);
    await api().patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(ownerToken)).send({ status: 'archived' }).expect(400);
    expect((await EmployerInterviewScenario.findById(scenarioId).lean())?.status).toBe('ready');
  });

  it('[TC-SCN-007] archive is terminal and idempotent; a second archive returns the same archived row', async () => {
    const first = await api().post(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}/archive`).set(authHeader(ownerToken)).expect(200);
    const second = await api().post(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}/archive`).set(authHeader(ownerToken)).expect(200);
    expect(first.body.data.status).toBe('archived');
    expect(second.body.data).toMatchObject({ id: scenarioId, status: 'archived' });
    await api().patch(`${base(org._id.toString(), hiring.interviewId)}/${scenarioId}`).set(authHeader(ownerToken)).send({ status: 'ready' }).expect(400);
  });
});

describe('Scenario validation', () => {
  const post = (body: Record<string, unknown>) => api().post(base(org._id.toString(), hiring.interviewId)).set(authHeader(ownerToken)).send(body);

  it('[TC-SCN-008] rejects each invalid field with 400 and the exact message, writing nothing', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ title: '' }, 'title is required'],
      [{ title: 'x'.repeat(201) }, 'title cannot exceed 200 characters'],
      [{ description: '   ' }, 'description is required'],
      [{ category: 'gossip' }, 'A valid category is required'],
      [{ difficulty: 'extreme' }, 'A valid difficulty is required'],
      [{ context: { candidateRole: 'Engineer' } }, 'context.situation is required'],
      [{ context: { situation: 'Outage' } }, 'context.candidateRole is required'],
      [{ targetCompetencies: [] }, 'At least one targetCompetency is required'],
      [{ targetCompetencies: ['Mind Reading'] }, 'Unknown competency: Mind Reading'],
    ];
    const before = await EmployerInterviewScenario.countDocuments({});
    for (const [patch, message] of cases) {
      const res = await post({ ...validScenario(), ...patch });
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message });
    }
    expect(await EmployerInterviewScenario.countDocuments({})).toBe(before);
  });

  it('[TC-SCN-009] malformed interview or scenario ids are 400 validation errors, never 500', async () => {
    await api().get(base(org._id.toString(), 'not-an-id')).set(authHeader(ownerToken)).expect(400);
    await api().get(`${base(org._id.toString(), hiring.interviewId)}/not-an-id`).set(authHeader(ownerToken)).expect(400);
  });

  it('[TC-SCN-010] a non-hiring (practice) interview in the same org is 404, never reachable through scenario routes', async () => {
    const practice = await createPracticeInterviewInOrg(org, new Types.ObjectId());
    await api().get(base(org._id.toString(), practice._id.toString())).set(authHeader(ownerToken)).expect(404);
    await api().post(base(org._id.toString(), practice._id.toString())).set(authHeader(ownerToken)).send(validScenario()).expect(404);
  });

  it('[TC-SCN-011] an interview whose rubric is missing returns 409 (chain not ready) and creates nothing', async () => {
    const noRubric = await createHiringInterview(org, ownerMember, { withoutRubric: true });
    const res = await api().post(base(org._id.toString(), noRubric.interviewId)).set(authHeader(ownerToken)).send(validScenario()).expect(409);
    expect(res.body.message).toBe('Interview evaluation rubric is not ready');
    expect(await EmployerInterviewScenario.countDocuments({ interviewId: noRubric.interview._id })).toBe(0);
  });

  it('[TC-SCN-012] an unknown scenario id under a real interview is 404', async () => {
    await api().get(`${base(org._id.toString(), hiring.interviewId)}/${new Types.ObjectId().toString()}`).set(authHeader(ownerToken)).expect(404);
  });
});

describe('Scenario isolation and organization state', () => {
  it('[TC-SCN-013] org B owner cannot list, read, edit or archive org A scenarios through either org path', async () => {
    const created = await api().post(base(org._id.toString(), hiring.interviewId)).set(authHeader(ownerToken)).send({ ...validScenario(), title: 'Isolation target' }).expect(201);
    const id = created.body.data.id;
    // Through org A's path: not a member.
    await api().get(base(org._id.toString(), hiring.interviewId)).set(authHeader(otherOwnerToken)).expect(403);
    // Through org B's own path with org A's interview id: not found.
    await api().get(base(otherOrg._id.toString(), hiring.interviewId)).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${base(otherOrg._id.toString(), hiring.interviewId)}/${id}`).set(authHeader(otherOwnerToken)).expect(404);
    // Org B's own interview with org A's scenario id: not found.
    await api().patch(`${base(otherOrg._id.toString(), otherHiring.interviewId)}/${id}`).set(authHeader(otherOwnerToken)).send({ title: 'pwned' }).expect(404);
    await api().post(`${base(otherOrg._id.toString(), otherHiring.interviewId)}/${id}/archive`).set(authHeader(otherOwnerToken)).expect(404);
    const row = await EmployerInterviewScenario.findById(id).lean();
    expect(row?.title).toBe('Isolation target');
    expect(row?.status).toBe('draft');
  });

  it('[TC-SCN-014] a scenario cannot be read through a different interview of the same org', async () => {
    const second = await createHiringInterview(org, ownerMember);
    const created = await api().post(base(org._id.toString(), hiring.interviewId)).set(authHeader(ownerToken)).send(validScenario()).expect(201);
    await api().get(`${base(org._id.toString(), second.interviewId)}/${created.body.data.id}`).set(authHeader(ownerToken)).expect(404);
  });

  it('[TC-SCN-015] scenario routes are company-only: an institute organization gets 400', async () => {
    const inst = await createOrganization({ type: OrganizationType.INSTITUTE });
    const instToken = await tokenFor(inst.owner);
    const res = await api().get(base(inst.organization._id.toString(), new Types.ObjectId().toString())).set(authHeader(instToken)).expect(400);
    expect(res.body.message).toBe('This organization is not a company');
  });

  it('[TC-SCN-016] a suspended organization can still read scenarios but every write is 409', async () => {
    const s = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(s.owner);
    const fx = await createHiringInterview(s.organization, s.ownerMember);
    const created = await api().post(base(s.organization._id.toString(), fx.interviewId)).set(authHeader(token)).send(validScenario()).expect(201);
    await Organization.updateOne({ _id: s.organization._id }, { $set: { status: OrganizationStatus.SUSPENDED } });
    await api().get(base(s.organization._id.toString(), fx.interviewId)).set(authHeader(token)).expect(200);
    await api().post(base(s.organization._id.toString(), fx.interviewId)).set(authHeader(token)).send(validScenario()).expect(409);
    await api().post(`${base(s.organization._id.toString(), fx.interviewId)}/${created.body.data.id}/archive`).set(authHeader(token)).expect(409);
    expect(await EmployerInterviewScenario.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-SCN-017] concurrent creates of the same payload create two independent drafts (no shared state corruption)', async () => {
    const fx = await createHiringInterview(org, ownerMember);
    const [a, b] = await Promise.all([
      api().post(base(org._id.toString(), fx.interviewId)).set(authHeader(ownerToken)).send(validScenario()),
      api().post(base(org._id.toString(), fx.interviewId)).set(authHeader(ownerToken)).send(validScenario()),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.data.id).not.toBe(b.body.data.id);
    expect(await EmployerInterviewScenario.countDocuments({ interviewId: fx.interview._id })).toBe(2);
  });

  it('[TC-SCN-018] unauthenticated requests are 401', async () => {
    await api().get(base(org._id.toString(), hiring.interviewId)).expect(401);
  });
});
