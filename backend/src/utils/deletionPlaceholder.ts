import { Types } from 'mongoose';

/**
 * QA-BL-129 — the single definition of the placeholder email written in place of a deleted person's address, used by
 * both account deletion (User) and employer-candidate anonymization (EmployerCandidate).
 *
 * New placeholders use the reserved `.invalid` top-level domain (RFC 2606 / RFC 6761), which is guaranteed never to
 * resolve, so nothing can ever be delivered to a placeholder. Rows written before Phase 2D used `@deleted.inv`
 * (users: always; candidates: before QA-BL-019); that legacy domain is still RECOGNISED everywhere, and both domains
 * are RESERVED: a real account or candidate can never be given an address on them (see isReservedPlaceholderEmail).
 *
 * The placeholder embeds the row's own id, so it is unique per row and never violates a unique email index.
 *
 * A placeholder address is only evidence, never proof, of deletion: the explicit state (`User.isDeleted`,
 * `EmployerCandidate.anonymizedAt`) is what every decision uses (QA-BL-128).
 */
export const DELETION_PLACEHOLDER_DOMAIN = 'deleted.invalid';
/** Domain written before Phase 2D. Still recognised; never written for new deletions. */
export const LEGACY_DELETION_PLACEHOLDER_DOMAIN = 'deleted.inv';
export const RESERVED_PLACEHOLDER_DOMAINS: readonly string[] = [DELETION_PLACEHOLDER_DOMAIN, LEGACY_DELETION_PLACEHOLDER_DOMAIN];

const PLACEHOLDER_LOCAL_PREFIX = 'deleted.';

export function deletionPlaceholderEmail(id: Types.ObjectId | string): string {
  return `${PLACEHOLDER_LOCAL_PREFIX}${id.toString()}@${DELETION_PLACEHOLDER_DOMAIN}`;
}

function domainOf(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf('@');
  if (at <= 0 || at === normalized.length - 1) return null;
  return normalized.slice(at + 1);
}

/** True when the address is on a reserved placeholder domain (`@deleted.invalid` or legacy `@deleted.inv`). */
export function isReservedPlaceholderEmail(email: unknown): boolean {
  const domain = domainOf(email);
  return domain !== null && RESERVED_PLACEHOLDER_DOMAINS.includes(domain);
}

/** True for an address SHAPED like a deletion placeholder (`deleted.<anything>@deleted.invalid|inv`), current or legacy. */
export function isDeletionPlaceholderEmail(email: unknown): boolean {
  if (!isReservedPlaceholderEmail(email)) return false;
  return (email as string).trim().toLowerCase().startsWith(PLACEHOLDER_LOCAL_PREFIX);
}

/** True only for a legacy-domain placeholder (`deleted.<anything>@deleted.inv`). */
export function isLegacyDeletionPlaceholderEmail(email: unknown): boolean {
  return isDeletionPlaceholderEmail(email) && domainOf(email) === LEGACY_DELETION_PLACEHOLDER_DOMAIN;
}

/** True when the address is exactly the placeholder (current or legacy domain) that deletion writes for this row id. */
export function isPlaceholderEmailForId(email: unknown, id: Types.ObjectId | string): boolean {
  if (typeof email !== 'string') return false;
  const normalized = email.trim().toLowerCase();
  const local = `${PLACEHOLDER_LOCAL_PREFIX}${id.toString().toLowerCase()}@`;
  return RESERVED_PLACEHOLDER_DOMAINS.some((domain) => normalized === `${local}${domain}`);
}
