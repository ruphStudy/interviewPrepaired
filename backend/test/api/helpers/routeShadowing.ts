/**
 * Finds routes that can never be reached because an EARLIER route of the same method matches the same URLs
 * (Express runs the first match). Typical case: `/trainers/:membershipId` declared before `/trainers/invitations`,
 * so "invitations" is taken as a membershipId and the later route never runs. (QA Phase 1A, QA-BL-045.)
 */
import { RouteEntry } from './routeInventory';

function segments(path: string): string[] {
  return path.split('/').filter(Boolean);
}

/** True when every URL of `later` is also matched by `earlier` (same length, each earlier segment is a param or equal). */
function covers(earlier: string, later: string): boolean {
  const a = segments(earlier);
  const b = segments(later);
  if (a.length !== b.length) return false;
  let differsByLiteral = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) {
      if (!b[i].startsWith(':')) differsByLiteral = true;
      continue;
    }
    if (a[i] !== b[i]) return false;
  }
  return differsByLiteral;
}

export function findShadowedRoutes(routesInDeclarationOrder: RouteEntry[]): string[] {
  const out: string[] = [];
  routesInDeclarationOrder.forEach((later, j) => {
    for (let i = 0; i < j; i++) {
      const earlier = routesInDeclarationOrder[i];
      if (earlier.method === later.method && covers(earlier.path, later.path)) {
        out.push(`${later.method} ${later.path} is shadowed by the earlier ${earlier.method} ${earlier.path}`);
        break;
      }
    }
  });
  return out;
}
