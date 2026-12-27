// QA-BL-174 — Institute pages have no stale-response protection.
// Students: `search` is a fetchStudents dependency, so every keystroke fires a
// request and a slower response for an earlier term can overwrite the newer
// result. Readiness: switching batches quickly lets the slower response of the
// previously selected batch replace the selected batch's data.
import { describe, expect, it } from 'vitest';
import { http, delay } from 'msw';
import InstituteStudentsPage from '../../pages/institute/InstituteStudentsPage';
import InstituteReadinessPage from '../../pages/institute/InstituteReadinessPage';
import { renderWithProviders } from '../../test/render';
import { API, ok, server } from '../../test/fakeBackend';
import type { InstituteBatchReadinessAnalytics } from '../../api/instituteApi';
import { instPath, instituteSession, makeBatch, makeStudent, page, pagination, settle, trackNetwork } from '../ws6/helpers';

trackNetwork();

const ASHA = makeStudent();
const KIRAN = makeStudent({ id: 'st-2', firstName: 'Kiran', lastName: 'Rao', email: 'kiran@qa.example.com', enrollmentNumber: 'ENR-002' });

const readinessFor = (firstName: string, lastName: string): InstituteBatchReadinessAnalytics => ({
  summary: { totalStudents: 1, studentsAssessed: 1, insufficientData: 0, averageReadinessScore: 70, needsFoundation: 0, developing: 0, interviewReady: 1, strong: 0, excellent: 0 },
  students: [
    {
      student: { id: `st-${firstName}`, firstName, lastName },
      readinessScore: 70,
      readinessLevel: 'interview_ready',
      insufficientData: false,
      interviewsCompleted: 3,
      scoredInterviews: 3,
      components: { overallPerformance: 70, technical: 70, communication: 70, problemSolving: 70, confidence: 70 },
    },
  ],
});

describe('QA-BL-174 stale responses', () => {
  it('[TC-FE-INST-178] the students list shows the result of the latest search term even if an earlier term answers later', async () => {
    instituteSession('owner');
    server.use(
      http.get(`${API}/organizations/:id/courses`, () => ok({ courses: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/branches`, () => ok({ branches: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/batches`, () => ok({ batches: [], pagination: pagination(0, 1, 100) })),
      http.get(`${API}/organizations/:id/students`, async ({ request }) => {
        const search = new URL(request.url).searchParams.get('search');
        if (search === 'k') {
          await delay(300);
          return ok({ students: [KIRAN], pagination: pagination(1) });
        }
        if (search === 'ka') return ok({ students: [], pagination: pagination(0) });
        return ok({ students: [ASHA, KIRAN], pagination: pagination(2) });
      })
    );
    const { user } = renderWithProviders(<InstituteStudentsPage />, {
      path: instPath('/institute/students'),
      route: '/organizations/:organizationId/institute/students',
    });
    await settle();
    await user.type(page().getByPlaceholderText('Search name, email, enrollment #'), 'ka');
    await settle();
    expect(page().queryByText('Kiran Rao')).not.toBeInTheDocument();
    expect(page().queryByText('Asha Student')).not.toBeInTheDocument();
  });

  it('[TC-FE-INST-179] readiness keeps the selected batch\'s data when the previously selected batch answers later', async () => {
    instituteSession('owner');
    server.use(
      http.get(`${API}/organizations/:id/batches`, () =>
        ok({ batches: [makeBatch(), makeBatch({ id: 'ba-2', name: 'DA Evening' })], pagination: pagination(2, 1, 100) })
      ),
      http.get(`${API}/organizations/:id/batches/:batchId/readiness`, async ({ params }) => {
        if (params.batchId === 'ba-1') {
          await delay(300);
          return ok(readinessFor('Slow', 'Batchone'));
        }
        return ok(readinessFor('Fresh', 'Batchtwo'));
      })
    );
    const { user } = renderWithProviders(<InstituteReadinessPage />, {
      path: instPath('/institute/readiness'),
      route: '/organizations/:organizationId/institute/readiness',
    });
    await settle();
    const select = page().getByDisplayValue('Select a batch');
    await user.selectOptions(select, 'ba-1');
    await user.selectOptions(select, 'ba-2');
    await settle();
    expect(page().queryByText(/Slow Batchone/)).not.toBeInTheDocument();
    expect(page().getByText(/Fresh Batchtwo/)).toBeInTheDocument();
  });
});
