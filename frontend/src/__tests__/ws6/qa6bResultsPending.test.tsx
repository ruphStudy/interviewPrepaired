/**
 * QA-6B — QA-BL-130 (approved): while an institute is suspended, an attempt it already started can be submitted but
 * its AI evaluation and report are held. The report endpoints answer 200 with reportStatus 'held'; the student must
 * see a clear "Results pending" state, never an error and never a partial score.
 */
import { describe, expect, it } from 'vitest';
import { http } from 'msw';
import ReportDashboard from '../../pages/ReportDashboard';
import StudentAssignmentResultPage from '../../pages/student/StudentAssignmentResultPage';
import { renderWithProviders } from '../../test/render';
import { API, INSTITUTE, SESSIONS, ok, server } from '../../test/fakeBackend';
import type { StudentAssignmentRow } from '../../api/studentPortalApi';
import { makeReport, page, trackNetwork } from './helpers';
import { report as practiceReport, INTERVIEW_ID } from '../ws2/helpers';

trackNetwork();

const heldAssignment: StudentAssignmentRow = {
  assignmentId: 'as-held',
  organization: { id: INSTITUTE.id, name: INSTITUTE.name },
  student: { id: 'stu-1', firstName: 'Asha', lastName: 'Student', enrollmentNumber: 'ENR-001' },
  template: { id: 'tp-1', name: 'Frontend Mock Round' },
  status: 'completed',
  interviewId: 'iv-held',
  createdAt: '2026-11-20T10:00:00.000Z',
} as StudentAssignmentRow;

describe('QA-BL-130 results pending (held evaluation)', () => {
  it('[TC-QA6B-SUS-030] the student assignment result page shows "Results pending" with the institute name, and no score or error', async () => {
    SESSIONS.STUDENT();
    server.use(
      http.get(`${API}/student-portal/assignments/:assignmentId/result`, () =>
        ok({ assignment: heldAssignment, report: makeReport({ finalReport: undefined, reportStatus: 'held' }) })
      )
    );
    renderWithProviders(<StudentAssignmentResultPage />, { path: '/student/assignments/as-held/result', route: '/student/assignments/:assignmentId/result' });

    expect(await page().findByRole('heading', { name: 'Results pending' })).toBeInTheDocument();
    expect(page().getByRole('status')).toHaveTextContent(`once ${INSTITUTE.name}'s account is active again`);
    expect(page().queryByText("Couldn't load result")).not.toBeInTheDocument();
    expect(page().queryByText('Avg Score')).not.toBeInTheDocument();
    expect(page().queryByText('/ 10.0')).not.toBeInTheDocument();
  });

  it('[TC-QA6B-SUS-031] the full report page shows "Results pending" instead of an empty report when reportStatus is held', async () => {
    SESSIONS.INDIVIDUAL_USER();
    server.use(
      http.get(`${API}/interview/report/:id`, () => ok({ report: practiceReport({ finalReport: undefined, reportStatus: 'held' }) })),
      http.get(`${API}/interview/history`, () => ok({ interviews: [], pagination: { page: 1, limit: 10, total: 0, pages: 0 } }))
    );
    renderWithProviders(<ReportDashboard />, { path: `/report/${INTERVIEW_ID}`, route: '/report/:interviewId' });

    expect(await page().findByRole('heading', { name: 'Results pending' })).toBeInTheDocument();
    expect(page().getByText(/Your answers have been saved/)).toBeInTheDocument();
    expect(page().queryByText('Error Loading Report')).not.toBeInTheDocument();
    expect(page().queryByText('Interview Performance Report')).not.toBeInTheDocument();
  });
});
