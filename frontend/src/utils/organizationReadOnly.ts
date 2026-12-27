/**
 * Approved policy D6 / QA-BL-007: a SUSPENDED or ARCHIVED organization is read-only. The backend refuses every write
 * centrally (backend/src/middleware/organizationAccess.ts assertOrganizationWritable: 409 "Organization is suspended" /
 * "Organization is archived"), so pages must not offer write controls for either status. Reads stay available.
 */
export type OrganizationReadOnlyStatus = 'archived' | 'suspended';

export function isOrganizationReadOnly(status: string | null | undefined): status is OrganizationReadOnlyStatus {
  return status === 'archived' || status === 'suspended';
}

/** The word used in read-only notices ("This organization is archived." / "This organization is suspended."). */
export function organizationReadOnlyLabel(status: string | null | undefined): OrganizationReadOnlyStatus {
  return status === 'suspended' ? 'suspended' : 'archived';
}
