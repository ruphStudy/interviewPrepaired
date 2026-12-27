/**
 * QA-5C (QA-BL-014) — organization role / organization type mismatch report (READ-ONLY).
 *
 * The approved rule (company: owner, admin, recruiter, member; institute: owner, admin, trainer, member) is enforced
 * only on new writes: invite, invitation acceptance, role change and reactivation. Existing rows are never changed
 * automatically. This report lists what an operator should review; it never writes:
 *  - mismatchedMemberships: membership rows whose role the organization type does not hold (active and inactive).
 *    They keep working as they are and can be deactivated or removed; a role change must move them to a valid role.
 *  - mismatchedPendingInvitations: pending invitations for such a role. Accepting one is refused with 409
 *    ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE; revoke it and invite again with a valid role.
 *
 * Output contains ids, roles, statuses, organization types and timestamps only — no names or emails.
 *
 * Usage: MONGODB_URI=... node dist/migrations/organizationRoleTypeMismatchReport.js
 */
import mongoose from 'mongoose';
import Organization from '../models/Organization.model';
import OrganizationMember from '../models/OrganizationMember.model';
import OrganizationInvitation from '../models/OrganizationInvitation.model';
import { ALLOWED_MEMBER_ROLES_BY_ORGANIZATION_TYPE, isMemberRoleAllowedForOrganizationType } from '../constants/organizationMember';
import { OrganizationInvitationStatus } from '../constants/organizationInvitation';

export const ROLE_TYPE_MISMATCH_SECTIONS = ['mismatchedMemberships', 'mismatchedPendingInvitations'] as const;
export type RoleTypeMismatchSection = (typeof ROLE_TYPE_MISMATCH_SECTIONS)[number];

export interface OrganizationRoleTypeMismatchReport {
  generatedAt: string;
  allowedRolesByOrganizationType: Record<string, readonly string[]>;
  summary: Record<RoleTypeMismatchSection, number>;
  items: Record<RoleTypeMismatchSection, Record<string, unknown>[]>;
  /** True when any section has findings. */
  attentionRequired: boolean;
}

const id = (value: unknown): string => String(value);

export async function buildOrganizationRoleTypeMismatchReport(
  options: { now?: Date; limit?: number } = {}
): Promise<OrganizationRoleTypeMismatchReport> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 500;

  const organizations = await Organization.find({}).select('type status').lean();
  const organizationById = new Map(organizations.map((o) => [id(o._id), { type: String(o.type), status: String(o.status) }]));

  const items = { mismatchedMemberships: [], mismatchedPendingInvitations: [] } as Record<RoleTypeMismatchSection, Record<string, unknown>[]>;

  // Cursor reads: the collections can be large and nothing is held beyond the bounded output.
  for await (const m of OrganizationMember.find({}).select('organizationId userId role status joinedAt').lean().cursor()) {
    const organization = organizationById.get(id(m.organizationId));
    if (!organization || isMemberRoleAllowedForOrganizationType(organization.type, String(m.role))) continue;
    items.mismatchedMemberships.push({
      membershipId: id(m._id),
      organizationId: id(m.organizationId),
      organizationType: organization.type,
      organizationStatus: organization.status,
      userId: id(m.userId),
      role: m.role,
      status: m.status,
      joinedAt: m.joinedAt,
    });
  }

  for await (const inv of OrganizationInvitation.find({ status: OrganizationInvitationStatus.PENDING })
    .select('organizationId role status expiresAt createdAt')
    .lean()
    .cursor()) {
    const organization = organizationById.get(id(inv.organizationId));
    if (!organization || isMemberRoleAllowedForOrganizationType(organization.type, String(inv.role))) continue;
    items.mismatchedPendingInvitations.push({
      invitationId: id(inv._id),
      organizationId: id(inv.organizationId),
      organizationType: organization.type,
      role: inv.role,
      expired: inv.expiresAt <= now,
      expiresAt: inv.expiresAt,
      createdAt: inv.createdAt,
    });
  }

  const summary = {} as Record<RoleTypeMismatchSection, number>;
  for (const section of ROLE_TYPE_MISMATCH_SECTIONS) {
    summary[section] = items[section].length;
    items[section] = items[section].slice(0, limit);
  }
  return {
    generatedAt: now.toISOString(),
    allowedRolesByOrganizationType: ALLOWED_MEMBER_ROLES_BY_ORGANIZATION_TYPE,
    summary,
    items,
    attentionRequired: ROLE_TYPE_MISMATCH_SECTIONS.some((s) => summary[s] > 0),
  };
}

/* istanbul ignore next -- CLI entry point; the report itself is covered by tests. */
if (require.main === module) {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is required');
    process.exit(1);
  }
  mongoose
    .connect(uri, { autoIndex: false })
    .then(() => buildOrganizationRoleTypeMismatchReport())
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error('Role/type mismatch report failed:', error);
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
