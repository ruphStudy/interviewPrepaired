/**
 * QA-3 WS5: Talent intelligence dashboard and talent skills discovery (M13 talent analytics).
 * Pages: pages/employer/EmployerTalentIntelligenceDashboardPage.tsx, pages/employer/EmployerTalentSkillsPage.tsx
 */
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerTalentIntelligenceDashboardPage from '../../pages/employer/EmployerTalentIntelligenceDashboardPage';
import EmployerTalentSkillsPage from '../../pages/employer/EmployerTalentSkillsPage';
import type {
  EmployerOutcomeQualityAnalytics,
  EmployerTalentIntelligenceDashboard,
  EmployerTalentSearchResults,
  EmployerTalentSkillMap,
} from '../../api/employerApi';
import { renderWithProviders, currentLocation } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import {
  API,
  ARCHIVED_COMPANY,
  INSTITUTE,
  NOW,
  ORG,
  captureRequests,
  ok,
  server,
  settle,
  sidebarNotificationsHandler,
  signInAs,
  signInInstituteOwner,
} from './helpers';

const dashboard = (overrides: Partial<EmployerTalentIntelligenceDashboard> = {}): EmployerTalentIntelligenceDashboard => ({
  overview: { totalCandidates: 41, activeApplications: 17, completedAssessments: 23, talentProfilesBuilt: 12, multiSourceCandidates: 9 },
  evidenceCoverage: { standardInterviewCandidates: 19, scenarioCandidates: 7, codingCandidates: 11, knowledgeGroundedCandidates: 3 },
  competencyLandscape: [{ competencyName: 'System Design', candidateEvidenceCount: 14, strongOrSufficientCount: 8, gapCount: 6 }],
  skillsLandscape: [{ skillName: 'TypeScript', candidateCount: 13, evidenceCount: 37 }],
  crossAssessment: { repeatedStrengthCount: 5, repeatedGapCount: 2, mixedEvidenceCount: 4 },
  outcomes: { hired: 3, rejected: 6, withdrawn: 1, noDecision: 7 },
  dataQuality: { talentProfileCoveragePercent: 29, crossAssessmentCoveragePercent: 22, hiringOutcomeCoveragePercent: 41 },
  recentActivity: [{ type: 'hiring_outcome', label: 'Hiring outcome recorded', occurredAt: NOW }],
  ...overrides,
});

const emptyDashboard = (): EmployerTalentIntelligenceDashboard =>
  dashboard({
    overview: { totalCandidates: 0, activeApplications: 0, completedAssessments: 0, talentProfilesBuilt: 0, multiSourceCandidates: 0 },
    competencyLandscape: [],
    skillsLandscape: [],
    crossAssessment: { repeatedStrengthCount: 0, repeatedGapCount: 0, mixedEvidenceCount: 0 },
    outcomes: { hired: 0, rejected: 0, withdrawn: 0, noDecision: 0 },
    recentActivity: [],
  });

const builtAnalytics = (): EmployerOutcomeQualityAnalytics => ({
  built: true,
  generatedAt: NOW,
  hiringOutcomes: { totalRecorded: 17, hired: 3, rejected: 6, withdrawn: 1, noDecision: 7 },
  employmentOutcomes: { joined: 3, didNotJoin: 0, employed: 2, left: 1, unknown: 0 },
  retention: { retained: 2, exited: 1, unknown: 0 },
  performance: { belowExpectations: 0, meetsExpectations: 2, exceedsExpectations: 1, notRecorded: 0 },
  assessmentCoverage: {
    applicationsWithInterviewReport: 15,
    applicationsWithScenarioReport: 5,
    applicationsWithCodingReport: 8,
    applicationsWithKnowledgeEvaluation: 2,
    applicationsWithAnyAssessmentEvidence: 16,
  },
  outcomeEvidenceMatrix: [
    { hiringOutcome: 'no_decision', applicationCount: 7, withStandardInterview: 6, withScenario: 2, withCoding: 3, withKnowledgeGrounding: 1 },
  ],
  evidenceQuality: {
    totalCandidates: 41,
    candidatesWithUnifiedProfile: 12,
    candidatesWithCrossAssessmentIntelligence: 9,
    multiSourceCandidates: 9,
    singleSourceCandidates: 3,
    noAssessmentEvidenceCandidates: 29,
  },
  reviewWindows: { thirtyDay: 1, ninetyDay: 1, sixMonth: 0, twelveMonth: 0, notAvailable: 1 },
  dataQuality: { outcomeCoveragePercent: 63, employmentOutcomeCoveragePercent: 18, assessmentEvidenceCoveragePercent: 94 },
});

function tiBackend(opts: { dashboard?: EmployerTalentIntelligenceDashboard | number; analytics?: EmployerOutcomeQualityAnalytics | number } = {}) {
  const d = opts.dashboard ?? dashboard();
  const a = opts.analytics ?? { built: false };
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/talent-intelligence/dashboard`, () =>
      typeof d === 'number' ? fail(d, 'Dashboard unavailable') : ok(d)
    ),
    http.get(`${API}/organizations/:organizationId/outcome-quality-analytics`, () =>
      typeof a === 'number' ? fail(a, 'Analytics unavailable') : ok(a)
    )
  );
}

async function renderTI(org = ORG) {
  const r = renderWithProviders(<EmployerTalentIntelligenceDashboardPage />, {
    path: `/organizations/${org}/employer/talent-intelligence`,
    route: '/organizations/:organizationId/employer/talent-intelligence',
  });
  await settle();
  return r;
}

/** Value shown in the stat tile with the given label (closest card/surface). */
const tile = (label: string, scope: HTMLElement = document.body) => {
  const el = within(scope).getByText(label, { selector: 'p' });
  return el.parentElement?.querySelector('p:nth-of-type(2)')?.textContent;
};
const section = (heading: string) => screen.getByRole('heading', { name: heading }).closest('.card') as HTMLElement;

describe('EmployerTalentIntelligenceDashboardPage', () => {
  it('[TC-FE-TAL-001] renders exactly the API numbers in overview, evidence coverage, outcomes and data coverage', async () => {
    signInAs('COMPANY_OWNER');
    tiBackend();
    await renderTI();
    expect(tile('Candidates')).toBe('41');
    expect(tile('Active Applications')).toBe('17');
    expect(tile('Completed Assessments')).toBe('23');
    expect(tile('Multi-Source Profiles')).toBe('9');
    expect(tile('Coding Assessments', section('Evidence Coverage'))).toBe('11');
    expect(tile('Hired', section('Hiring Outcomes'))).toBe('3');
    expect(tile('No Decision', section('Hiring Outcomes'))).toBe('7');
    expect(tile('Talent Profiles', section('Data Coverage'))).toBe('29%');
    expect(tile('Hiring Outcomes', section('Data Coverage'))).toBe('41%');
  });

  it('[TC-FE-TAL-002] competency and skill landscapes list rows from the API; the skills card links to Talent Skills', async () => {
    signInAs('COMPANY_ADMIN');
    tiBackend();
    await renderTI();
    const comp = within(section('Competency Landscape')).getAllByRole('row')[1];
    expect(within(comp).getAllByRole('cell').map((c) => c.textContent)).toEqual(['System Design', '14', '8', '6']);
    expect(within(section('Competency Landscape')).getByText(/Top 1 by candidate evidence/)).toBeInTheDocument();
    const skill = within(section('Skills Landscape')).getAllByRole('row')[1];
    expect(within(skill).getAllByRole('cell').map((c) => c.textContent)).toEqual(['TypeScript', '13', '37']);
    expect(screen.getByRole('link', { name: 'Search Talent Skills' })).toHaveAttribute('href', `/organizations/${ORG}/employer/talent-skills`);
  });

  it('[TC-FE-TAL-003] empty organization shows honest empty states instead of zeros-as-insight', async () => {
    signInAs('COMPANY_OWNER');
    tiBackend({ dashboard: emptyDashboard() });
    await renderTI();
    expect(screen.getByText('No talent profiles have been built yet.')).toBeInTheDocument();
    expect(screen.getByText('No skill evidence has been captured yet.')).toBeInTheDocument();
    expect(screen.getByText(/Cross-assessment intelligence becomes available after candidates/)).toBeInTheDocument();
    expect(screen.getByText('No hiring outcomes have been recorded yet.')).toBeInTheDocument();
    expect(screen.getByText('No recent activity yet.')).toBeInTheDocument();
    expect(screen.getByText('Outcome & quality analytics have not been built yet.')).toBeInTheDocument();
  });

  it('[TC-FE-TAL-004] dashboard error shows the message and Try Again reloads it', async () => {
    signInAs('COMPANY_OWNER');
    tiBackend({ dashboard: 500 });
    const { user } = await renderTI();
    expect(screen.getByText('Dashboard unavailable')).toBeInTheDocument();
    tiBackend();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(tile('Candidates')).toBe('41');
  });

  it('[TC-FE-TAL-005] Build Analytics posts the build and renders the built analytics; label becomes Refresh Analytics', async () => {
    signInAs('RECRUITER');
    tiBackend();
    let built = 0;
    server.use(
      http.post(`${API}/organizations/:organizationId/outcome-quality-analytics/build`, () => {
        built += 1;
        return ok(builtAnalytics());
      })
    );
    const { user } = await renderTI();
    await user.click(screen.getByRole('button', { name: 'Build Analytics' }));
    await settle();
    expect(built).toBe(1);
    const card = section('Outcome & Quality Analytics');
    expect(tile('Hiring Outcomes Recorded', card)).toBe('17');
    expect(within(card).getAllByText('94%')).toHaveLength(2);
    expect(tile('Employment Follow-Up Coverage', card)).toBe('18%');
    expect(within(card).getByRole('cell', { name: 'No Decision' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh Analytics' })).toBeInTheDocument();
  });

  it('[TC-FE-TAL-006] build failure is shown and the previous state is kept', async () => {
    signInAs('COMPANY_OWNER');
    tiBackend();
    server.use(
      http.post(`${API}/organizations/:organizationId/outcome-quality-analytics/build`, () =>
        fail(429, 'Analytics was rebuilt recently. Try again in 60 seconds.', 'RATE_LIMITED', { retryAfterSeconds: 60 })
      )
    );
    const { user } = await renderTI();
    await user.click(screen.getByRole('button', { name: 'Build Analytics' }));
    await settle();
    expect(screen.getByText('Analytics was rebuilt recently. Try again in 60 seconds.')).toBeInTheDocument();
    expect(screen.getByText('Outcome & quality analytics have not been built yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Build Analytics' })).toBeEnabled();
  });

  it('[TC-FE-TAL-007] analytics load error has its own Try Again', async () => {
    signInAs('COMPANY_OWNER');
    tiBackend({ analytics: 500 });
    const { user } = await renderTI();
    expect(screen.getByText('Analytics unavailable')).toBeInTheDocument();
    tiBackend({ analytics: builtAnalytics() });
    await user.click(within(section('Outcome & Quality Analytics')).getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(tile('Hiring Outcomes Recorded', section('Outcome & Quality Analytics'))).toBe('17');
  });

  it('[TC-FE-TAL-008] ORG_MEMBER (no analytics:view) gets "No access" and no analytics requests', async () => {
    signInAs('ORG_MEMBER');
    tiBackend();
    const cap = captureRequests();
    await renderTI();
    expect(screen.getByText("You don't have permission to view talent intelligence.")).toBeInTheDocument();
    expect(cap.find('GET', '/talent-intelligence/dashboard')).toHaveLength(0);
    expect(cap.find('GET', '/outcome-quality-analytics')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-TAL-009] archived organization: dashboard visible, Build Analytics hidden', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    tiBackend();
    await renderTI();
    expect(tile('Candidates')).toBe('41');
    expect(screen.queryByRole('button', { name: /Build Analytics|Refresh Analytics/ })).not.toBeInTheDocument();
  });

  it('[TC-FE-TAL-010] institute organization is told Talent Intelligence is company-only', async () => {
    signInInstituteOwner();
    server.use(sidebarNotificationsHandler());
    await renderTI(INSTITUTE.id);
    expect(screen.getByText('Talent Intelligence is only available for company organizations.')).toBeInTheDocument();
  });

  it('[TC-FE-TAL-011] an inaccessible organization in the URL shows "Couldn\'t load organization"', async () => {
    signInAs('COMPANY_OWNER');
    tiBackend();
    const { user } = await renderTI('org-other');
    expect(screen.getByText("Couldn't load organization")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    expect(currentLocation()).toBe('/dashboard');
  });
});

// ---------------------------------------------------------------------------
// Talent Skills
// ---------------------------------------------------------------------------

const skillMap = (): EmployerTalentSkillMap => ({
  summary: { candidateCountWithSkillMemory: 12, uniqueSkillCount: 2, totalSkillObservations: 58 },
  skills: [
    { skillNodeId: 'sk-ts', canonicalName: 'TypeScript', candidateCount: 9, observationCount: 40, recentEvidenceCandidateCount: 7, staleEvidenceCandidateCount: 1 },
    { skillNodeId: 'sk-go', canonicalName: 'Go', candidateCount: 3, observationCount: 18, recentEvidenceCandidateCount: 2, staleEvidenceCandidateCount: 0 },
  ],
});

const results = (page: number, totalPages: number, names: string[]): EmployerTalentSearchResults => ({
  candidates: names.map((n, i) => ({
    candidate: { id: `cand-${page}-${i}`, firstName: n, lastName: 'Rao' },
    matchingSkills: [
      {
        skillNodeId: 'sk-ts',
        canonicalName: 'TypeScript',
        latestClassification: 'strong_evidence',
        latestEvidenceStrengthScore: 82,
        lastObservedAt: NOW,
        observationCount: 3,
        applicationCount: 1,
        trend: 'stronger_evidence',
        recencyBucket: 'recent',
      },
    ],
    matchSummary: { matchedSkillCount: 1, strongestEvidenceScore: 82 },
    displayPosition: i + 1,
  })),
  pagination: { page, limit: 20, total: totalPages * 20, totalPages },
  skillMatchMode: 'all',
});

function skillsBackend(opts: { map?: EmployerTalentSkillMap | number; search?: (q: URLSearchParams) => EmployerTalentSearchResults | number } = {}) {
  const map = opts.map ?? skillMap();
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/talent/skill-map`, () => (typeof map === 'number' ? fail(map, 'Skill map unavailable') : ok(map))),
    http.get(`${API}/organizations/:organizationId/talent/skill-search`, ({ request }) => {
      const r = (opts.search ?? (() => results(1, 1, ['Asha'])))(new URL(request.url).searchParams);
      return typeof r === 'number' ? fail(r, 'Search failed on the server') : ok(r);
    })
  );
}

async function renderSkills() {
  const r = renderWithProviders(<EmployerTalentSkillsPage />, {
    path: `/organizations/${ORG}/employer/talent-skills`,
    route: '/organizations/:organizationId/employer/talent-skills',
  });
  await settle();
  return r;
}

describe('EmployerTalentSkillsPage', () => {
  it('[TC-FE-TAL-012] shows the skill map summary and per-skill counts from the API; search is not run until asked', async () => {
    signInAs('RECRUITER');
    skillsBackend();
    const cap = captureRequests();
    await renderSkills();
    expect(tile('Candidates With Skill Memory')).toBe('12');
    expect(tile('Total Skill Observations')).toBe('58');
    const ts = screen.getByRole('cell', { name: 'TypeScript' }).closest('tr') as HTMLElement;
    expect(within(ts).getAllByRole('cell').slice(0, 5).map((c) => c.textContent)).toEqual(['TypeScript', '9', '40', '7', '1']);
    expect(screen.getByText('Use the filters above to search evidenced skills.')).toBeInTheDocument();
    expect(cap.find('GET', '/talent/skill-search')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-TAL-013] empty skill map explains that no skill memory exists yet', async () => {
    signInAs('COMPANY_OWNER');
    skillsBackend({ map: { summary: { candidateCountWithSkillMemory: 0, uniqueSkillCount: 0, totalSkillObservations: 0 }, skills: [] } });
    await renderSkills();
    expect(screen.getByText(/No evidenced skills yet/)).toBeInTheDocument();
  });

  it('[TC-FE-TAL-014] search sends trimmed text, selected skills (all-match), classification, recency and min strength', async () => {
    signInAs('COMPANY_OWNER');
    let params: URLSearchParams | null = null;
    skillsBackend({
      search: (q) => {
        params = q;
        return results(1, 1, ['Asha']);
      },
    });
    const { user } = await renderSkills();
    await user.click(within(screen.getByRole('cell', { name: 'TypeScript' }).closest('tr') as HTMLElement).getByRole('button', { name: 'Add to Search' }));
    await user.click(within(screen.getByRole('cell', { name: 'Go' }).closest('tr') as HTMLElement).getByRole('button', { name: 'Add to Search' }));
    expect(screen.getByText('Matches all selected skills:')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Candidate or skill name'), '  asha  ');
    await user.selectOptions(screen.getByDisplayValue('Any evidence classification'), 'strong_evidence');
    await user.selectOptions(screen.getByDisplayValue('Any evidence recency'), 'recent');
    await user.type(screen.getByPlaceholderText('Min evidence strength'), '70');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await settle();
    expect(params).not.toBeNull();
    expect(Object.fromEntries(params!.entries())).toEqual({
      search: 'asha',
      skillNodeIds: 'sk-ts,sk-go',
      classification: 'strong_evidence',
      recencyBucket: 'recent',
      minEvidenceStrength: '70',
      page: '1',
      limit: '20',
    });
    const result = screen.getByRole('link', { name: 'Asha Rao' });
    expect(result).toHaveAttribute('href', `/organizations/${ORG}/employer/candidates/cand-1-0`);
    expect(screen.getByText('1 matching skill · strongest evidence 82/100')).toBeInTheDocument();
    expect(screen.getByText(/TypeScript · Strong Evidence \(82\/100\) · Recent · Evidence Stronger/)).toBeInTheDocument();
  });

  it('[TC-FE-TAL-015] a blank search sends only paging params; Clear removes selected skills', async () => {
    signInAs('COMPANY_OWNER');
    let params: URLSearchParams | null = null;
    skillsBackend({
      search: (q) => {
        params = q;
        return results(1, 1, []);
      },
    });
    const { user } = await renderSkills();
    await user.click(within(screen.getByRole('cell', { name: 'Go' }).closest('tr') as HTMLElement).getByRole('button', { name: 'Add to Search' }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('Matches all selected skills:')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await settle();
    expect(Object.fromEntries(params!.entries())).toEqual({ page: '1', limit: '20' });
    expect(screen.getByText('No candidates match these filters.')).toBeInTheDocument();
  });

  it('[TC-FE-TAL-016] paginates results; Previous disabled on page 1 and Next disabled on the last page', async () => {
    signInAs('COMPANY_OWNER');
    const pages: string[] = [];
    skillsBackend({
      search: (q) => {
        const p = Number(q.get('page'));
        pages.push(String(p));
        return results(p, 2, [p === 1 ? 'Asha' : 'Bina']);
      },
    });
    const { user } = await renderSkills();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await settle();
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await settle();
    expect(pages).toEqual(['1', '2']);
    expect(screen.getByRole('link', { name: 'Bina Rao' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('[TC-FE-TAL-017] search error shows the message and Try Again re-runs the search', async () => {
    signInAs('COMPANY_OWNER');
    let fails = true;
    skillsBackend({ search: () => (fails ? 500 : results(1, 1, ['Asha'])) });
    const { user } = await renderSkills();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await settle();
    expect(screen.getByText('Search failed on the server')).toBeInTheDocument();
    fails = false;
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('link', { name: 'Asha Rao' })).toBeInTheDocument();
  });

  it('[TC-FE-TAL-018] skill map error shows the message with Try Again', async () => {
    signInAs('COMPANY_OWNER');
    skillsBackend({ map: 503 });
    const { user } = await renderSkills();
    expect(screen.getByText('Skill map unavailable')).toBeInTheDocument();
    skillsBackend();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('cell', { name: 'TypeScript' })).toBeInTheDocument();
  });

  it('[TC-FE-TAL-019] ORG_MEMBER (no candidates:view) gets "No access" and no skill requests (QA-BL-006)', async () => {
    signInAs('ORG_MEMBER');
    skillsBackend();
    const cap = captureRequests();
    await renderSkills();
    expect(screen.getByText("You don't have permission to view talent skills.")).toBeInTheDocument();
    expect(cap.find('GET', '/talent/skill-map')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-TAL-020] minimum strength input is bounded 0-100', async () => {
    signInAs('COMPANY_OWNER');
    skillsBackend();
    await renderSkills();
    const min = screen.getByPlaceholderText('Min evidence strength');
    expect(min).toHaveAttribute('min', '0');
    expect(min).toHaveAttribute('max', '100');
  });
});
