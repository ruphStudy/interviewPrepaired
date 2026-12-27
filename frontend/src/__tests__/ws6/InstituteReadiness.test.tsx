import { describe, expect, it } from 'vitest';
import { waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import InstituteReadinessPage from '../../pages/institute/InstituteReadinessPage';
import { renderWithProviders, currentLocation } from '../../test/render';
import { API, COMPANY, SESSIONS, fail, ok, server } from '../../test/fakeBackend';
import type { InstituteBatchReadinessAnalytics } from '../../api/instituteApi';
import { INST, instPath, instituteSession, makeBatch, page, pagination, recorder, settle, trackNetwork, type InstituteRole } from './helpers';

trackNetwork();

const ROUTE = '/organizations/:organizationId/institute/readiness';

const READINESS: InstituteBatchReadinessAnalytics = {
  summary: {
    totalStudents: 3,
    studentsAssessed: 2,
    insufficientData: 1,
    averageReadinessScore: 71.4,
    needsFoundation: 0,
    developing: 1,
    interviewReady: 0,
    strong: 1,
    excellent: 0,
  },
  students: [
    {
      student: { id: 'st-1', firstName: 'Asha', lastName: 'Student' },
      readinessScore: 82.6,
      readinessLevel: 'strong',
      insufficientData: false,
      interviewsCompleted: 4,
      scoredInterviews: 3,
      components: { overallPerformance: 80, technical: 85.2, communication: 78, problemSolving: null, confidence: 70 },
    },
    {
      student: { id: 'st-2', firstName: 'Kiran' },
      readinessScore: null,
      readinessLevel: null,
      insufficientData: true,
      interviewsCompleted: 1,
      scoredInterviews: 0,
      components: { overallPerformance: null, technical: null, communication: null, problemSolving: null, confidence: null },
    },
  ],
};

function setup(opts: { role?: InstituteRole } = {}) {
  instituteSession(opts.role ?? 'owner');
  const rec = recorder();
  server.use(
    http.get(`${API}/organizations/:id/batches`, async ({ request }) => {
      await rec.record(request);
      return ok({ batches: [makeBatch(), makeBatch({ id: 'ba-2', name: 'DA Evening', status: 'inactive' })], pagination: pagination(2, 1, 100) });
    }),
    http.get(`${API}/organizations/:id/batches/:batchId/readiness`, async ({ request }) => {
      await rec.record(request);
      return ok(READINESS);
    })
  );
  const view = renderWithProviders(<InstituteReadinessPage />, { path: instPath('/institute/readiness'), route: ROUTE });
  return { ...view, rec };
}

const batchSelect = () => page().getByDisplayValue('Select a batch') as HTMLSelectElement;

describe('InstituteReadinessPage (M07)', () => {
  it('[TC-FE-INST-141] starts with a batch selector (inactive batches marked) and requests no readiness until a batch is chosen', async () => {
    const { rec } = setup();
    await settle();
    expect(page().getByText('Select a batch to get started')).toBeInTheDocument();
    expect(Array.from(batchSelect().options).map((o) => o.text.trim())).toEqual(['Select a batch', 'FSD Jan 2027', 'DA Evening (inactive)']);
    expect(rec.find('GET', `/organizations/${INST}/batches`)[0].query).toEqual({ limit: '100' });
    expect(rec.find('GET', /\/readiness$/)).toHaveLength(0);
  });

  it('[TC-FE-INST-142] choosing a batch loads its readiness: summary tiles, level badge, rounded score and component chips from the data', async () => {
    const { user, rec } = setup();
    await settle();
    await user.selectOptions(batchSelect(), 'ba-1');
    expect(await page().findByText('Student Readiness')).toBeInTheDocument();
    expect(rec.find('GET', `/organizations/${INST}/batches/ba-1/readiness`)).toHaveLength(1);
    expect((page().getByText('Students assessed').nextElementSibling as HTMLElement).textContent).toBe('2 / 3');
    expect((page().getByText('Avg readiness').nextElementSibling as HTMLElement).textContent).toBe('71');
    const asha = page().getByRole('link', { name: /Asha Student/ }).closest('.px-6') as HTMLElement;
    expect(within(asha).getAllByText('Strong').length).toBeGreaterThan(0);
    expect(asha).toHaveTextContent('83');
    expect(asha).toHaveTextContent('4 interviews completed · 3 scored');
    expect(within(asha).getByText('Technical: 85')).toBeInTheDocument();
    expect(within(asha).getByText('Problem Solving: —')).toBeInTheDocument();
    const kiran = page().getByRole('link', { name: /Kiran/ }).closest('.px-6') as HTMLElement;
    expect(kiran).toHaveTextContent('Not enough completed interviews yet.');
    expect(kiran).toHaveTextContent('—');
  });

  it('[TC-FE-INST-143] a student row links to the institute student detail page (not trainer routes)', async () => {
    const { user } = setup();
    await settle();
    await user.selectOptions(batchSelect(), 'ba-1');
    await user.click(await page().findByRole('link', { name: /Asha Student/ }));
    expect(currentLocation()).toBe(`/organizations/${INST}/institute/students/st-1`);
  });

  it('[TC-FE-INST-144] a readiness error shows the message and Try Again reloads it', async () => {
    const { user } = setup();
    server.use(http.get(`${API}/organizations/:id/batches/:batchId/readiness`, () => fail(403, 'Batch is outside your trainer scope'), { once: true }));
    await settle();
    await user.selectOptions(batchSelect(), 'ba-1');
    expect(await page().findByText('Batch is outside your trainer scope')).toBeInTheDocument();
    await user.click(page().getByRole('button', { name: 'Try Again' }));
    expect(await page().findByText('Student Readiness')).toBeInTheDocument();
  });

  it('[TC-FE-INST-145] a batch list failure is shown inline with its own retry', async () => {
    const { user } = setup();
    let failing = true;
    server.use(
      http.get(`${API}/organizations/:id/batches`, () =>
        failing ? fail(500, 'Batches unavailable') : ok({ batches: [makeBatch()], pagination: pagination(1, 1, 100) })
      )
    );
    await settle();
    expect(page().getByRole('alert')).toHaveTextContent('Batches unavailable');
    failing = false;
    await user.click(within(page().getByRole('alert')).getByRole('button', { name: 'Try Again' }));
    expect(await page().findByDisplayValue('Select a batch')).toBeInTheDocument();
  });

  it('[TC-FE-INST-146] an empty batch shows "No active students" and clearing the selection returns to the start state', async () => {
    const { user } = setup();
    server.use(
      http.get(`${API}/organizations/:id/batches/:batchId/readiness`, () =>
        ok({ ...READINESS, students: [], summary: { ...READINESS.summary, totalStudents: 0, studentsAssessed: 0, developing: 0, strong: 0, averageReadinessScore: null } })
      )
    );
    await settle();
    await user.selectOptions(batchSelect(), 'ba-1');
    expect(await page().findByText('No active students in this batch.')).toBeInTheDocument();
    await user.selectOptions(page().getByDisplayValue('FSD Jan 2027'), '');
    await waitFor(() => expect(page().getByText('Select a batch to get started')).toBeInTheDocument());
  });

  it('[TC-FE-INST-147] an institute member (no analytics:view) gets "No access" and no batch request', async () => {
    const { rec } = setup({ role: 'member' });
    await settle();
    expect(page().getByText("You don't have permission to view placement readiness.")).toBeInTheDocument();
    expect(rec.find('GET', `/organizations/${INST}/batches`)).toHaveLength(0);
  });

  it('[TC-FE-INST-148] an institute admin can review readiness', async () => {
    setup({ role: 'admin' });
    await settle();
    expect(batchSelect()).toBeInTheDocument();
  });

  it('[TC-FE-INST-149] a company owner sees that placement readiness is institute-only', async () => {
    SESSIONS.COMPANY_OWNER();
    renderWithProviders(<InstituteReadinessPage />, { path: `/organizations/${COMPANY.id}/institute/readiness`, route: ROUTE });
    await settle();
    expect(page().getByText('Placement readiness is only available for institute organizations.')).toBeInTheDocument();
  });
});
