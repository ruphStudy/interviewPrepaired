import { Types } from 'mongoose';
import OrganizationMember from '../models/OrganizationMember.model';
import { User } from '../models/user.model';

/**
 * QA-BL-239 / QA-BL-283: the display name of the organization member who performed an action (changed a job status,
 * finalized JD intelligence, shortlisted an application, recorded a candidate source), so pages never print a raw
 * membership id.
 *
 * Rules (shared by every caller):
 * - A membership id is resolved ONLY within the given organization. A membership of another organization is never
 *   looked up across tenants: it resolves to nothing, exactly like a removed membership.
 * - A deleted account (explicit `User.isDeleted`, QA-BL-128) is labelled "Deleted User".
 * - A removed membership, a missing user or an empty name resolves to nothing; callers show "Former member".
 * - Only the name is read: never an email or any other contact data.
 * - Best effort: a lookup failure never blocks the read (every row then reads "Former member").
 */
export const FORMER_MEMBER_LABEL = 'Former member';
/** Same label AccountDeletionService writes into a deleted user's name. */
export const DELETED_USER_LABEL = 'Deleted User';

export async function resolveOrganizationMemberNames(
  organizationId: Types.ObjectId | string,
  membershipIds: ReadonlyArray<string | Types.ObjectId | null | undefined>
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const uniqueIds = [...new Set(membershipIds.filter((id) => id != null).map((id) => id!.toString()))].filter((id) =>
    Types.ObjectId.isValid(id)
  );
  if (uniqueIds.length === 0 || !Types.ObjectId.isValid(organizationId.toString())) return names;

  try {
    const members = await OrganizationMember.find({
      _id: { $in: uniqueIds.map((id) => new Types.ObjectId(id)) },
      organizationId: new Types.ObjectId(organizationId.toString()),
    })
      .select('_id userId')
      .lean();
    if (members.length === 0) return names;

    const users = await User.find({ _id: { $in: [...new Set(members.map((m) => m.userId.toString()))] } })
      .select('_id name isDeleted')
      .lean();
    const userById = new Map(users.map((u) => [u._id.toString(), u]));

    for (const member of members) {
      const user = userById.get(member.userId.toString());
      if (!user) continue;
      const label = user.isDeleted ? DELETED_USER_LABEL : typeof user.name === 'string' ? user.name.trim() : '';
      if (label) names.set(member._id.toString(), label);
    }
  } catch {
    // Best effort: callers fall back to the neutral label.
  }
  return names;
}

/** Display label for one membership id within one organization; never the id itself. */
export async function organizationMemberDisplayName(
  organizationId: Types.ObjectId | string,
  membershipId: string | Types.ObjectId | null | undefined
): Promise<string> {
  if (membershipId == null) return FORMER_MEMBER_LABEL;
  const names = await resolveOrganizationMemberNames(organizationId, [membershipId]);
  return names.get(membershipId.toString()) ?? FORMER_MEMBER_LABEL;
}
