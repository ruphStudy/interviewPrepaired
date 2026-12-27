import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import OrganizationMember, { IOrganizationMember } from '../models/OrganizationMember.model';
import {
  OrganizationMemberRole,
  OrganizationMemberStatus,
  OrganizationMembershipErrorCode,
  ALLOWED_MEMBER_ROLES_BY_ORGANIZATION_TYPE,
  isMemberRoleAllowedForOrganizationType,
} from '../constants/organizationMember';
import { OrganizationStatus } from '../constants/organization';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { User } from '../models/user.model';
import { organizationProvisioningAuditService } from './OrganizationProvisioningAuditService';
import { ApiError } from '../utils/ApiError';

interface ListMembersParams {
  page: number;
  limit: number;
  role?: OrganizationMemberRole;
  status?: OrganizationMemberStatus;
}

interface AddMemberParams {
  userId: string;
  role: OrganizationMemberRole;
}

interface UpdateMemberParams {
  role?: OrganizationMemberRole;
  status?: OrganizationMemberStatus;
}

/**
 * QA-BL-014 (QA-5C): refuses a role the organization type does not hold (company: owner/admin/recruiter/member;
 * institute: owner/admin/trainer/member). 400 for a request; 409 when accepting an older invitation. Shared by the
 * member and invitation services so the rule has one implementation.
 */
export function assertMemberRoleAllowedForOrganization(
  organization: Pick<IOrganization, 'type'>,
  role: OrganizationMemberRole,
  statusCode: 400 | 409 = 400
): void {
  if (isMemberRoleAllowedForOrganizationType(String(organization.type), role)) return;
  const allowedRoles = (ALLOWED_MEMBER_ROLES_BY_ORGANIZATION_TYPE[String(organization.type)] ?? []).filter(
    (allowed) => allowed !== OrganizationMemberRole.OWNER
  );
  throw new ApiError(
    statusCode,
    `The ${role} role is not available in a ${organization.type} organization. Choose one of: ${allowedRoles.join(', ')}.`,
    { role, organizationType: organization.type, allowedRoles },
    OrganizationMembershipErrorCode.ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE
  );
}

/** QA-BL-008 (QA-5C): only the organization owner may grant the admin role or demote, deactivate or remove an admin. */
export function ownerRequiredForAdminChangeError(): ApiError {
  return new ApiError(
    403,
    'Only the organization owner can grant the admin role or change, deactivate or remove an admin.',
    undefined,
    OrganizationMembershipErrorCode.OWNER_REQUIRED_FOR_ADMIN_CHANGE
  );
}

/**
 * Organization member management. Authorization is performed by the
 * `requireOrganizationPermission` middleware (8D), which resolves the
 * caller's trusted role and attaches it to the request; these methods take
 * that already-trusted `organizationId`/`actingRole` rather than an
 * `actingUserId` + re-deriving ownership. Each method still re-asserts the
 * relevant permission via the same centralized 8C matrix as defense in
 * depth — never a hardcoded role check, never duplicated matrix logic.
 */
export class OrganizationMemberService {
  /**
   * Upserts exactly one OWNER/ACTIVE membership row mirroring
   * Organization.ownerUserId — the org itself remains the source of truth.
   * Never demotes; corrects an inconsistent existing row back to OWNER.
   * `joinedAt` is only ever set on first insert.
   */
  async ensureOwnerMembership(organizationId: string, ownerUserId: string): Promise<void> {
    await OrganizationMember.findOneAndUpdate(
      {
        organizationId: new Types.ObjectId(organizationId),
        userId: new Types.ObjectId(ownerUserId),
      },
      {
        $setOnInsert: { joinedAt: new Date() },
        $set: { role: OrganizationMemberRole.OWNER, status: OrganizationMemberStatus.ACTIVE },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }

  async getMembers(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    params: ListMembersParams
  ): Promise<{
    members: Array<Record<string, unknown>>;
    pagination: { page: number; limit: number; total: number; pages: number };
  }> {
    this.assertHasPermission(actingRole, OrganizationPermission.MEMBERS_VIEW);
    const organization = await this.getOrganizationById(organizationId);
    // Reads are allowed on an archived org (history) — sync is harmless either way.
    await this.ensureOwnerMembership(organizationId, organization.ownerUserId.toString());

    const filter: Record<string, unknown> = { organizationId: organization._id };
    if (params.role) filter.role = params.role;
    if (params.status) filter.status = params.status;
    const skip = (params.page - 1) * params.limit;

    const [members, total] = await Promise.all([
      OrganizationMember.find(filter)
        .populate('userId', 'name email avatar')
        .sort({ joinedAt: -1, _id: -1 })
        .skip(skip)
        .limit(params.limit)
        .lean(),
      OrganizationMember.countDocuments(filter),
    ]);

    return {
      members: members.map((m) => this.toDetail(m)),
      pagination: { page: params.page, limit: params.limit, total, pages: Math.ceil(total / params.limit) },
    };
  }

  async addMember(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    params: AddMemberParams
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.MEMBERS_MANAGE);
    if (params.role === OrganizationMemberRole.OWNER) {
      throw new ApiError(400, 'Cannot assign the owner role directly');
    }

    // QA-BL-008: only the owner may grant the admin role.
    if (params.role === OrganizationMemberRole.ADMIN && actingRole !== OrganizationMemberRole.OWNER) {
      throw ownerRequiredForAdminChangeError();
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertOrganizationMutable(organization);
    assertMemberRoleAllowedForOrganization(organization, params.role);
    await this.ensureOwnerMembership(organizationId, organization.ownerUserId.toString());

    if (params.userId === organization.ownerUserId.toString()) {
      throw new ApiError(409, 'User is already the organization owner');
    }

    const targetUser = await User.findOne({ _id: params.userId, isActive: true }).select('_id');
    if (!targetUser) {
      throw new ApiError(404, 'User not found');
    }

    const userObjectId = new Types.ObjectId(params.userId);
    const existing = await OrganizationMember.findOne({ organizationId: organization._id, userId: userObjectId });
    if (existing && existing.status === OrganizationMemberStatus.ACTIVE) {
      throw new ApiError(409, 'Member already exists');
    }

    // QA-BL-009 (QA-5C, approved): direct attach by user ID never creates or reactivates a membership. Every target of
    // this endpoint is an account that already exists, so the person joins only by accepting an email invitation
    // (POST /:organizationId/invitations), which already handles existing accounts and former members. The invitation
    // is not created here on purpose: that would disclose the email address behind an arbitrary user ID.
    throw new ApiError(
      409,
      'People with an existing account join by accepting an invitation. Invite them by email; their membership becomes active once they accept.',
      undefined,
      OrganizationMembershipErrorCode.EXISTING_ACCOUNT_CONSENT_REQUIRED
    );
  }

  /** `actorUserId` is optional only so existing/older call sites keep compiling — every real HTTP call site provides it; audit is skipped (not failed) if omitted. */
  async updateMember(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    memberId: string,
    params: UpdateMemberParams,
    actorUserId?: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.MEMBERS_MANAGE);
    if (params.role === undefined && params.status === undefined) {
      throw new ApiError(400, 'At least one of role or status is required');
    }
    if (params.role === OrganizationMemberRole.OWNER) {
      throw new ApiError(400, 'Cannot assign the owner role directly');
    }

    const organization = await this.getOrganizationById(organizationId);
    this.assertOrganizationMutable(organization);
    await this.ensureOwnerMembership(organizationId, organization.ownerUserId.toString());

    const member = await OrganizationMember.findOne({ _id: memberId, organizationId: organization._id });
    if (!member) {
      throw new ApiError(404, 'Member not found');
    }
    this.assertNotOwnerMembership(member, organization);

    // QA-BL-008: granting admin, or changing an admin's row, needs the owner. An admin may still change their OWN row
    // (step down or deactivate themselves), which never grants anyone admin.
    const grantsAdmin = params.role === OrganizationMemberRole.ADMIN && member.role !== OrganizationMemberRole.ADMIN;
    const touchesAdminRow = member.role === OrganizationMemberRole.ADMIN;
    const isSelf = !!actorUserId && member.userId.toString() === actorUserId;
    if (actingRole !== OrganizationMemberRole.OWNER && (grantsAdmin || (touchesAdminRow && !isSelf))) {
      throw ownerRequiredForAdminChangeError();
    }

    // QA-BL-014: a role change must land on a role this organization type holds. An existing mismatched row is never
    // changed silently: it keeps its role (status changes still work) until it is moved to a valid role.
    const previousRole = member.role;
    if (params.role !== undefined && params.role !== previousRole) {
      assertMemberRoleAllowedForOrganization(organization, params.role);
    }

    const wasActive = member.status === OrganizationMemberStatus.ACTIVE;

    if (params.role !== undefined) {
      member.role = params.role;
    }
    if (params.status !== undefined) {
      if (params.status === OrganizationMemberStatus.ACTIVE && member.status !== OrganizationMemberStatus.ACTIVE) {
        // Reactivation is treated as rejoining, same as addMember.
        member.joinedAt = new Date();
      }
      member.status = params.status;
    }

    await member.save();

    if (member.role !== previousRole) {
      await organizationProvisioningAuditService.record('member_role_changed', {
        actorUserId,
        organizationId,
        targetUserId: member.userId.toString(),
        metadata: { membershipId: memberId, previousRole, role: member.role },
      });
    }
    if (params.status === OrganizationMemberStatus.INACTIVE && wasActive) {
      await organizationProvisioningAuditService.record('people_relationship_disabled', {
        actorUserId,
        organizationId,
        targetUserId: member.userId.toString(),
        metadata: { membershipId: memberId, role: member.role },
      });
    }
    if (params.status === OrganizationMemberStatus.ACTIVE && !wasActive) {
      await organizationProvisioningAuditService.record('people_relationship_reactivated', {
        actorUserId,
        organizationId,
        targetUserId: member.userId.toString(),
        metadata: { membershipId: memberId, role: member.role },
      });
    }

    return this.toDetail(await this.populateMember(member._id));
  }

  /** Soft deactivate only — never a physical delete. Idempotent if already inactive. `actorUserId` optional for the same reason as updateMember. */
  async removeMember(organizationId: string, actingRole: OrganizationMemberRole, memberId: string, actorUserId?: string): Promise<void> {
    this.assertHasPermission(actingRole, OrganizationPermission.MEMBERS_MANAGE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertOrganizationMutable(organization);
    await this.ensureOwnerMembership(organizationId, organization.ownerUserId.toString());

    const member = await OrganizationMember.findOne({ _id: memberId, organizationId: organization._id });
    if (!member) {
      throw new ApiError(404, 'Member not found');
    }
    this.assertNotOwnerMembership(member, organization);
    // QA-BL-008: only the owner removes an admin; an admin may still leave (remove their own membership).
    if (
      member.role === OrganizationMemberRole.ADMIN &&
      actingRole !== OrganizationMemberRole.OWNER &&
      !(actorUserId && member.userId.toString() === actorUserId)
    ) {
      throw ownerRequiredForAdminChangeError();
    }

    if (member.status !== OrganizationMemberStatus.INACTIVE) {
      member.status = OrganizationMemberStatus.INACTIVE;
      await member.save();

      await organizationProvisioningAuditService.record('people_relationship_disabled', {
        actorUserId,
        organizationId,
        targetUserId: member.userId.toString(),
        metadata: { membershipId: memberId, role: member.role },
      });
    }
  }

  /** Access is already verified by the RBAC middleware — this just loads by ID (trusted organizationId). */
  private async getOrganizationById(organizationId: string): Promise<IOrganization> {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new ApiError(404, 'Organization not found');
    }
    return organization;
  }

  /** Defense in depth — the middleware already checked this; never duplicates the 8C matrix, just reuses it. */
  private assertHasPermission(role: OrganizationMemberRole, permission: OrganizationPermission): void {
    if (!hasOrganizationPermission(role, permission)) {
      throw new ApiError(403, 'You do not have permission to perform this action');
    }
  }

  /** ARCHIVED (soft-deleted) and SUSPENDED both block mutation identically — distinct lifecycle states, same operational-access treatment (D6). */
  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(409, 'Organization is archived');
    }
    if (organization.status === OrganizationStatus.SUSPENDED) {
      throw new ApiError(409, 'Organization is suspended');
    }
  }

  private assertNotOwnerMembership(member: IOrganizationMember, organization: IOrganization): void {
    if (member.role === OrganizationMemberRole.OWNER || member.userId.toString() === organization.ownerUserId.toString()) {
      throw new ApiError(400, 'Organization owner membership cannot be modified');
    }
  }

  private async populateMember(memberId: Types.ObjectId): Promise<any> {
    return OrganizationMember.findById(memberId).populate('userId', 'name email avatar').lean();
  }

  private toDetail(member: any): Record<string, unknown> {
    const user = member.userId && typeof member.userId === 'object' ? member.userId : null;
    return {
      id: member._id.toString(),
      organizationId: member.organizationId.toString(),
      user: user
        ? {
            id: user._id.toString(),
            name: user.name,
            email: user.email,
            avatar: user.avatar,
          }
        : undefined,
      role: member.role,
      status: member.status,
      joinedAt: member.joinedAt,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
    };
  }
}

export const organizationMemberService = new OrganizationMemberService();
