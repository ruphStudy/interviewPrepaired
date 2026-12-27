/**
 * Default fake-API answers for endpoints that many screens call regardless of the page (legal policy
 * versions, etc.). Installed underneath every test's own handlers, so a spec can always override them.
 */
import { http } from '../msw';
import { API, ok } from '../../../../frontend/src/test/fakeBackend';

export const commonHandlers = () => [
  http.get(`${API}/privacy/policy-config`, () =>
    ok({ termsUrl: null, privacyPolicyUrl: null, termsVersion: '1.0', privacyPolicyVersion: '1.0', termsUpdatedAt: '2026-11-01', privacyPolicyUpdatedAt: '2026-11-01' })
  ),
  // Sidebar notification badge for a company organization (unread count only).
  http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () =>
    ok({ notifications: [], unreadCount: 0, pagination: { page: 1, limit: 1, total: 0, pages: 0 } })
  ),
];
