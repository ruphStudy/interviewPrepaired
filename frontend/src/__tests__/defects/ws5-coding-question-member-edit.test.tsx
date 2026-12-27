// QA-BL-168: the coding question editor offers editing (enabled fields, Save Changes, Add Test Case,
// Remove) on a draft to roles without interviews:manage (plain member, any role in an archived
// organization). The backend refuses every one of these writes (PATCH / test-case POST / DELETE require
// INTERVIEWS_MANAGE), so the user can fill in a form that can never be saved.
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http } from 'msw';
import EmployerCodingQuestionDetailPage from '../../pages/employer/EmployerCodingQuestionDetailPage';
import { renderWithProviders } from '../../test/render';
import { API, ARCHIVED_COMPANY, ok, server, settle, sidebarNotificationsHandler, signInAs } from '../ws5/helpers';

const draft = {
  id: 'cq-1',
  organizationId: 'org-company',
  jobId: 'job-1',
  questionVersion: 'v1',
  title: 'Two Sum',
  description: 'Return indexes of two numbers adding up to target.',
  difficulty: 'easy',
  supportedLanguages: ['javascript'],
  competencyNames: [],
  skills: [],
  constraints: [],
  examples: [],
  timeLimitMs: 2000,
  memoryLimitMb: 256,
  status: 'draft',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const sampleCase = {
  id: 'tc-1',
  codingQuestionId: 'cq-1',
  type: 'sample',
  input: '1',
  expectedOutput: '1',
  weight: 1,
  order: 1,
  status: 'active',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

function backend() {
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/coding-questions/:id`, () => ok(draft)),
    http.get(`${API}/organizations/:organizationId/coding-questions/:id/test-cases`, () => ok({ testCases: [sampleCase] }))
  );
}

async function renderDetail() {
  renderWithProviders(<EmployerCodingQuestionDetailPage />, {
    path: '/organizations/org-company/employer/coding-questions/cq-1',
    route: '/organizations/:organizationId/employer/coding-questions/:codingQuestionId',
  });
  await settle();
}

describe('QA-BL-168 coding question editor without interviews:manage', () => {
  it('[TC-FE-CODE-028] ORG_MEMBER sees a draft read-only: no Save Changes, no Add Test Case, no Remove, fields disabled', async () => {
    signInAs('ORG_MEMBER');
    backend();
    await renderDetail();
    expect(screen.getByRole('heading', { name: 'Two Sum' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Test Case' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Two Sum')).toBeDisabled();
  });

  it('[TC-FE-CODE-029] owner of an archived organization cannot edit a draft question', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    backend();
    await renderDetail();
    expect(screen.getByRole('heading', { name: 'Two Sum' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Test Case' })).not.toBeInTheDocument();
  });
});
