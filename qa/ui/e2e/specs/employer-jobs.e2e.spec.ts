/**
 * QA Phase 5, workstream E4: jobs, full stack.
 *
 * The owner creates a fully described job through the form; the owner and an admin move it through its status
 * lifecycle (open, pause, reopen, close with confirmation). The status history names each actor (QA-5: never a raw
 * membership id), and every transition is saved in employer_job_status_history with the acting membership.
 */
import { test, expect, signIn } from '../support/e2e';
import { secondDevice } from '../support/auth';
import { acceptNextConfirm, addInvitedMember, clickAndWait, companyOwner, membership, oid } from '../support/employer';

test.describe('Jobs (E4)', () => {
  test('[TC-E2E-EMP-010] Owner creates a job through the form; owner and admin change its status; the history shows each actor by name and the DB keeps every transition', async ({ page, api, db, browser, baseURL }) => {
    const { owner, orgId } = await companyOwner(api, 'emp010owner', 'Ananya Bhatt', `Granite Cloud ${Date.now().toString(36)}`);
    const admin = await addInvitedMember(api, owner, orgId, 'admin', 'Siddharth Jain');
    const ownerMember = await membership(db, orgId, owner.id);
    const adminMember = await membership(db, orgId, admin.id);
    const adminName = String((await db.collection('users').findOne({ _id: oid(admin.id) }))!.name);
    const base = `/organizations/${orgId}`;

    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`${base}/employer/jobs`);
    await page.getByRole('button', { name: 'New Job' }).first().click();
    await expect(page).toHaveURL(new RegExp(`${base}/employer/jobs/new$`));
    await page.getByLabel('Title').fill('Site Reliability Engineer');
    await page.getByLabel('Job Code (optional)').fill('SRE-2027-04');
    await page.getByLabel('Department (optional)').fill('Platform');
    await page.getByLabel('Location (optional)').fill('Hyderabad');
    await page.getByLabel('Workplace Type').selectOption('hybrid');
    await page.getByLabel('Employment Type').selectOption('full_time');
    await page.getByLabel('Min Experience (years)').fill('3');
    await page.getByLabel('Max Experience (years)').fill('7');
    await page.getByLabel('Openings').fill('2');
    await page.getByLabel('Description (optional)').fill('Keep our payment APIs fast and available; own SLOs, on-call and incident reviews.');
    await page.getByLabel(/^Required Skills/).fill('Kubernetes\nTerraform\nPrometheus');
    await page.getByLabel(/^Preferred Skills/).fill('Go, Chaos engineering');
    await page.getByLabel('Salary Min (optional)').fill('2400000');
    await page.getByLabel('Salary Max (optional)').fill('3600000');
    await page.getByLabel('Currency (optional)').fill('INR');
    const created = await clickAndWait(page, 'Create Job', `${base}/jobs`, 'POST', 201);
    const jobId = String((await created.json()).data.job.id);
    await expect(page).toHaveURL(new RegExp(`/employer/jobs/${jobId}$`));
    await expect(page.getByRole('heading', { name: 'Site Reliability Engineer' })).toBeVisible();

    const job = await db.collection('employer_jobs').findOne({ _id: oid(jobId) });
    expect(job).toMatchObject({
      title: 'Site Reliability Engineer',
      jobCode: 'SRE-2027-04',
      department: 'Platform',
      location: 'Hyderabad',
      workplaceType: 'hybrid',
      employmentType: 'full_time',
      experienceMinYears: 3,
      experienceMaxYears: 7,
      openings: 2,
      requiredSkills: ['Kubernetes', 'Terraform', 'Prometheus'],
      preferredSkills: ['Go', 'Chaos engineering'],
      salaryMin: 2400000,
      salaryMax: 3600000,
      salaryCurrency: 'INR',
      status: 'draft',
    });
    expect(String(job!.createdByMembershipId)).toBe(String(ownerMember!._id));

    // Owner opens it.
    await clickAndWait(page, 'Open', `${base}/jobs/${jobId}/status`, 'POST', 200);
    await expect(page.getByText('Status updated to Open.')).toBeVisible();

    // The admin pauses it from their own browser.
    const adminDevice = await secondDevice(browser, baseURL!);
    await signIn(adminDevice.page, admin.token, { activeOrganizationId: orgId });
    await adminDevice.page.goto(`${base}/employer/jobs/${jobId}`);
    await clickAndWait(adminDevice.page, 'Pause', `${base}/jobs/${jobId}/status`, 'POST', 200);
    await expect(adminDevice.page.getByText('Status updated to Paused.')).toBeVisible();
    expect(adminDevice.blocked).toEqual([]);
    await adminDevice.context.close();

    // Owner reopens, then closes (the product asks for confirmation).
    await page.reload();
    await clickAndWait(page, 'Reopen', `${base}/jobs/${jobId}/status`, 'POST', 200);
    const confirmed = acceptNextConfirm(page);
    await clickAndWait(page, 'Close', `${base}/jobs/${jobId}/status`, 'POST', 200);
    expect(confirmed).toEqual(['Are you sure you want to close this job?']);
    await expect(page.getByText('Status updated to Closed.')).toBeVisible();

    const history = await db.collection('employer_job_status_history').find({ jobId: oid(jobId) }).sort({ changedAt: 1, _id: 1 }).toArray();
    expect(history.map((h) => [h.fromStatus, h.toStatus, String(h.changedByMembershipId)])).toEqual([
      ['draft', 'open', String(ownerMember!._id)],
      ['open', 'paused', String(adminMember!._id)],
      ['paused', 'open', String(ownerMember!._id)],
      ['open', 'closed', String(ownerMember!._id)],
    ]);
    expect((await db.collection('employer_jobs').findOne({ _id: oid(jobId) }))!.status).toBe('closed');

    // The history card names both actors and never shows a membership id.
    const historyCard = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Status History' }) });
    await expect(historyCard.getByText(/· by /)).toHaveCount(4);
    await expect(historyCard).toContainText(`by ${adminName}`);
    await expect(historyCard).toContainText('by Ananya Bhatt');
    for (const id of [ownerMember!._id, adminMember!._id]) await expect(historyCard).not.toContainText(String(id));
    // A closed job offers Archive and, since QA-BL-131, Reopen (pause and draft stay unavailable).
    await expect(page.getByRole('button', { name: 'Archive' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pause' })).toHaveCount(0);
  });
});
