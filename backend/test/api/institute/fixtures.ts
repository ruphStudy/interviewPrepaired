/**
 * Shared fixtures for the institute API suites (QA Phase 2, group I).
 *
 * Everything here goes through the real HTTP API where the API offers the operation
 * (branches, courses, batches, students, trainer assignments, question sets,
 * templates, interview assignments). Only things the API cannot do for a test
 * (memberships of pre-existing users, institute interview credits, whose grant route
 * needs a Super Admin who is also a member: QA-BL-018) are set up through the models
 * or services directly.
 */
import { IUser } from '../../../src/models/user.model';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { organizationInterviewCreditService } from '../../../src/services/OrganizationInterviewCreditService';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUser, tokenFor } from '../helpers/factories';
import { OrganizationProvisioningAudit } from '../../../src/models/OrganizationProvisioningAudit.model';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Actor {
  user: IUser;
  token: string;
  membership?: IOrganizationMember;
}

export interface InstituteWorld {
  organization: IOrganization;
  orgId: string;
  base: string;
  owner: Actor;
  admin: Actor;
  trainer: Actor;
  recruiter: Actor;
  member: Actor;
  outsider: Actor;
  superAdmin: Actor;
}

async function memberActor(organization: IOrganization, label: string, role: OrganizationMemberRole): Promise<Actor> {
  const user = await createUser({ label });
  const membership = await addMember(organization, user, role);
  return { user, token: await tokenFor(user), membership };
}

/** An institute with one member of every organization role, plus an outsider and a Super Admin who is not a member. */
export async function createInstituteWorld(options: { status?: OrganizationStatus; type?: OrganizationType } = {}): Promise<InstituteWorld> {
  const { organization, owner, ownerMember } = await createOrganization({ type: options.type ?? OrganizationType.INSTITUTE, status: options.status });
  const orgId = organization._id.toString();
  const outsiderUser = await createUser({ label: 'outsider' });
  const superAdminUser = await createUser({ label: 'super-admin', role: 'admin' });
  return {
    organization,
    orgId,
    base: `/api/v1/organizations/${orgId}`,
    owner: { user: owner, token: await tokenFor(owner), membership: ownerMember },
    admin: await memberActor(organization, 'inst-admin', OrganizationMemberRole.ADMIN),
    trainer: await memberActor(organization, 'inst-trainer', OrganizationMemberRole.TRAINER),
    recruiter: await memberActor(organization, 'inst-recruiter', OrganizationMemberRole.RECRUITER),
    member: await memberActor(organization, 'inst-member', OrganizationMemberRole.MEMBER),
    outsider: { user: outsiderUser, token: await tokenFor(outsiderUser) },
    superAdmin: { user: superAdminUser, token: await tokenFor(superAdminUser) },
  };
}

/**
 * QA-BL-009 (QA-5C): an institute links directly only accounts it created for a student. Tests that need a linked
 * student with a ready-made account record that provenance (exactly what POST /students writes when it creates the
 * account) instead of going through the emailed set-up flow. A person's own account (no provenance) is never linked.
 */
export async function markAccountProvisionedBy(world: { organization: IOrganization }, user: IUser): Promise<IUser> {
  await OrganizationProvisioningAudit.create({
    action: 'student_account_provisioned',
    status: 'success',
    organizationId: world.organization._id,
    targetUserId: user._id,
  });
  return user;
}

/** A user account the institute created for a student (see markAccountProvisionedBy). */
export async function createInstituteProvisionedUser(world: { organization: IOrganization }, options: Parameters<typeof createUser>[0] = {}): Promise<IUser> {
  return markAccountProvisionedBy(world, await createUser(options));
}

export async function addTrainer(world: InstituteWorld, label = 'extra-trainer'): Promise<Actor> {
  return memberActor(world.organization, label, OrganizationMemberRole.TRAINER);
}

/** POST/PUT/GET/DELETE helpers bound to a token. */
export const as = (token: string) => ({
  get: (path: string) => api().get(path).set(authHeader(token)),
  post: (path: string, body: object = {}) => api().post(path).set(authHeader(token)).send(body),
  put: (path: string, body: object = {}) => api().put(path).set(authHeader(token)).send(body),
  del: (path: string) => api().delete(path).set(authHeader(token)),
});

async function created(res: { status: number; body: Json }, key: string): Promise<Json> {
  if (res.status !== 201) {
    throw new Error(`Expected 201 creating ${key}, got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body.data[key];
}

export async function createBranch(world: InstituteWorld, body: Json = {}): Promise<Json> {
  return created(await as(world.owner.token).post(`${world.base}/branches`, { name: 'QA Branch', ...body }), 'branch');
}

export async function createCourse(world: InstituteWorld, body: Json = {}): Promise<Json> {
  return created(await as(world.owner.token).post(`${world.base}/courses`, { name: 'QA Course', ...body }), 'course');
}

export async function createBatch(world: InstituteWorld, courseId: string, body: Json = {}): Promise<Json> {
  return created(await as(world.owner.token).post(`${world.base}/batches`, { name: 'QA Batch', courseId, ...body }), 'batch');
}

export async function createStudent(world: InstituteWorld, body: Json = {}): Promise<Json> {
  return created(await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Qa', lastName: 'Student', ...body }), 'student');
}

/** A trainer assignment to one batch or one course, through the API. */
export async function assignTrainer(world: InstituteWorld, trainer: Actor, target: { batchId?: string; courseId?: string }): Promise<Json> {
  const res = await as(world.owner.token).post(`${world.base}/trainers/${trainer.membership!._id}/assignments`, target);
  return created(res, 'assignment');
}

/** An organization question set and an active interview template scoped to a batch (or course). */
export async function createTemplate(
  world: InstituteWorld,
  scope: { batchId?: string; courseId?: string },
  options: { name?: string; questions?: string[] } = {}
): Promise<{ questionSetId: string; templateId: string }> {
  const questions = options.questions ?? ['What is a closure in JavaScript?', 'Explain how REST APIs use HTTP verbs.'];
  const qs = await as(world.owner.token).post(`${world.base}/question-sets`, {
    name: 'QA Question Set',
    questions: questions.map((questionText) => ({ questionText })),
  });
  const questionSet = await created(qs, 'questionSet');
  const tpl = await as(world.owner.token).post(`${world.base}/interview-templates`, {
    name: options.name ?? 'QA Placement Template',
    questionSetId: questionSet.id,
    ...scope,
  });
  const template = await created(tpl, 'template');
  return { questionSetId: questionSet.id, templateId: template.id };
}

/** Assigns the template to the given students through the API and returns the assignment id per student. */
export async function assignInterview(world: InstituteWorld, templateId: string, studentIds: string[], extra: Json = {}): Promise<string[]> {
  const res = await as(world.owner.token).post(`${world.base}/interview-assignments`, { templateId, studentIds, ...extra });
  if (res.status !== 200 || res.body.data.assigned !== studentIds.length) {
    throw new Error(`Interview assignment failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.results.map((r: Json) => r.assignmentId as string);
}

/** Institute interview credits (QA-BL-018: the grant route needs a Super Admin who is also a member, so tests grant through the ledger service). */
export async function grantInstituteCredits(world: InstituteWorld, amount: number): Promise<void> {
  await organizationInterviewCreditService.grantCredits({ organizationId: world.orgId, amount, description: 'QA test grant' });
}

export async function instituteCreditBalance(world: InstituteWorld): Promise<number> {
  return organizationInterviewCreditService.getBalance(world.orgId);
}

export const ids = (rows: Json[], key = 'id'): string[] => rows.map((r) => r[key] as string).sort();
