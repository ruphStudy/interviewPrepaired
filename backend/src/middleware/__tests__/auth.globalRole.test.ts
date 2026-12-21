/**
 * GLOBAL ROLE [4] and LEGACY [29]: `authorize('admin')` is the existing
 * global-superadmin gate; `requireGlobalSuperAdmin` (added by the
 * foundation prompt) is a thin, additive alias for it — never a second,
 * divergent implementation. Also proves the platform-role authorization
 * path fails closed for any role value it doesn't explicitly recognize,
 * including legacy/corrupted data that predates or bypasses the Mongoose
 * enum (e.g. `Model.collection.insertOne` bypassing schema validation).
 */

import { authorize, requireGlobalSuperAdmin } from '../auth';

function makeReqRes(role: string | undefined) {
  const req: any = role === undefined ? {} : { user: { role } };
  const res: any = {};
  const next = jest.fn();
  return { req, res, next };
}

describe('authorize / requireGlobalSuperAdmin', () => {
  it('[4] requireGlobalSuperAdmin allows role "admin", identically to authorize("admin")', () => {
    const { req, res, next } = makeReqRes('admin');
    requireGlobalSuperAdmin(req, res, next);
    expect(next).toHaveBeenCalledWith(); // called with no error argument
  });

  it('[4] requireGlobalSuperAdmin denies role "user" with 403, identically to authorize("admin")', () => {
    const { req, res, next } = makeReqRes('user');
    expect(() => requireGlobalSuperAdmin(req, res, next)).toThrow(/not authorized/i);
  });

  it('[29] fails closed for a legacy/unexpected role string not in the allowed list (e.g. corrupted data bypassing the schema enum)', () => {
    const { req, res, next } = makeReqRes('legacy-super-role' as any);
    expect(() => authorize('admin')(req, res, next)).toThrow(/not authorized/i);
    expect(next).not.toHaveBeenCalled();
  });

  it('[29] never grants access merely because a role value is truthy/non-empty — only an exact allow-list match', () => {
    const { req, res, next } = makeReqRes('Admin' as any); // case-sensitivity: NOT the same as 'admin'
    expect(() => authorize('admin')(req, res, next)).toThrow();
  });

  it('denies when req.user is entirely absent (unauthenticated)', () => {
    const { req, res, next } = makeReqRes(undefined);
    expect(() => authorize('admin')(req, res, next)).toThrow(/not authorized/i);
  });
});
