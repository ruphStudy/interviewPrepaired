/**
 * QA Phase 4 (workstream C): employer intelligence and settings screens (M12 coding, M13 talent analytics,
 * knowledge base, integrations, collaboration mentions and notifications). Charts are waited out with
 * waitForChartsStable; each loading, empty, error and restricted state is its own screen.
 */
import type { Page } from '@playwright/test';
import { screenSuite, waitForChartsStable } from '../support/screens';
import { expect, type App } from '../support/test';
import type { HttpHandler } from '../support/msw';
import {
  EMP,
  codingQuestionDetail,
  codingQuestions,
  integrations,
  knowledgeBaseDetail,
  knowledgeBases,
  mention,
  mentions,
  notification,
  notifications,
  pending,
  talentIntelligence,
  talentSkills,
} from '../support/fixtures/employer';

const using = (...handlers: HttpHandler[]) => (app: App) => {
  app.api.use(...handlers);
};
const main = (page: Page) => page.locator('main');
const title = (text: string | RegExp) => async (page: Page) => {
  await expect(main(page).locator('h1', { hasText: text }).first()).toBeVisible();
};
const shows = (text: string | RegExp) => async (page: Page) => {
  await expect(main(page).getByText(text).first()).toBeVisible();
};
const titleAnd = (h1: string | RegExp, text: string | RegExp) => async (page: Page) => {
  await title(h1)(page);
  await shows(text)(page);
};

const MENTIONS = [mention(1), mention(2, { author: { membershipId: 'mem-rec', displayName: 'Riya Recruiter' }, candidate: { firstName: 'Neha', lastName: 'Iyer' } })];
const NOTIFICATIONS = [
  notification(),
  notification({ id: 'n-2', type: 'collaborator_assigned', read: true, actor: { membershipId: 'mem-rec', displayName: 'Riya Recruiter' }, context: { collaborationRole: 'reviewer' } }),
];

screenSuite('Employer intelligence and settings screens', [
  // --- Talent intelligence (M13) -----------------------------------------
  {
    id: 'TC-UI-EMP-020',
    title: 'Employer talent intelligence dashboard',
    path: `${EMP}/talent-intelligence`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(...talentIntelligence()),
    ready: async (page) => {
      await titleAnd('Talent Intelligence', 'System Design')(page);
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-EMP-021',
    title: 'Employer talent intelligence analytics not built',
    path: `${EMP}/talent-intelligence`,
    role: 'COMPANY_OWNER',
    setup: using(...talentIntelligence({ analytics: { built: false } })),
    ready: async (page) => {
      await titleAnd('Talent Intelligence', 'System Design')(page);
      await waitForChartsStable(page);
    },
  },
  {
    id: 'TC-UI-EMP-022',
    title: 'Employer talent intelligence error',
    path: `${EMP}/talent-intelligence`,
    role: 'COMPANY_OWNER',
    setup: using(...talentIntelligence({ dashboard: 500, analytics: 500 })),
    ready: titleAnd('Talent Intelligence', /unavailable|Couldn't load/i),
  },
  {
    id: 'TC-UI-EMP-023',
    title: 'Employer talent intelligence loading',
    path: `${EMP}/talent-intelligence`,
    role: 'COMPANY_OWNER',
    settle: false,
    setup: using(pending('/organizations/:organizationId/talent-intelligence/dashboard'), pending('/organizations/:organizationId/outcome-quality-analytics')),
    ready: title('Talent Intelligence'),
  },
  {
    id: 'TC-UI-EMP-024',
    title: 'Employer talent skills',
    path: `${EMP}/talent-skills`,
    role: 'COMPANY_OWNER',
    setup: using(...talentSkills()),
    ready: titleAnd('Talent Skills', 'TypeScript'),
  },
  {
    id: 'TC-UI-EMP-025',
    title: 'Employer talent skills error',
    path: `${EMP}/talent-skills`,
    role: 'COMPANY_OWNER',
    setup: using(...talentSkills(500)),
    ready: titleAnd('Talent Skills', /Skill map unavailable|Couldn't load/),
  },
  // --- Collaboration ------------------------------------------------------
  { id: 'TC-UI-EMP-026', title: 'Employer mentions', path: `${EMP}/mentions`, role: 'COMPANY_OWNER', setup: using(mentions(MENTIONS)), ready: titleAnd('Mentions', 'Riya Recruiter') },
  { id: 'TC-UI-EMP-027', title: 'Employer mentions empty', path: `${EMP}/mentions`, role: 'COMPANY_OWNER', setup: using(mentions([])), ready: titleAnd('Mentions', 'No mentions yet.') },
  { id: 'TC-UI-EMP-028', title: 'Employer mentions error', path: `${EMP}/mentions`, role: 'COMPANY_OWNER', setup: using(mentions(500)), ready: titleAnd('Mentions', 'Mentions service unavailable') },
  {
    id: 'TC-UI-EMP-029',
    title: 'Employer notifications',
    path: `${EMP}/notifications`,
    role: 'COMPANY_OWNER',
    setup: using(notifications(NOTIFICATIONS)),
    ready: titleAnd('Notifications', 'Riya Recruiter added you as a collaborator'),
  },
  {
    id: 'TC-UI-EMP-030',
    title: 'Employer notifications restricted candidate for member',
    path: `${EMP}/notifications`,
    role: 'ORG_MEMBER',
    setup: using(notifications([notification({ candidate: undefined, candidateDetailsRestricted: true }), notification({ id: 'n-2', read: true, candidate: undefined, candidateDetailsRestricted: true })])),
    ready: titleAnd('Notifications', 'Candidate details restricted'),
  },
  { id: 'TC-UI-EMP-031', title: 'Employer notifications empty', path: `${EMP}/notifications`, role: 'COMPANY_OWNER', setup: using(notifications([])), ready: titleAnd('Notifications', 'No notifications yet.') },
  {
    id: 'TC-UI-EMP-032',
    title: 'Employer notifications error',
    path: `${EMP}/notifications`,
    role: 'COMPANY_OWNER',
    setup: using(notifications([], { status: 500 })),
    ready: titleAnd('Notifications', 'Notifications are temporarily unavailable'),
  },
  // --- Knowledge base -----------------------------------------------------
  { id: 'TC-UI-EMP-033', title: 'Employer knowledge bases', path: `${EMP}/knowledge-base`, role: 'COMPANY_OWNER', setup: using(knowledgeBases()), ready: titleAnd('Knowledge Base', 'Engineering Standards') },
  { id: 'TC-UI-EMP-034', title: 'Employer knowledge bases empty', path: `${EMP}/knowledge-base`, role: 'COMPANY_OWNER', setup: using(knowledgeBases([])), ready: titleAnd('Knowledge Base', 'No knowledge bases yet.') },
  { id: 'TC-UI-EMP-035', title: 'Employer knowledge bases error', path: `${EMP}/knowledge-base`, role: 'COMPANY_OWNER', setup: using(knowledgeBases(500)), ready: titleAnd('Knowledge Base', 'Knowledge service down') },
  {
    id: 'TC-UI-EMP-036',
    title: 'Employer knowledge base create form',
    path: `${EMP}/knowledge-base`,
    role: 'COMPANY_OWNER',
    setup: using(knowledgeBases()),
    ready: async (page) => {
      await titleAnd('Knowledge Base', 'Engineering Standards')(page);
      await main(page).getByRole('button', { name: 'Create Knowledge Base' }).click();
      await expect(main(page).getByRole('button', { name: /Create|Save/ }).last()).toBeVisible();
    },
  },
  {
    id: 'TC-UI-EMP-037',
    title: 'Employer knowledge base detail',
    path: `${EMP}/knowledge-base/kb-1`,
    role: 'COMPANY_OWNER',
    setup: using(...knowledgeBaseDetail()),
    ready: titleAnd('Engineering Standards', 'API Guidelines'),
  },
  {
    id: 'TC-UI-EMP-038',
    title: 'Employer knowledge base not found',
    path: `${EMP}/knowledge-base/kb-404`,
    role: 'COMPANY_OWNER',
    setup: using(...knowledgeBaseDetail(null)),
    ready: shows('Knowledge base not found'),
  },
  // --- Coding assessments (M12) -------------------------------------------
  { id: 'TC-UI-EMP-039', title: 'Employer coding questions', path: `${EMP}/coding-questions`, role: 'COMPANY_OWNER', setup: using(...codingQuestions()), ready: titleAnd('Coding Assessments', 'Two Sum') },
  { id: 'TC-UI-EMP-040', title: 'Employer coding questions empty', path: `${EMP}/coding-questions`, role: 'COMPANY_OWNER', setup: using(...codingQuestions([])), ready: titleAnd('Coding Assessments', 'No coding questions yet.') },
  { id: 'TC-UI-EMP-041', title: 'Employer coding questions error', path: `${EMP}/coding-questions`, role: 'COMPANY_OWNER', setup: using(...codingQuestions(500)), ready: titleAnd('Coding Assessments', 'Coding service unavailable') },
  {
    id: 'TC-UI-EMP-042',
    title: 'Employer coding question create form',
    path: `${EMP}/coding-questions`,
    role: 'COMPANY_OWNER',
    setup: using(...codingQuestions()),
    ready: async (page) => {
      await titleAnd('Coding Assessments', 'Two Sum')(page);
      await main(page).getByRole('button', { name: 'Create', exact: true }).click();
      await expect(main(page).getByRole('heading', { name: 'Create Coding Question' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-EMP-043',
    title: 'Employer coding question detail',
    path: `${EMP}/coding-questions/cq-1`,
    role: 'COMPANY_OWNER',
    visual: true,
    setup: using(...codingQuestionDetail()),
    ready: titleAnd('Two Sum', 'Test Cases'),
  },
  {
    id: 'TC-UI-EMP-044',
    title: 'Employer coding question not found',
    path: `${EMP}/coding-questions/cq-404`,
    role: 'COMPANY_OWNER',
    setup: using(...codingQuestionDetail(null)),
    ready: shows('Coding question not found'),
  },
  // --- Integrations -------------------------------------------------------
  {
    id: 'TC-UI-EMP-045',
    title: 'Employer integrations with deliveries',
    path: `${EMP}/integrations`,
    role: 'COMPANY_OWNER',
    setup: using(...integrations()),
    ready: async (page) => {
      await titleAnd('Integrations', 'Slack notifier')(page);
      await main(page).getByRole('button', { name: 'Recent Deliveries' }).first().click();
      await expect(main(page).getByRole('button', { name: 'Hide Deliveries' })).toBeVisible();
    },
  },
  {
    id: 'TC-UI-EMP-046',
    title: 'Employer integrations add form',
    path: `${EMP}/integrations`,
    role: 'COMPANY_OWNER',
    setup: using(...integrations([])),
    ready: async (page) => {
      await title('Integrations')(page);
      await main(page).getByRole('button', { name: 'Add Integration' }).click();
      await expect(main(page).getByRole('heading', { name: 'Add Integration' })).toBeVisible();
    },
  },
  { id: 'TC-UI-EMP-047', title: 'Employer integrations error', path: `${EMP}/integrations`, role: 'COMPANY_OWNER', setup: using(...integrations(500)), ready: titleAnd('Integrations', 'Integrations unavailable') },
]);
