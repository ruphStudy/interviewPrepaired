/**
 * QA Phase 5, workstream E6: cross-organization isolation (P0-06), full stack.
 *
 * Two companies and two institutes, each with real data created through the real API. The owner, admin and
 * recruiter (company) or trainer (institute) of organization A open organization B's ids in the browser — under B's
 * URL and under A's own URL — and must get the product's "no access" / not-found screen with none of B's data on
 * the page or in any backend response; the same ids over the real API are refused (403/404); A's list and search
 * endpoints never include B's records; the switcher only offers organizations the user belongs to; and after an
 * inaccessible URL the last valid active organization is kept (QA-5 behaviour). B's stored data is unchanged.
 */
import { test, expect, signIn } from '../support/e2e';
import {
  COMPANY_COLLECTIONS,
  INSTITUTE_COLLECTIONS,
  addInvitedMember,
  companyWithData,
  expectNoSecretsOnPage,
  expectOrganizationUnavailable,
  instituteWithData,
  leaksIn,
  oid,
  orgFingerprint,
  short,
  superAdmin,
  watchBackend,
  actAs,
} from '../support/security';
import type { Page } from '@playwright/test';

/** Opens each path, expects the given screen, and that none of the secrets reach the page or its responses. */
async function probePages(page: Page, foreignOrgId: string, secrets: string[], paths: string[], expectScreen: (p: Page) => Promise<void>) {
  const watch = watchBackend(page);
  for (const path of paths) {
    await page.goto(path);
    await expectScreen(page);
    await expect(page.getByText('Loading organization...')).toHaveCount(0);
    await expectNoSecretsOnPage(page, secrets);
  }
  watch.stop();
  expect(leaksIn(await watch.settle(), foreignOrgId, secrets), 'backend responses about the other organization').toEqual([]);
}

/** The switcher lists only the user's own organizations. */
async function switcherOptions(page: Page, activeName: string): Promise<string> {
  const trigger = page.locator('button[aria-expanded]:visible').filter({ hasText: activeName });
  await trigger.click();
  const menu = trigger.locator('xpath=following-sibling::div[2]');
  await expect(menu.getByRole('button', { name: 'Personal' })).toBeVisible();
  const text = await menu.innerText();
  await trigger.locator('xpath=following-sibling::div[1]').click(); // the backdrop closes the list
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  return text;
}

test.describe('Cross-organization isolation (E6)', () => {
  test('[TC-E2E-P0-06] Company: owner, admin and recruiter of company A cannot see any of company B\'s data by URL, API, list/search or the switcher', async ({ page, api, db }) => {
    test.setTimeout(240_000);
    const A = await companyWithData(api, 'p006a', { ownerName: 'Meera Pillai', orgName: `Kestrel Payments ${short()}`, jobTitle: 'Android Engineer (Payments SDK)', candidate: ['Rhea', 'Fernandes'] });
    const B = await companyWithData(api, 'p006b', { ownerName: 'Gaurav Malhotra', orgName: `Orion Freight ${short()}`, jobTitle: 'Fleet Telematics Architect', candidate: ['Siddharth', 'Venkataraman'] });
    const adminA = await addInvitedMember(api, A.owner, A.orgId, 'admin', 'Nisha Kapoor');
    const recruiterA = await addInvitedMember(api, A.owner, A.orgId, 'recruiter', 'Imran Qureshi');
    const secrets = [B.orgName, B.jobTitle, B.candidateName, B.candidateEmail, 'Gaurav Malhotra', B.owner.email];
    const before = await orgFingerprint(db, B.orgId, COMPANY_COLLECTIONS);

    const bUrls = [
      `/organizations/${B.orgId}/dashboard`,
      `/organizations/${B.orgId}/profile`,
      `/organizations/${B.orgId}/members`,
      `/organizations/${B.orgId}/settings`,
      `/organizations/${B.orgId}/employer/jobs`,
      `/organizations/${B.orgId}/employer/jobs/${B.jobId}`,
      `/organizations/${B.orgId}/employer/candidates`,
      `/organizations/${B.orgId}/employer/candidates/${B.candidateId}`,
      `/organizations/${B.orgId}/employer/applications/${B.applicationId}`,
      `/organizations/${B.orgId}/employer/billing`,
      `/organizations/${B.orgId}/employer/recruiters`,
    ];
    // B's ids under A's own (accessible) URL: the record is looked up inside A only.
    const crossIdUrls: Array<[string, RegExp]> = [
      [`/organizations/${A.orgId}/employer/jobs/${B.jobId}`, /not found|couldn't load|failed to load/i],
      [`/organizations/${A.orgId}/employer/candidates/${B.candidateId}`, /not found|couldn't load|failed to load/i],
      [`/organizations/${A.orgId}/employer/applications/${B.applicationId}`, /not found|couldn't load|failed to load/i],
    ];

    for (const [who, account] of [['owner', A.owner], ['admin', adminA], ['recruiter', recruiterA]] as const) {
      await test.step(`${who} of A in the browser`, async () => {
        if (who === 'owner') await signIn(page, account.token, { activeOrganizationId: A.orgId });
        else await actAs(page, account.token, A.orgId);
        await page.goto(`/organizations/${A.orgId}/employer/jobs`);
        await expect(page.getByText(A.jobTitle)).toBeVisible();

        await probePages(page, B.orgId, secrets, bUrls, expectOrganizationUnavailable);
        const watch = watchBackend(page);
        for (const [path, message] of crossIdUrls) {
          await page.goto(path);
          await expect(page.getByText(message).first()).toBeVisible();
          await expectNoSecretsOnPage(page, secrets);
        }
        watch.stop();
        const seen = await watch.settle();
        expect(leaksIn(seen, B.orgId, secrets)).toEqual([]);
        // The lookups of B's ids inside A were answered "not found", never with data.
        for (const id of [B.jobId, B.candidateId, B.applicationId]) {
          const hits = seen.filter((r) => r.url.split('?')[0].includes(id)); // the id in the path (a list filtered by it inside A is fine)
          expect(hits.length, `requests for ${id}`).toBeGreaterThan(0);
          expect(hits.every((r) => r.status === 404 || r.status === 403), `${id}: ${hits.map((h) => `${h.url} ${h.status}`).join(', ')}`).toBe(true);
        }

        // QA-5: the inaccessible URLs did not replace the last valid active organization.
        expect(await page.evaluate(() => localStorage.getItem('activeOrganizationId'))).toBe(A.orgId);
        await page.goto(`/organizations/${A.orgId}/employer/jobs`);
        await expect(page.getByText(A.jobTitle)).toBeVisible();
        // The switcher offers only A (and Personal); B can never be chosen.
        const options = await switcherOptions(page, A.orgName);
        expect(options).toContain(A.orgName);
        expect(options).not.toContain(B.orgName);
        // A's own job search for B's job title finds nothing.
        await page.getByRole('textbox', { name: 'Search jobs' }).fill('Fleet Telematics');
        await expect(page.getByText(A.jobTitle)).toHaveCount(0);
        await expect(page.getByText(B.jobTitle)).toHaveCount(0);
      });

      await test.step(`${who} of A over the API`, async () => {
        const t = account.token;
        const b = `/organizations/${B.orgId}`;
        const a = `/organizations/${A.orgId}`;
        const refused = [403, 404];
        for (const path of [b, `${b}/access`, `${b}/dashboard`, `${b}/members`, `${b}/jobs`, `${b}/jobs/${B.jobId}`, `${b}/candidates`, `${b}/candidates/${B.candidateId}`, `${b}/applications/${B.applicationId}`, `${b}/billing/orders`, `${b}/billing/subscription`, `${b}/interview-credits`]) {
          const res = await api.call('GET', path, { token: t });
          expect(refused, `GET ${path} -> ${res.status}`).toContain(res.status);
          expect(JSON.stringify(res.body)).not.toContain(B.jobTitle);
        }
        for (const path of [`${a}/jobs/${B.jobId}`, `${a}/candidates/${B.candidateId}`, `${a}/applications/${B.applicationId}`, `${a}/applications/${B.applicationId}/timeline`]) {
          const res = await api.call('GET', path, { token: t });
          expect(res.status, `GET ${path}`).toBe(404);
        }
        // Writes against B (directly, or B's ids through A) are refused.
        const writes: Array<[('PUT' | 'POST'), string, unknown]> = [
          ['PUT', `${b}/jobs/${B.jobId}`, { title: 'Hijacked title' }],
          ['POST', `${b}/jobs`, { title: 'Planted job' }],
          ['PUT', `${a}/jobs/${B.jobId}`, { title: 'Hijacked title' }],
          ['POST', `${a}/jobs/${B.jobId}/status`, { status: 'closed' }],
          ['PUT', `${a}/candidates/${B.candidateId}`, { firstName: 'Hijacked' }],
          ['POST', `${a}/applications/${B.applicationId}/notes`, { body: 'Planted note' }],
          ['POST', `${a}/applications`, { jobId: B.jobId, candidateId: A.candidateId, source: 'referral' }],
        ];
        for (const [method, path, data] of writes) {
          const res = await api.call(method, path, { token: t, data });
          expect([400, 403, 404], `${method} ${path} -> ${res.status}`).toContain(res.status);
        }
        // A's lists and searches never include B's records.
        const lists = [
          `${a}/jobs?limit=100`,
          `${a}/jobs?search=${encodeURIComponent('Fleet Telematics')}`,
          `${a}/candidates?limit=100`,
          `${a}/candidates?search=${encodeURIComponent('Venkataraman')}`,
          `${a}/applications?limit=100`,
          `${a}/members`,
        ];
        for (const path of lists) {
          const res = await api.call('GET', path, { token: t });
          if (who !== 'recruiter' || !path.endsWith('/members')) expect(res.status, `GET ${path}`).toBe(200);
          const body = JSON.stringify(res.body);
          for (const s of [B.jobTitle, B.candidateName, B.candidateEmail, B.jobId, B.candidateId, B.applicationId]) expect(body, `${path} includes ${s}`).not.toContain(s);
        }
        const search = await api.call('GET', `${a}/candidates?search=${encodeURIComponent('Venkataraman')}`, { token: t });
        expect(search.body.data.candidates).toEqual([]);
        // The user's own organization list (the switcher's source) excludes B.
        const mine = await api.call('GET', '/organizations?limit=100', { token: t, expected: 200 });
        const ids = mine.body.data.organizations.map((o: { id: string }) => o.id);
        expect(ids).toContain(A.orgId);
        expect(ids).not.toContain(B.orgId);
      });
    }

    // A Super Admin has no membership either: B's organization data is not readable through organization routes.
    const admin = await superAdmin(api);
    for (const path of [`/organizations/${B.orgId}/jobs`, `/organizations/${B.orgId}/candidates/${B.candidateId}`]) {
      expect([403, 404]).toContain((await api.call('GET', path, { token: admin.token })).status);
    }

    // B's data is exactly as it was; nothing was planted in A from B's ids.
    expect(await orgFingerprint(db, B.orgId, COMPANY_COLLECTIONS)).toBe(before);
    expect(await db.collection('employer_job_applications').countDocuments({ organizationId: oid(A.orgId) })).toBe(1);
    expect(await db.collection('employer_jobs').countDocuments({ title: { $in: ['Hijacked title', 'Planted job'] } })).toBe(0);
    expect(await db.collection('employer_job_application_notes').countDocuments({ body: 'Planted note' })).toBe(0);
  });

  test('[TC-E2E-SEC-001] Institute: owner, admin and trainer of institute A cannot see any of institute B\'s students, batches, assignments, reports or billing by URL, API or search', async ({ page, api, db }) => {
    test.setTimeout(240_000);
    const A = await instituteWithData(api, 'sec001a', {
      ownerName: 'Dr. Lakshmi Narayanan',
      orgName: `Coimbatore Engineering Academy ${short()}`,
      branch: 'Peelamedu Campus',
      course: 'B.E. Computer Science',
      batch: 'CSE 2026 Batch A',
      student: ['Karthik', 'Subramaniam'],
      template: 'Data Structures Mock',
    });
    const B = await instituteWithData(api, 'sec001b', {
      ownerName: 'Prof. Anil Deshmukh',
      orgName: `Pune Institute of Commerce ${short()}`,
      branch: 'Shivajinagar Centre',
      course: 'B.Com Accounting',
      batch: 'BCOM Evening 2026',
      student: ['Aishwarya', 'Kulkarni'],
      template: 'Financial Accounting Viva',
    });
    const adminA = await addInvitedMember(api, A.owner, A.orgId, 'admin', 'Revathi Krishnan');
    const trainerA = await addInvitedMember(api, A.owner, A.orgId, 'trainer', 'Senthil Kumar');
    const trainerMember = await db.collection('organization_members').findOne({ organizationId: oid(A.orgId), userId: oid(trainerA.id) });
    await api.call('POST', `/organizations/${A.orgId}/trainers/${trainerMember!._id}/assignments`, { token: A.owner.token, data: { batchId: A.batchId }, expected: [200, 201] });
    const secrets = [B.orgName, B.studentName, B.studentEmail, B.batchName, B.courseName, B.branchName, B.templateName, 'Prof. Anil Deshmukh'];
    const before = await orgFingerprint(db, B.orgId, INSTITUTE_COLLECTIONS);

    const ib = (p: string) => `/organizations/${B.orgId}/${p}`;
    const bUrls = [
      ib('dashboard'),
      ib('members'),
      ib('institute/profile'),
      ib('institute/branches'),
      ib('institute/batches'),
      ib('institute/students'),
      ib(`institute/students/${B.studentId}`),
      ib('institute/templates'),
      ib('institute/interview-assignments'),
      ib('institute/readiness'),
      ib('institute/billing'),
      ib('trainer'),
      ib(`trainer/students/${B.studentId}/reports`),
      ib(`trainer/batches/${B.batchId}/analytics`),
    ];

    for (const [who, account] of [['owner', A.owner], ['admin', adminA], ['trainer', trainerA]] as const) {
      await test.step(`${who} of A in the browser`, async () => {
        if (who === 'owner') await signIn(page, account.token, { activeOrganizationId: A.orgId });
        else await actAs(page, account.token, A.orgId);
        await page.goto(`/organizations/${A.orgId}/institute/students`);
        await expect(page.getByRole('cell', { name: A.studentEmail })).toBeVisible();

        await probePages(page, B.orgId, secrets, bUrls, expectOrganizationUnavailable);
        // B's ids under A's own URL.
        const watch = watchBackend(page);
        const cross = [
          `/organizations/${A.orgId}/institute/students/${B.studentId}`,
          `/organizations/${A.orgId}/trainer/students/${B.studentId}/reports`,
          `/organizations/${A.orgId}/trainer/batches/${B.batchId}/analytics`,
          `/organizations/${A.orgId}/trainer/batches/${B.batchId}/readiness`,
        ];
        for (const path of cross) {
          await page.goto(path);
          await expect(page.getByText(/not found|couldn't load|failed to load|no access|don't have|available only to trainers/i).first()).toBeVisible();
          await expectNoSecretsOnPage(page, secrets);
        }
        watch.stop();
        const seen = await watch.settle();
        expect(leaksIn(seen, B.orgId, secrets)).toEqual([]);
        // (Trainer-only pages do not request anything for an owner/admin, so not every id is requested by every role.)
        expect(seen.filter((r) => r.url.includes(B.studentId)).length, 'B student id requested').toBeGreaterThan(0);
        for (const id of [B.studentId, B.batchId]) {
          const hits = seen.filter((r) => r.url.split('?')[0].includes(id)); // the id in the path (a list filtered by it inside A is fine)
          expect(hits.every((r) => r.status === 404 || r.status === 403), `${id}: ${hits.map((h) => `${h.url} ${h.status}`).join(', ')}`).toBe(true);
        }
        expect(await page.evaluate(() => localStorage.getItem('activeOrganizationId'))).toBe(A.orgId);
        // A's student search for B's student finds nothing; A's own student is still listed.
        await page.goto(`/organizations/${A.orgId}/institute/students`);
        await expect(page.getByRole('cell', { name: A.studentEmail })).toBeVisible();
        const options = await switcherOptions(page, A.orgName);
        expect(options).not.toContain(B.orgName);
      });

      await test.step(`${who} of A over the API`, async () => {
        const t = account.token;
        const b = `/organizations/${B.orgId}`;
        const a = `/organizations/${A.orgId}`;
        for (const path of [
          b,
          `${b}/students`,
          `${b}/students/${B.studentId}`,
          `${b}/batches/${B.batchId}`,
          `${b}/branches`,
          `${b}/courses`,
          `${b}/interview-templates/${B.templateId}`,
          `${b}/interview-assignments`,
          `${b}/interview-assignments/${B.assignmentId}`,
          `${b}/trainer-students/${B.studentId}/reports`,
          `${b}/batches/${B.batchId}/readiness`,
          `${b}/billing/orders`,
          `${b}/interview-credits`,
          `${b}/trainers`,
        ]) {
          const res = await api.call('GET', path, { token: t });
          expect([403, 404], `GET ${path} -> ${res.status}`).toContain(res.status);
        }
        for (const path of [
          `${a}/students/${B.studentId}`,
          `${a}/batches/${B.batchId}`,
          `${a}/interview-templates/${B.templateId}`,
          `${a}/interview-assignments/${B.assignmentId}`,
          `${a}/trainer-students/${B.studentId}/reports`,
          `${a}/trainer-batches/${B.batchId}/analytics`,
        ]) {
          const res = await api.call('GET', path, { token: t });
          expect([403, 404], `GET ${path} -> ${res.status}`).toContain(res.status);
          expect(JSON.stringify(res.body)).not.toContain(B.studentName);
        }
        const writes: Array<[('PUT' | 'POST' | 'DELETE'), string, unknown]> = [
          ['PUT', `${b}/students/${B.studentId}`, { firstName: 'Hijacked' }],
          ['POST', `${b}/students`, { firstName: 'Planted' }],
          ['PUT', `${a}/students/${B.studentId}`, { firstName: 'Hijacked' }],
          ['DELETE', `${a}/batches/${B.batchId}`, undefined],
          ['POST', `${a}/interview-assignments/${B.assignmentId}/cancel`, {}],
          ['POST', `${a}/interview-assignments`, { templateId: B.templateId, studentIds: [A.studentId] }],
          ['POST', `${a}/interview-assignments`, { templateId: A.templateId, studentIds: [B.studentId] }],
        ];
        for (const [method, path, data] of writes) {
          const res = await api.call(method, path, { token: t, data });
          // A cross-tenant id inside a bulk assignment may be reported per row (200 with a failed result) or refused.
          if (res.status === 200 || res.status === 201) {
            const rows = (res.body.data?.results ?? []) as Array<{ status?: string; success?: boolean; assignmentId?: string }>;
            expect(rows.every((r) => !r.assignmentId), `${method} ${path} created nothing: ${JSON.stringify(res.body).slice(0, 300)}`).toBe(true);
          } else {
            expect([400, 403, 404], `${method} ${path} -> ${res.status}`).toContain(res.status);
          }
        }
        for (const path of [`${a}/students?limit=100`, `${a}/students?search=${encodeURIComponent('Kulkarni')}`, `${a}/batches`, `${a}/interview-assignments?limit=100`, `${a}/interview-templates`]) {
          const res = await api.call('GET', path, { token: t });
          if (res.status === 403) continue; // the role does not hold this read at all (checked by P0-09)
          expect(res.status, `GET ${path}`).toBe(200);
          const body = JSON.stringify(res.body);
          for (const s of [B.studentName, B.studentEmail, B.batchName, B.templateName, B.studentId, B.batchId, B.assignmentId]) expect(body, `${path} includes ${s}`).not.toContain(s);
        }
        const mine = await api.call('GET', '/organizations?limit=100', { token: t, expected: 200 });
        expect(mine.body.data.organizations.map((o: { id: string }) => o.id)).not.toContain(B.orgId);
      });
    }

    expect(await orgFingerprint(db, B.orgId, INSTITUTE_COLLECTIONS)).toBe(before);
    expect(await db.collection('institute_students').countDocuments({ organizationId: oid(A.orgId) })).toBe(1);
    expect(await db.collection('institute_student_interview_assignments').countDocuments({ organizationId: oid(A.orgId) })).toBe(1);
    expect(await db.collection('institute_students').countDocuments({ firstName: { $in: ['Hijacked', 'Planted'] } })).toBe(0);
  });
});
