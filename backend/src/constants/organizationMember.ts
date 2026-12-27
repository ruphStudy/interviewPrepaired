/** Organization-scoped role — separate from the global User.role ('user' | 'admin'). */
export enum OrganizationMemberRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  TRAINER = 'trainer',
  RECRUITER = 'recruiter',
  MEMBER = 'member',
}

/** Intentionally minimal — invited/pending/expired belong to the later invitation lifecycle (Prompt 8E). */
export enum OrganizationMemberStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

/**
 * QA-BL-014 (QA-5C, approved): the membership roles each organization type may hold. Enforced on invite,
 * invitation acceptance and role change (never retroactively — existing rows are reported by
 * src/migrations/organizationRoleTypeMismatchReport.ts and left as they are). Institute students are
 * InstituteStudent rows, not memberships, so they are not part of this list.
 */
export const ALLOWED_MEMBER_ROLES_BY_ORGANIZATION_TYPE: Readonly<Record<string, readonly OrganizationMemberRole[]>> = {
  company: [OrganizationMemberRole.OWNER, OrganizationMemberRole.ADMIN, OrganizationMemberRole.RECRUITER, OrganizationMemberRole.MEMBER],
  institute: [OrganizationMemberRole.OWNER, OrganizationMemberRole.ADMIN, OrganizationMemberRole.TRAINER, OrganizationMemberRole.MEMBER],
};

export function isMemberRoleAllowedForOrganizationType(organizationType: string, role: string): boolean {
  const allowed = ALLOWED_MEMBER_ROLES_BY_ORGANIZATION_TYPE[organizationType];
  return !!allowed && (allowed as readonly string[]).includes(role);
}

/** Stable error codes of the QA-5C membership rules. */
export const OrganizationMembershipErrorCode = {
  /** QA-BL-014: the role does not exist for this organization type (400 on a request, 409 on accepting an older invitation). */
  ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE: 'ROLE_NOT_ALLOWED_FOR_ORGANIZATION_TYPE',
  /** QA-BL-008: only the organization owner may grant the admin role or demote, deactivate or remove an admin (403). */
  OWNER_REQUIRED_FOR_ADMIN_CHANGE: 'OWNER_REQUIRED_FOR_ADMIN_CHANGE',
  /** QA-BL-009: an existing account the organization did not provision joins only by accepting an invitation (409). */
  EXISTING_ACCOUNT_CONSENT_REQUIRED: 'EXISTING_ACCOUNT_CONSENT_REQUIRED',
} as const;
