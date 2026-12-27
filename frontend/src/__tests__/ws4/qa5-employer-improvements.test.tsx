/**
 * QA-5 workstream A-1 — employer and organization improvements (frontend).
 *  - QA-BL-238: plan names instead of internal plan codes (employer billing, plan label helper).
 *  - QA-BL-239: job status history shows the actor's name, never the raw membership id.
 *  - Optional number / selection clear: job, candidate, company-profile edits send `null` for a cleared optional
 *    number or selection ('' for text) and the page shows the cleared value after save. The MSW fake mirrors the
 *    real backend, which stores a cleared field as unset (it is absent from the response).
 *  - QA-BL-280 (company-profile URL clear), QA-BL-281 (candidate source cannot be blanked on edit),
 *    QA-BL-282 (organization contact email can be cleared).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerBillingPage from '../../pages/employer/EmployerBillingPage';
import EmployerJobDetailPage from '../../pages/employer/EmployerJobDetailPage';
import EmployerCandidateDetailPage from '../../pages/employer/EmployerCandidateDetailPage';
import EmployerProfilePage from '../../pages/employer/EmployerProfilePage';
import OrganizationProfilePage from '../../pages/OrganizationProfilePage';
import type { OrgBillingPlan, OrgPaymentOrder, OrgSubscriptionStatusResponse } from '../../api/organizationBillingApi';
import type { CompanyProfile, EmployerCandidate, EmployerJob, EmployerJobStatusHistoryRow } from '../../api/employerApi';
import type { OrganizationDetail } from '../../api/organizationApi';
import { planDisplayName, readablePlanCode } from '../../utils/planLabel';
import { renderWithProviders } from '../../test/render';
import { API, COMPANY, SESSIONS, ok, server } from '../../test/fakeBackend';
import { ORG, orgPath, pagination, recorder, settle, actAsOrganization } from './helpers';
import { makeCandidate, makeJob } from './fixtures';

/** What the real backend does with an update: a null / '' clear leaves the field unset, so it is absent from the response. */
function applyUpdate<T extends object>(current: T, body: Record<string, unknown>): T {
  const next = { ...current } as Record<string, unknown>;
  for (const [key, value] of Object.entries(body)) {
    if (value === null || value === '') delete next[key];
    else next[key] = value;
  }
  return next as T;
}
const dd = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling?.textContent;

afterEach(() => {
  Reflect.deleteProperty(window, 'Razorpay');
});

// ---------------------------------------------------------------------------------------------------------------
// QA-BL-238
// ---------------------------------------------------------------------------------------------------------------
const plan = (code: string, name: string, pricePaise: number, sortOrder: number): OrgBillingPlan => ({
  code,
  organizationType: 'company',
  name,
  description: `${name} plan`,
  billingModel: 'monthly_subscription',
  priceInrPaise: pricePaise,
  features: [],
  active: true,
  customPrice: false,
  sortOrder,
});
const PLANS = [plan('COMPANY_STARTER', 'Starter', 299900, 1), plan('COMPANY_GROWTH', 'Growth', 999900, 2)];
const subscription = (planCode: string, extra: Record<string, unknown> = {}): OrgSubscriptionStatusResponse =>
  ({
    subscription: { planCode, status: 'active', currentPeriodStart: '2026-12-01T00:00:00.000Z', currentPeriodEnd: '2026-12-31T00:00:00.000Z', cancelAtPeriodEnd: false, autoRenew: false, source: 'checkout', ...extra },
    entitlements: { billingType: 'company_subscription', planCode, features: [], limits: {}, legacyGrandfathered: false },
    contract: null,
  }) as OrgSubscriptionStatusResponse;
const order = (id: string, planCode: string): OrgPaymentOrder =>
  ({ id, organizationId: ORG, purchaseType: 'organization_subscription', planCode, amountPaise: 299900, currency: 'INR', status: 'paid', receiptReference: `rcpt-${id}`, createdAt: '2026-12-02T10:00:00.000Z' }) as OrgPaymentOrder;

function renderBilling(status: OrgSubscriptionStatusResponse, orders: OrgPaymentOrder[]) {
  SESSIONS.COMPANY_OWNER();
  const B = `${API}/organizations/${ORG}/billing`;
  server.use(
    http.get(`${B}/plans`, () => ok({ plans: PLANS })),
    http.get(`${B}/subscription`, () => ok(status)),
    http.get(`${B}/orders`, () => ok({ orders, page: 1, limit: 10, total: orders.length }))
  );
  return renderWithProviders(<EmployerBillingPage />, { path: orgPath('/employer/billing'), route: '/organizations/:organizationId/employer/billing' });
}

describe('QA-BL-238 plan names instead of plan codes', () => {
  it('[TC-QA5A-EMP-050] employer billing: the Current Plan, scheduled change and Purchase History show plan names, never the codes', async () => {
    renderBilling(subscription('COMPANY_GROWTH', { pendingNextPlanCode: 'COMPANY_STARTER' }), [order('o1', 'COMPANY_STARTER'), order('o2', 'COMPANY_GROWTH')]);
    await screen.findByRole('heading', { name: 'Starter' });
    await settle();
    expect(screen.getByText('Growth', { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText('Starter', { selector: 'strong' })).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Starter')).toBeInTheDocument();
    expect(within(table).getByText('Growth')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/COMPANY_GROWTH|COMPANY_STARTER/);
  });

  it('[TC-QA5A-EMP-051] a code missing from the plan list falls back to a readable label (no raw code, no invented price)', async () => {
    renderBilling(subscription('COMPANY_LEGACY_PLUS'), [order('o1', 'COMPANY_LEGACY_PLUS')]);
    await screen.findByRole('heading', { name: 'Starter' });
    await settle();
    expect(screen.getByText('Company Legacy Plus', { selector: 'p' })).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Company Legacy Plus')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('COMPANY_LEGACY_PLUS');
  });

  it('[TC-QA5A-EMP-052] planDisplayName prefers the server name, then the plan list, then a readable code', () => {
    expect(planDisplayName('PRO', { name: 'Pro' })).toBe('Pro');
    expect(planDisplayName('COMPANY_GROWTH', { plans: PLANS })).toBe('Growth');
    expect(planDisplayName('COMPANY_GROWTH', { plans: PLANS, name: 'Growth (server)' })).toBe('Growth (server)');
    expect(planDisplayName('institute_basic')).toBe('Institute Basic');
    expect(planDisplayName(undefined)).toBe('');
    expect(readablePlanCode('PACK_5')).toBe('Pack 5');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// QA-BL-239 + job edit clear
// ---------------------------------------------------------------------------------------------------------------
function renderJob(history: EmployerJobStatusHistoryRow[], initial: EmployerJob = makeJob()) {
  SESSIONS.COMPANY_OWNER();
  const rec = recorder();
  const base = `${API}/organizations/${ORG}/jobs/job-1`;
  let job = initial;
  server.use(
    http.get(base, () => ok({ job })),
    http.put(base, async ({ request }) => {
      const c = await rec.record(request);
      job = applyUpdate(job, c.body as Record<string, unknown>);
      return ok({ job });
    }),
    http.get(`${base}/status-history`, () => ok({ history, pagination: pagination(history.length) })),
    http.get(`${base}/hiring-team`, () => ok({ hiringTeam: [] })),
    http.get(`${base}/jd`, () => ok({ current: null, history: [] })),
    http.get(`${base}/jd/intelligence`, () => ok({ snapshot: null, readiness: { jdExists: false, analysisCompleted: false, skillsCompleted: false, competenciesCompleted: false, finalized: false } })),
    http.get(`${API}/organizations/${ORG}/applications`, () => ok({ applications: [], pagination: pagination(0) }))
  );
  const view = renderWithProviders(<EmployerJobDetailPage />, { path: orgPath('/employer/jobs/job-1'), route: '/organizations/:organizationId/employer/jobs/:jobId' });
  return { ...view, rec };
}
const historySection = () => screen.getByRole('heading', { name: 'Status History' }).closest('.card') as HTMLElement;

describe('QA-BL-239 job status history actor names', () => {
  it('[TC-QA5A-EMP-053] each row shows "by <name>"; a row without a resolvable name shows "Former member"; never a membership id', async () => {
    renderJob([
      { id: 'h2', fromStatus: 'open', toStatus: 'paused', changedByMembershipId: 'mem-admin-9f2', changedByName: 'Deleted User', changedAt: '2026-12-03T10:00:00.000Z' },
      { id: 'h1', fromStatus: 'draft', toStatus: 'open', changedByMembershipId: 'mem-owner-1a7', changedByName: 'Asha Owner', changedAt: '2026-12-02T10:00:00.000Z' },
      { id: 'h0', fromStatus: 'draft', toStatus: 'draft', changedByMembershipId: 'mem-gone-000', changedAt: '2026-12-01T10:00:00.000Z' },
    ]);
    await screen.findByRole('heading', { level: 1, name: 'Senior Backend Engineer' });
    await settle();
    const section = historySection();
    expect(within(section).getByText(/by Asha Owner/)).toBeInTheDocument();
    expect(within(section).getByText(/by Deleted User/)).toBeInTheDocument();
    expect(within(section).getByText(/by Former member/)).toBeInTheDocument();
    expect(section.textContent).not.toMatch(/mem-|membership/);
  });
});

describe('QA-5 optional number / selection clear on employer edit forms', () => {
  it('[TC-QA5A-EMP-054] job edit: clearing Openings, Min Experience and Workplace Type sends null; the view then shows dashes; title stays', async () => {
    const { user, rec } = renderJob([]);
    await screen.findByRole('heading', { level: 1, name: 'Senior Backend Engineer' });
    await settle();
    expect(dd('Openings')).toBe('2');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('Openings'));
    await user.clear(screen.getByLabelText('Min Experience (years)'));
    await user.clear(screen.getByLabelText('Max Experience (years)'));
    await user.selectOptions(screen.getByLabelText('Workplace Type'), '');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    const body = rec.calls[0].body as Record<string, unknown>;
    expect(body).toMatchObject({ title: 'Senior Backend Engineer', openings: null, experienceMinYears: null, experienceMaxYears: null, workplaceType: null, employmentType: 'full_time' });
    expect(body.salaryMin).toBe(2000000);
    await waitFor(() => expect(dd('Openings')).toBe('—'));
    expect(dd('Workplace Type')).toBe('—');
    expect(dd('Experience')).toBe('—');
  });

  it('[TC-QA5A-EMP-055] job edit: a blank title is still refused before any request', async () => {
    const { user, rec } = renderJob([]);
    await screen.findByRole('heading', { level: 1, name: 'Senior Backend Engineer' });
    await settle();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText(/^Title/));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    expect(rec.calls).toHaveLength(0);
  });

  function renderCandidate(initial: EmployerCandidate = makeCandidate({ noticePeriodDays: 30, totalExperienceYears: 6 } as Partial<EmployerCandidate>)) {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    const base = `${API}/organizations/${ORG}/candidates/cand-1`;
    let candidate = initial;
    server.use(
      http.get(base, () => ok({ candidate })),
      http.put(base, async ({ request }) => {
        const c = await rec.record(request);
        candidate = applyUpdate(candidate, c.body as Record<string, unknown>);
        return ok({ candidate });
      }),
      http.get(`${base}/resumes`, () => ok({ current: null, history: [] })),
      http.get(`${base}/resumes/analysis`, () => ok({ analysis: null })),
      http.get(`${base}/source-attributions`, () => ok({ attributions: [] })),
      http.get(`${API}/organizations/${ORG}/applications`, () => ok({ applications: [], pagination: pagination(0) }))
    );
    const view = renderWithProviders(<EmployerCandidateDetailPage />, {
      path: orgPath('/employer/candidates/cand-1'),
      route: '/organizations/:organizationId/employer/candidates/:candidateId',
    });
    return { ...view, rec };
  }

  it('[TC-QA5A-EMP-056] candidate edit: clearing Notice Period and Total Experience sends null; the view shows dashes; source is unchanged', async () => {
    const { user, rec } = renderCandidate();
    await screen.findByRole('heading', { level: 1, name: 'Kabir Mehta' });
    await settle();
    expect(dd('Notice Period')).toBe('30 days');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.clear(screen.getByLabelText('Notice Period (days)'));
    await user.clear(screen.getByLabelText(/^Total Experience/));
    await user.click(screen.getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    const body = rec.calls[0].body as Record<string, unknown>;
    expect(body).toMatchObject({ firstName: 'Kabir', lastName: 'Mehta', noticePeriodDays: null, totalExperienceYears: null, source: 'referral' });
    await waitFor(() => expect(dd('Notice Period')).toBe('—'));
    expect(dd('Total Experience')).toBe('—');
  });

  it('[TC-QA5A-EMP-057] QA-BL-281: the mandatory candidate source cannot be blanked on edit (the "Select" option is disabled)', async () => {
    const { user } = renderCandidate();
    await screen.findByRole('heading', { level: 1, name: 'Kabir Mehta' });
    await settle();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const source = screen.getByLabelText('Source') as HTMLSelectElement;
    expect(within(source).getByRole('option', { name: 'Select' })).toBeDisabled();
    expect(source.value).toBe('referral');
  });

  function renderCompanyProfile(initial: CompanyProfile) {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    let profile = initial;
    const url = `${API}/organizations/${ORG}/company-profile`;
    const organization = { id: ORG, name: 'Acme Hiring', slug: 'acme-hiring', status: 'active' };
    server.use(
      http.get(url, () => ok({ organization, profile })),
      http.put(url, async ({ request }) => {
        const c = await rec.record(request);
        profile = applyUpdate(profile, c.body as Record<string, unknown>);
        return ok({ organization, profile });
      })
    );
    const view = renderWithProviders(<EmployerProfilePage />, { path: orgPath('/employer/profile'), route: '/organizations/:organizationId/employer/profile' });
    return { ...view, rec };
  }

  it('[TC-QA5A-EMP-058] company profile: clearing Company Size, Established Year and Website sends null / null / \'\'; the view shows dashes; untouched fields are kept', async () => {
    const { user, rec } = renderCompanyProfile({
      officialName: 'Acme Hiring Pvt Ltd',
      industry: 'Software',
      companySize: '11-50',
      establishedYear: 2015,
      website: 'https://acme.qa.example.com',
    });
    await screen.findByText('Acme Hiring Pvt Ltd');
    await settle();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.selectOptions(screen.getByLabelText('Company Size'), '');
    await user.clear(screen.getByLabelText('Established Year'));
    await user.clear(screen.getByLabelText('Website'));
    await user.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    expect(rec.calls[0].body).toEqual({ officialName: 'Acme Hiring Pvt Ltd', industry: 'Software', companySize: null, establishedYear: null, website: '' });
    await waitFor(() => expect(dd('Company Size')).toBe('—'));
    expect(dd('Established Year')).toBe('—');
    expect(dd('Website')).toBe('—');
    expect(dd('Industry')).toBe('Software');
  });

  it('[TC-QA5A-EMP-059] QA-BL-282: clearing the organization contact email sends \'\' so it is removed', async () => {
    SESSIONS.COMPANY_OWNER();
    const rec = recorder();
    const org: OrganizationDetail = { ...COMPANY, contactEmail: 'hr@qa.example.com' };
    actAsOrganization(org, 'owner');
    server.use(
      http.get(`${API}/organizations/${ORG}`, () => ok({ organization: org })),
      http.put(`${API}/organizations/${ORG}`, async ({ request }) => {
        const c = await rec.record(request);
        return ok({ organization: applyUpdate(org, c.body as Record<string, unknown>) });
      })
    );
    const { user } = renderWithProviders(<OrganizationProfilePage />, { path: orgPath('/profile'), route: '/organizations/:organizationId/profile' });
    await screen.findByText('hr@qa.example.com');
    await settle();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    await user.clear(screen.getByLabelText(/Contact Email/));
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(rec.calls).toHaveLength(1));
    const body = rec.calls[0].body as Record<string, unknown>;
    expect(body).toHaveProperty('contactEmail', '');
    expect(body).toHaveProperty('name', COMPANY.name);
  });
});
