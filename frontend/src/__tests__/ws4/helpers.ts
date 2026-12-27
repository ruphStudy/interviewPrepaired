/**
 * WS4 (QA-3) helpers: organization dashboards with the real permission
 * matrix, request capture, and common fixtures for organization, employer,
 * candidate-portal and public-invitation tests.
 */
import { http, type HttpHandler } from 'msw';
import type { OrganizationDashboard, OrganizationDetail, OrganizationMemberRole } from '../../api/organizationApi';
import { API, COMPANY, INSTITUTE, ok, permissionsFor, server } from '../../test/fakeBackend';

export const ORG = COMPANY.id;
export const INST = INSTITUTE.id;
export const orgPath = (suffix: string, id = ORG) => `/organizations/${id}${suffix}`;

/** A captured request: method, path (without /api/v1), query and JSON body. */
export interface Captured {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

/** Records every request matching the handlers it wraps. */
export function recorder() {
  const calls: Captured[] = [];
  const record = async (request: Request) => {
    const url = new URL(request.url);
    let body: unknown = undefined;
    const type = request.headers.get('content-type') || '';
    if (request.method !== 'GET' && request.method !== 'DELETE') {
      if (type.includes('application/json')) {
        const text = await request.clone().text();
        body = text ? JSON.parse(text) : undefined;
      } else if (type.includes('multipart/form-data')) {
        body = await request.clone().formData();
      }
    }
    const entry: Captured = {
      method: request.method,
      path: url.pathname.replace('/api/v1', ''),
      query: Object.fromEntries(url.searchParams.entries()),
      body,
    };
    calls.push(entry);
    return entry;
  };
  return {
    calls,
    record,
    find: (method: string, pathPart: string | RegExp) =>
      calls.filter((c) => c.method === method && (typeof pathPart === 'string' ? c.path.includes(pathPart) : pathPart.test(c.path))),
  };
}

/** Builds a dashboard payload whose `access` matches the real matrix for `role`. */
export function dashboardFor(
  organization: OrganizationDetail,
  role: OrganizationMemberRole,
  overrides: Partial<OrganizationDashboard> = {}
): OrganizationDashboard {
  const isCompany = organization.type === 'company';
  return {
    organization: {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      type: organization.type,
      status: organization.status,
      description: organization.description,
    },
    access: { membershipId: `mem-${role}`, role, permissions: permissionsFor(role) },
    interviews: { total: 0, inProgress: 0, completed: 0 },
    questionSets: { total: 0 },
    ...(isCompany ? { jobs: { total: 0, draft: 0, open: 0, paused: 0, closed: 0, archived: 0 } } : {}),
    memberSummary: null,
    usageSummary: null,
    recentActivity: { recentInterviews: [], recentQuestionSets: [], ...(isCompany ? { recentJobs: [] } : {}) },
    ...overrides,
  };
}

/** Overrides the session's organization detail + dashboard for one org (e.g. archived status). */
export function actAsOrganization(organization: OrganizationDetail, role: OrganizationMemberRole, dash?: Partial<OrganizationDashboard>) {
  const handlers: HttpHandler[] = [
    http.get(`${API}/organizations/${organization.id}`, () => ok({ organization })),
    http.get(`${API}/organizations/${organization.id}/dashboard`, () => ok(dashboardFor(organization, role, dash))),
  ];
  server.use(...handlers);
}

export const pagination = (total: number, page = 1, limit = 20) => ({ page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) });

/**
 * Some employer forms render a visual <label> that is not associated with its
 * control (no htmlFor / nesting), so getByLabelText cannot find it. This finds
 * the control that follows the label text in the same field wrapper.
 */
export function controlAfterLabel(container: HTMLElement, labelText: string | RegExp): HTMLInputElement {
  const labels = Array.from(container.querySelectorAll('label'));
  const label = labels.find((l) => (typeof labelText === 'string' ? l.textContent?.trim() === labelText : labelText.test(l.textContent || '')));
  if (!label) throw new Error(`No label ${String(labelText)}`);
  const control = label.parentElement?.querySelector('input, select, textarea');
  if (!control) throw new Error(`No control after label ${String(labelText)}`);
  return control as HTMLInputElement;
}

/**
 * Waits until the DOM stops changing. Organization pages load the active
 * organization twice on mount (the page's own setActiveOrganization and the
 * provider's initialisation), so lists re-fetch and re-mount once; call this
 * before holding on to a row element.
 */
export async function settle(quietMs = 40, maxMs = 3000) {
  const start = Date.now();
  let last = document.body.innerHTML;
  for (;;) {
    await new Promise((r) => setTimeout(r, quietMs));
    const now = document.body.innerHTML;
    if (now === last || Date.now() - start > maxMs) return;
    last = now;
  }
}
