/**
 * WS5 (QA-3) shared helpers: role sessions for the company organization, a
 * network-idle wait (the organization context loads in several steps, so a
 * page re-renders a few times before it is stable), request capture, and
 * default fake-backend handlers for the sidebar's unread-notification fetch.
 */
import { vi } from 'vitest';
import { act } from '@testing-library/react';
import { http, type HttpHandler } from 'msw';
import type { OrganizationDetail, OrganizationMemberRole } from '../../api/organizationApi';
import {
  API,
  COMPANY,
  INSTITUTE,
  SESSIONS,
  USERS,
  makeOrganization,
  ok,
  server,
  signedInSession,
} from '../../test/fakeBackend';

export { API, COMPANY, INSTITUTE, ok, server };

export const ORG = COMPANY.id;
export const NOW = '2026-12-01T10:00:00.000Z';

export type Ws5Role = 'COMPANY_OWNER' | 'COMPANY_ADMIN' | 'RECRUITER' | 'ORG_MEMBER' | 'COMPANY_TRAINER';

const ROLE_OF: Record<Ws5Role, OrganizationMemberRole> = {
  COMPANY_OWNER: 'owner',
  COMPANY_ADMIN: 'admin',
  RECRUITER: 'recruiter',
  ORG_MEMBER: 'member',
  COMPANY_TRAINER: 'trainer',
};

/**
 * Signs in with the given role in the company organization (optionally an
 * archived or otherwise modified company). COMPANY_TRAINER is a trainer
 * membership inside the company (the real matrix gives trainer candidate access).
 */
export function signInAs(role: Ws5Role, organization: OrganizationDetail = COMPANY) {
  if (organization === COMPANY && role !== 'COMPANY_TRAINER') {
    SESSIONS[role]();
    return;
  }
  const user =
    role === 'RECRUITER' ? USERS.recruiter : role === 'ORG_MEMBER' ? USERS.member : role === 'COMPANY_TRAINER' ? USERS.trainer : USERS.companyOwner;
  signedInSession({ user, memberships: [{ organization, role: ROLE_OF[role] }] });
}

export const ARCHIVED_COMPANY = makeOrganization('company', { status: 'archived' });

/** Signs in as an institute owner (non-company organization) for "company only" checks. */
export function signInInstituteOwner() {
  SESSIONS.INSTITUTE_OWNER();
}

// ---------------------------------------------------------------------------
// Network idle
// ---------------------------------------------------------------------------

let inFlight = 0;
server.events.on('request:start', () => {
  inFlight += 1;
});
server.events.on('request:end', () => {
  inFlight = Math.max(0, inFlight - 1);
});

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until no fake-backend request has been in flight for several
 * consecutive short intervals, letting React commit the results in between.
 */
export async function settle(quietChecks = 4) {
  let quiet = 0;
  for (let i = 0; i < 400 && quiet < quietChecks; i += 1) {
    await act(async () => {
      await tick(15);
    });
    quiet = inFlight === 0 ? quiet + 1 : 0;
  }
}

// ---------------------------------------------------------------------------
// Request capture
// ---------------------------------------------------------------------------

export interface Captured {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
}

/** Records every API request (method, path without /api/v1, query, JSON body). */
export function captureRequests() {
  const calls: Captured[] = [];
  const listener = async ({ request }: { request: Request }) => {
    const url = new URL(request.url);
    let body: unknown = undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      try {
        const text = await request.clone().text();
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = '<non-json>';
      }
    }
    calls.push({ method: request.method, path: url.pathname.replace('/api/v1', ''), search: url.searchParams, body });
  };
  server.events.on('request:start', listener);
  return {
    calls,
    find: (method: string, pathEnd: string | RegExp) =>
      calls.filter((c) => c.method === method && (typeof pathEnd === 'string' ? c.path.endsWith(pathEnd) : pathEnd.test(c.path))),
    stop: () => server.events.removeListener('request:start', listener),
  };
}

// ---------------------------------------------------------------------------
// Sidebar unread-notification count (fetched by the layout on every page)
// ---------------------------------------------------------------------------

export const sidebarNotificationsHandler = (unreadCount = 0): HttpHandler =>
  http.get(`${API}/organizations/:organizationId/collaboration/notifications`, () =>
    ok({ notifications: [], unreadCount, pagination: { page: 1, limit: 1, total: unreadCount, pages: 1 } })
  );

/** Answers window.confirm with the given value (restored automatically: restoreMocks). */
export const answerConfirm = (value: boolean) => vi.spyOn(window, 'confirm').mockImplementation(() => value);
