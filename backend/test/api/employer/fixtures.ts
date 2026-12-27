/**
 * Shared fixtures for the employer (group F) API suites — QA Phase 2.
 * Everything goes through the real models / real HTTP app; nothing here mocks a service under test.
 */
import { api } from '../helpers/app';
import { createUser, createOrganization, addMember, tokenFor, authHeader, testEmail } from '../helpers/factories';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import { IUser } from '../../../src/models/user.model';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

export type StaffRole = 'owner' | 'admin' | 'recruiter' | 'trainer' | 'member';

export interface Staff {
  user: IUser;
  member: IOrganizationMember;
  token: string;
}

export interface CompanyContext {
  organization: IOrganization;
  orgId: string;
  base: string;
  staff: Record<StaffRole, Staff>;
  /** A verified user with no membership in this organization. */
  outsider: { user: IUser; token: string };
}

const ROLE_MAP: Record<Exclude<StaffRole, 'owner'>, OrganizationMemberRole> = {
  admin: OrganizationMemberRole.ADMIN,
  recruiter: OrganizationMemberRole.RECRUITER,
  trainer: OrganizationMemberRole.TRAINER,
  member: OrganizationMemberRole.MEMBER,
};

/** An organization (company by default) with one active member of every role, each with a real session token. */
export async function companyWithStaff(options: { type?: OrganizationType; status?: OrganizationStatus } = {}): Promise<CompanyContext> {
  const { organization, owner, ownerMember } = await createOrganization({ type: options.type ?? OrganizationType.COMPANY });
  const staff = { owner: { user: owner, member: ownerMember, token: await tokenFor(owner) } } as Record<StaffRole, Staff>;
  for (const role of Object.keys(ROLE_MAP) as Array<Exclude<StaffRole, 'owner'>>) {
    const user = await createUser({ label: `f-${role}` });
    const member = await addMember(organization, user, ROLE_MAP[role]);
    staff[role] = { user, member, token: await tokenFor(user) };
  }
  const outsiderUser = await createUser({ label: 'f-outsider' });
  if (options.status && options.status !== OrganizationStatus.ACTIVE) {
    organization.status = options.status;
    await organization.save();
  }
  const orgId = organization._id.toString();
  return {
    organization,
    orgId,
    base: `/api/v1/organizations/${orgId}`,
    staff,
    outsider: { user: outsiderUser, token: await tokenFor(outsiderUser) },
  };
}

export async function setOrgStatus(ctx: CompanyContext, status: OrganizationStatus): Promise<void> {
  ctx.organization.status = status;
  await ctx.organization.save();
}

export const as = (s: { token: string }) => authHeader(s.token);

export async function createJobViaApi(ctx: CompanyContext, body: Record<string, unknown> = {}, who: Staff = ctx.staff.owner): Promise<string> {
  const res = await api().post(`${ctx.base}/jobs`).set(as(who)).send({ title: 'QA Backend Engineer', ...body });
  if (res.status !== 201) throw new Error(`job create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.job.id as string;
}

export async function setJobStatus(ctx: CompanyContext, jobId: string, status: string): Promise<void> {
  const res = await api().post(`${ctx.base}/jobs/${jobId}/status`).set(as(ctx.staff.owner)).send({ status });
  if (res.status !== 200) throw new Error(`status ${status} failed: ${res.status} ${JSON.stringify(res.body)}`);
}

export async function createCandidateViaApi(ctx: CompanyContext, body: Record<string, unknown> = {}, who: Staff = ctx.staff.owner): Promise<string> {
  const res = await api()
    .post(`${ctx.base}/candidates`)
    .set(as(who))
    .send({ firstName: 'Quinn', lastName: 'Applicant', email: testEmail('f-cand'), ...body });
  if (res.status !== 201) throw new Error(`candidate create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.candidate.id as string;
}

/** A job description long enough for the 50-character minimum. */
export const JD_TEXT =
  'We are hiring a Backend Engineer to design and operate Node.js and TypeScript services on MongoDB. ' +
  'Must have: 3+ years with Node.js, REST API design, MongoDB. Nice to have: Kubernetes, AWS. ' +
  'You will build APIs, review code and mentor junior engineers.';

/** Build a CSV buffer from rows (header first). */
export function csv(rows: string[][]): Buffer {
  return Buffer.from(rows.map((r) => r.join(',')).join('\n') + '\n', 'utf8');
}

export { testEmail };
