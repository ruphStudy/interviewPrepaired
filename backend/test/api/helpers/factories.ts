/**
 * Deterministic test data factories for API tests (QA Phase 1).
 *
 * - Data goes through the real Mongoose models, so validators, hooks (password
 *   hashing) and unique indexes behave as in production.
 * - Emails are `<label>-<n>@qa.example.com` from a per-file counter: stable
 *   within a run, unique within a file, and on a reserved domain.
 * - Tokens are minted by the real AuthSessionService, exactly like login.
 * - The password below only ever exists in the per-file in-memory database.
 */
import crypto from 'crypto';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import { Types } from 'mongoose';
import { User, IUser } from '../../../src/models/user.model';
import Organization, { IOrganization } from '../../../src/models/Organization.model';
import OrganizationMember, { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerCandidate, { IEmployerCandidate } from '../../../src/models/EmployerCandidate.model';
import { authSessionService } from '../../../src/services/AuthSessionService';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { EmployerCandidateStatus } from '../../../src/constants/employerCandidate';

export const TEST_PASSWORD = 'Qa-Test-Passw0rd-1';

let counter = 0;
export const nextId = (): number => ++counter;
export const testEmail = (label: string): string => `${label}-${nextId()}@qa.example.com`;

export interface UserOptions {
  label?: string;
  email?: string;
  role?: 'user' | 'admin';
  isVerified?: boolean;
  isActive?: boolean;
  isDeleted?: boolean;
  password?: string;
  name?: string;
}

export async function createUser(options: UserOptions = {}): Promise<IUser> {
  const label = options.label ?? 'user';
  const user = new User({
    name: options.name ?? `QA ${label}`.slice(0, 50),
    email: options.email ?? testEmail(label),
    password: options.password ?? TEST_PASSWORD,
    role: options.role ?? 'user',
    isVerified: options.isVerified ?? true,
    emailVerifiedAt: options.isVerified === false ? undefined : new Date(),
    isActive: options.isActive ?? true,
    isDeleted: options.isDeleted ?? false,
  });
  await user.save();
  return user;
}

/** A real session + JWT for the user, created exactly as /auth/login does. */
export async function tokenFor(user: IUser): Promise<string> {
  const { token } = await authSessionService.createSession(user, 'qa-api-test');
  return token;
}

export async function createUserWithToken(options: UserOptions = {}): Promise<{ user: IUser; token: string }> {
  const user = await createUser(options);
  return { user, token: await tokenFor(user) };
}

export interface OrganizationOptions {
  type?: OrganizationType;
  status?: OrganizationStatus;
  owner?: IUser;
  name?: string;
}

export async function createOrganization(options: OrganizationOptions = {}): Promise<{ organization: IOrganization; owner: IUser; ownerMember: IOrganizationMember }> {
  const owner = options.owner ?? (await createUser({ label: 'owner' }));
  const n = nextId();
  const type = options.type ?? OrganizationType.COMPANY;
  const organization = await Organization.create({
    ownerUserId: owner._id,
    name: options.name ?? `QA ${type} org ${n}`,
    slug: `qa-${type}-org-${n}-${new Types.ObjectId().toString().slice(-6)}`,
    type,
    status: options.status ?? OrganizationStatus.ACTIVE,
  });
  const ownerMember = await OrganizationMember.create({
    organizationId: organization._id,
    userId: owner._id,
    role: OrganizationMemberRole.OWNER,
    status: OrganizationMemberStatus.ACTIVE,
  });
  return { organization, owner, ownerMember };
}

export async function addMember(
  organization: IOrganization,
  user: IUser,
  role: OrganizationMemberRole,
  status: OrganizationMemberStatus = OrganizationMemberStatus.ACTIVE
): Promise<IOrganizationMember> {
  return OrganizationMember.create({ organizationId: organization._id, userId: user._id, role, status });
}

export async function createCandidate(
  organization: IOrganization,
  createdBy: IOrganizationMember,
  options: { email?: string; status?: EmployerCandidateStatus; firstName?: string } = {}
): Promise<IEmployerCandidate> {
  return EmployerCandidate.create({
    organizationId: organization._id,
    firstName: options.firstName ?? 'Quinn',
    lastName: 'Candidate',
    email: options.email ?? testEmail('candidate'),
    status: options.status ?? EmployerCandidateStatus.ACTIVE,
    createdByMembershipId: createdBy._id,
  });
}

export const authHeader = (token: string): { Authorization: string } => ({ Authorization: `Bearer ${token}` });

/** A job in the organization plus an ACTIVE assessment invitation for the candidate, as the employer flow would leave them. */
export async function createAssessmentInvitation(
  organization: IOrganization,
  createdBy: IOrganizationMember,
  candidate: IEmployerCandidate,
  jobTitle = 'QA Confidential Role'
): Promise<{ jobId: string; invitationId: string }> {
  const job = await EmployerJob.create({ organizationId: organization._id, title: jobTitle, createdByMembershipId: createdBy._id });
  const invitation = await EmployerInterviewInvitation.create({
    organizationId: organization._id,
    applicationId: new Types.ObjectId(),
    jobId: job._id,
    candidateId: candidate._id,
    blueprintId: new Types.ObjectId(),
    rubricId: new Types.ObjectId(),
    status: EmployerInterviewInvitationStatus.ACTIVE,
    tokenHash: crypto.randomBytes(32).toString('hex'),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    invitedEmail: candidate.email,
    createdByMembershipId: createdBy._id,
    sentAt: new Date(),
  });
  return { jobId: job._id.toString(), invitationId: invitation._id.toString() };
}
