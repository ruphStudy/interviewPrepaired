/**
 * Unreachable routes (QA-BL-045), found in Phase 1A while the permission matrix replaced validation-masked checks with
 * synthesized valid inputs (QA-BL-043): one route could never be satisfied, because the request never reaches it.
 *
 * Express runs the FIRST matching route. organization.routes.ts declares
 *   GET /:organizationId/trainers/:membershipId   (validates membershipId as an ObjectId)
 * before
 *   GET /:organizationId/trainers/invitations
 * so ".../trainers/invitations" is handled as membershipId="invitations" and answered 400 "Validation Error" for every
 * caller — including the organization owner — while the frontend's trainer-invitation list (instituteApi.ts) calls it.
 *
 * These tests assert the correct behaviour. They failed until Phase 1B moved the literal routes first; they now
 * guard against any route in the app being shadowed again. Do not weaken them.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api, app } from '../api/helpers/app';
import { buildRouteInventoryInOrder } from '../api/helpers/routeInventory';
import { findShadowedRoutes } from '../api/helpers/routeShadowing';
import { createOrganization, tokenFor, authHeader } from '../api/helpers/factories';
import { OrganizationType } from '../../src/constants/organization';

describe('Every declared route is reachable', () => {
  it('[TC-SEC-ROUTE-001] no route is shadowed by an earlier route of the same method (static, whole app)', () => {
    expect(findShadowedRoutes(buildRouteInventoryInOrder(app))).toEqual([]);
  });

  it('[TC-INST-TRN-INV-001] the institute owner can list trainer invitations (GET /organizations/:id/trainers/invitations)', async () => {
    const { organization, owner } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const res = await api().get(`/api/v1/organizations/${organization._id}/trainers/invitations`).set(authHeader(await tokenFor(owner)));
    expect(res.status).toBe(200);
  });
});
