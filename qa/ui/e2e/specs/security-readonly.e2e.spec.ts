/**
 * QA Phase 5, workstream E6: suspended and archived organizations are read-only (P0-08, approved policy D6 /
 * QA-BL-007), full stack.
 *
 * A Super Admin suspends a company and an institute from the admin console. Their owner, admin and recruiter /
 * trainer then see read-only screens (the read-only notice, no write controls) while their data stays readable;
 * the real API refuses every write with 409 and answers reads with 200, and the database is unchanged by the
 * refused writes. A candidate of the suspended company cannot start the assessment from the public link
 * (QA-BL-016) and a student of the suspended institute cannot start an assignment (QA-BL-138) — both in the
 * browser. Reactivation from the console restores writes and both starts. Archived organizations (the owner
 * archives; there is no archive control in the UI, so that step uses the real API) get the same read-only
 * outcome. Suspension/reactivation basics for billing are TC-E2E-ADM-004 (E3); account deactivation is
 * TC-E2E-AUTH-015 (E1).
 */
import type { Page } from '@playwright/test';
import { test, expect, signIn } from '../support/e2e';
import { secondDevice } from '../support/auth';
import { invitedCandidate, companyOwner } from '../support/employer';
import { buyInstituteCredits } from '../support/institute';
import {
  COMPANY_COLLECTIONS,
  INSTITUTE_COLLECTIONS,
  activateStudent,
  actAs,
  addInvitedMember,
  instituteWithData,
  isApi,
  oid,
  orgFingerprint,
  qaEmail,
  reactivateInConsole,
  short,
  superAdmin,
  suspendInConsole,
} from '../support/security';

type Call = ['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string, unknown?];

/** Every write is refused with 409 and the given message; every read answers 200. */
async function expectReadOnlyApi(api: import('../support/e2e').Api, token: string, writes: Call[], reads: string[], message: string) {
  for (const [method, path, data] of writes) {
    const res = await api.call(method, path, { token, data: method === 'DELETE' ? undefined : data ?? {} });
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body).slice(0, 200)}`).toBe(409);
    expect(res.body.message, `${method} ${path}`).toBe(message);
  }
  for (const path of reads) {
    const res = await api.call('GET', path, { token });
    expect(res.status, `GET ${path}: ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
  }
}

/** Opens a page and expects the read-only notice (if the page has one), the visible data, and no write controls. */
async function expectReadOnlyPage(page: Page, path: string, o: { notice?: string; shows?: string; noButtons: string[] }) {
  await page.goto(path);
  await expect(page.getByText('Loading organization...')).toHaveCount(0);
  if (o.notice) await expect(page.getByText(o.notice)).toBeVisible();
  if (o.shows) await expect(page.getByText(o.shows).first()).toBeVisible();
  for (const name of o.noButtons) await expect(page.getByRole('button', { name, exact: true }), `${path}: "${name}" offered`).toHaveCount(0);
}

test.describe('Suspended and archived organizations are read-only (E6)', () => {
  test('[TC-E2E-P0-08] Company suspended by Super Admin: owner, admin and recruiter see read-only screens, reads work, every write is 409, the candidate cannot start the assessment; reactivation restores writes', async ({ page, api, db, request, browser, baseURL }) => {
    test.setTimeout(240_000);
    const orgName = `Saffron Retail Tech ${short()}`;
    const { owner, orgId } = await companyOwner(api, 'p008', 'Ritu Agarwal', orgName);
    const candidateEmail = qaEmail('p008cand');
    const inv = await invitedCandidate(api, request, owner.token, orgId, { firstName: 'Aditya', lastName: 'Joshi', email: candidateEmail, jobTitle: 'Retail Data Engineer' });
    const admin = await addInvitedMember(api, owner, orgId, 'admin', 'Deepa Menon');
    const recruiter = await addInvitedMember(api, owner, orgId, 'recruiter', 'Harsh Vardhan');
    const sa = await superAdmin(api);

    await signIn(page, sa.token);
    await suspendInConsole(page, orgId, orgName);
    expect((await db.collection('organizations').findOne({ _id: oid(orgId) }))!.status).toBe('suspended');
    const frozen = await orgFingerprint(db, orgId, COMPANY_COLLECTIONS);

    const o = `/organizations/${orgId}`;
    const ui = await secondDevice(browser, baseURL!);
    const p = ui.page;
    const notice = (rest: string) => `This organization is suspended. ${rest}`;
    // Owner
    await signIn(p, owner.token, { activeOrganizationId: orgId });
    await expectReadOnlyPage(p, `${o}/employer/jobs`, { notice: notice('Jobs remain viewable, but creating or managing jobs is disabled.'), shows: 'Retail Data Engineer', noButtons: ['New Job'] });
    await expectReadOnlyPage(p, `${o}/employer/jobs/${inv.jobId}`, { notice: notice('This job is read-only.'), shows: 'Retail Data Engineer', noButtons: ['Add Candidate', 'Edit'] });
    await expectReadOnlyPage(p, `${o}/employer/candidates`, { notice: notice('Candidates remain viewable, but creating or managing candidates is disabled.'), shows: 'Aditya Joshi', noButtons: ['New Candidate', 'Import CSV'] });
    await expectReadOnlyPage(p, `${o}/employer/candidates/${inv.candidateId}`, { notice: notice('This candidate is read-only.'), shows: 'Aditya Joshi', noButtons: ['Edit', 'Upload Resume'] });
    await expectReadOnlyPage(p, `${o}/employer/applications/${inv.applicationId}`, { notice: notice('This application is read-only.'), shows: 'Aditya Joshi', noButtons: ['Add Note', 'Record Decision', 'Revoke Link'] });
    await expectReadOnlyPage(p, `${o}/employer/recruiters`, { notice: notice('Recruiters remain viewable, but inviting or managing recruiters is disabled.'), shows: recruiter.email, noButtons: ['Invite Recruiter'] });
    await expectReadOnlyPage(p, `${o}/employer/profile`, { notice: notice('Its employer profile is read-only.'), noButtons: ['Edit'] });
    await expectReadOnlyPage(p, `${o}/employer/billing`, { notice: notice('Subscription and history remain viewable, but purchases are disabled.'), noButtons: ['Upgrade'] });
    await expectReadOnlyPage(p, `${o}/settings`, { notice: notice('Settings are read-only.'), noButtons: ['Save Changes'] });
    await expectReadOnlyPage(p, `${o}/profile`, { notice: notice('Its information is read-only.'), noButtons: ['Edit'] });
    await expectReadOnlyPage(p, `${o}/members`, { shows: admin.email, noButtons: ['Invite by Email', 'Remove member'] });
    await expect(p.getByRole('combobox', { name: /^Role for / })).toHaveCount(0);
    // Admin and recruiter
    for (const who of [admin, recruiter]) {
      await actAs(p, who.token, orgId);
      await expectReadOnlyPage(p, `${o}/employer/jobs`, { notice: notice('Jobs remain viewable, but creating or managing jobs is disabled.'), shows: 'Retail Data Engineer', noButtons: ['New Job'] });
      await expectReadOnlyPage(p, `${o}/employer/candidates`, { notice: notice('Candidates remain viewable, but creating or managing candidates is disabled.'), shows: 'Aditya Joshi', noButtons: ['New Candidate'] });
      await expectReadOnlyPage(p, `${o}/employer/applications/${inv.applicationId}`, { notice: notice('This application is read-only.'), noButtons: ['Add Note', 'Record Decision'] });
    }

    // The API: every write is refused with 409, every read answers 200 — for each role.
    const message = 'Organization is suspended';
    const reads = [`${o}/jobs`, `${o}/jobs/${inv.jobId}`, `${o}/candidates`, `${o}/candidates/${inv.candidateId}`, `${o}/applications/${inv.applicationId}`, `${o}/members`, `${o}/company-profile`];
    const hiringWrites: Call[] = [
      ['POST', `${o}/jobs`, { title: 'Store Operations Analyst' }],
      ['PUT', `${o}/jobs/${inv.jobId}`, { title: 'Renamed while suspended' }],
      ['POST', `${o}/jobs/${inv.jobId}/status`, { status: 'paused' }],
      ['POST', `${o}/candidates`, { firstName: 'Neel', lastName: 'Shah', email: qaEmail('p008x'), source: 'referral' }],
      ['PUT', `${o}/candidates/${inv.candidateId}`, { firstName: 'Renamed' }],
      ['POST', `${o}/applications/${inv.applicationId}/notes`, { body: 'Note while suspended' }],
      ['POST', `${o}/applications/${inv.applicationId}/interview-invitation`, { expiresInDays: 7 }],
    ];
    const adminWrites: Call[] = [
      ['PUT', `${o}/company-profile`, { headquarters: 'Mumbai' }],
      ['PUT', `${o}/settings`, { timezone: 'Asia/Kolkata' }],
      ['POST', `${o}/invitations`, { email: qaEmail('p008inv'), role: 'member' }],
      ['POST', `${o}/recruiters/invite`, { email: qaEmail('p008rec') }],
      ['POST', `${o}/billing/checkout/subscription`, { planCode: 'COMPANY_GROWTH', idempotencyKey: `qa-e6-p008-${Date.now()}` }],
      ['PATCH', `${o}/billing/profile`, { billingAddress: '4th Floor, Phoenix Market City, Mumbai' }],
    ];
    await expectReadOnlyApi(api, owner.token, [...hiringWrites, ...adminWrites], reads, message);
    await expectReadOnlyApi(api, admin.token, [...hiringWrites, ...adminWrites.slice(0, 3)], reads, message);
    await expectReadOnlyApi(api, recruiter.token, hiringWrites, reads.filter((r) => !r.endsWith('company-profile')), message);
    expect(await orgFingerprint(db, orgId, COMPANY_COLLECTIONS), 'refused writes changed nothing').toBe(frozen);

    // The candidate opens the emailed link in their own browser: the assessment cannot be started (QA-BL-016).
    const cand = await secondDevice(browser, baseURL!);
    await cand.page.goto(inv.link);
    const unavailable = 'This assessment is not available right now. Please contact the hiring team or try again later.';
    const accept = cand.page.getByRole('button', { name: 'Accept Interview Invitation' });
    await expect(accept.or(cand.page.getByText(unavailable))).toBeVisible();
    if (await accept.isVisible()) {
      const refused = cand.page.waitForResponse(isApi(/\/public\/employer-interview-invitations\/[^/]+\/accept$/, 'POST'));
      await accept.click();
      expect((await refused).status()).toBe(409);
    }
    await expect(cand.page.getByText(unavailable)).toBeVisible();
    await expect(cand.page.getByText(/suspended/i)).toHaveCount(0); // the reason is never disclosed to the candidate
    const invitation = await db.collection('employer_interview_invitations').findOne({ applicationId: oid(inv.applicationId) });
    expect(invitation!.status).toBe('active');
    expect(await db.collection('interviews').countDocuments({ employerApplicationId: oid(inv.applicationId) })).toBe(0);

    // Reactivation from the console restores writes, the write controls and the candidate's start.
    await reactivateInConsole(page, orgId, orgName);
    expect((await db.collection('organizations').findOne({ _id: oid(orgId) }))!.status).toBe('active');
    await actAs(p, recruiter.token, orgId);
    await p.goto(`${o}/employer/jobs`);
    await expect(p.getByRole('button', { name: 'New Job' }).first()).toBeVisible();
    await expect(p.getByText('This organization is suspended.', { exact: false })).toHaveCount(0);
    const created = await api.call('POST', `${o}/jobs`, { token: recruiter.token, data: { title: 'Store Operations Analyst' } });
    expect(created.status).toBe(201);
    await cand.page.reload();
    const accepted = cand.page.waitForResponse(isApi(/\/public\/employer-interview-invitations\/[^/]+\/accept$/, 'POST'));
    await cand.page.getByRole('button', { name: 'Accept Interview Invitation' }).click();
    expect((await accepted).status()).toBe(200);
    expect((await db.collection('employer_interview_invitations').findOne({ _id: invitation!._id }))!.status).toBe('accepted');
    expect(ui.blocked).toEqual([]);
    expect(cand.blocked).toEqual([]);
    await ui.context.close();
    await cand.context.close();
  });

  test('[TC-E2E-SEC-010] Institute suspended by Super Admin: owner, admin and trainer see read-only screens, every write is 409, the student cannot start an assignment; reactivation lets the student start', async ({ page, api, db, browser, baseURL }) => {
    test.setTimeout(240_000);
    const orgName = `Madurai Placement Academy ${short()}`;
    const I = await instituteWithData(api, 'sec010', {
      ownerName: 'Dr. Meenakshi Sundaram',
      orgName,
      branch: 'Anna Nagar Campus',
      course: 'MCA',
      batch: 'MCA 2026 Placement',
      student: ['Gokul', 'Raman'],
      template: 'Java Interview Drill',
    });
    await buyInstituteCredits(api, I.owner, I.orgId);
    const studentToken = await activateStudent(api, I.studentEmail);
    const admin = await addInvitedMember(api, I.owner, I.orgId, 'admin', 'Kavitha Rajan');
    const trainer = await addInvitedMember(api, I.owner, I.orgId, 'trainer', 'Murugan Pandian');
    const trainerMember = await db.collection('organization_members').findOne({ organizationId: oid(I.orgId), userId: oid(trainer.id) });
    await api.call('POST', `/organizations/${I.orgId}/trainers/${trainerMember!._id}/assignments`, { token: I.owner.token, data: { batchId: I.batchId }, expected: [200, 201] });
    const sa = await superAdmin(api);

    await signIn(page, sa.token);
    await suspendInConsole(page, I.orgId, orgName);
    const frozen = await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS);

    const o = `/organizations/${I.orgId}`;
    const ui = await secondDevice(browser, baseURL!);
    const p = ui.page;
    await signIn(p, I.owner.token, { activeOrganizationId: I.orgId });
    // QA-BL-362 (QA-5B, TC-QA5B-INST-040): every read-only institute page also shows the shared notice.
    const suspendedNotice = (rest: string) => `This organization is suspended. ${rest}`;
    await expectReadOnlyPage(p, `${o}/institute/students`, { notice: suspendedNotice('Students remain viewable'), shows: I.studentEmail, noButtons: ['Add Student', 'Import File (CSV/XLSX)'] });
    await expectReadOnlyPage(p, `${o}/institute/students/${I.studentId}`, { notice: suspendedNotice('Student details remain viewable'), shows: I.studentName, noButtons: ['Edit', 'Deactivate'] });
    await expectReadOnlyPage(p, `${o}/institute/branches`, { notice: suspendedNotice('Branches remain viewable'), shows: I.branchName, noButtons: ['Add Branch'] });
    await expectReadOnlyPage(p, `${o}/institute/courses`, { notice: suspendedNotice('Courses remain viewable'), shows: I.courseName, noButtons: ['Add Course'] });
    await expectReadOnlyPage(p, `${o}/institute/batches`, { notice: suspendedNotice('Batches remain viewable'), shows: I.batchName, noButtons: ['Add Batch'] });
    await expectReadOnlyPage(p, `${o}/institute/templates`, { notice: suspendedNotice('Templates remain viewable'), shows: I.templateName, noButtons: ['Add Template'] });
    await expectReadOnlyPage(p, `${o}/institute/interview-assignments`, { notice: suspendedNotice('Assignments remain viewable'), shows: I.studentName, noButtons: ['Assign Interview', 'Start interview', 'Cancel assignment'] });
    await expectReadOnlyPage(p, `${o}/institute/trainers`, { notice: suspendedNotice('Trainers remain viewable'), shows: trainer.email, noButtons: ['Invite Trainer'] });
    await expectReadOnlyPage(p, `${o}/institute/profile`, { notice: 'This organization is suspended. Its institute profile is read-only.', noButtons: ['Edit'] });
    await expectReadOnlyPage(p, `${o}/institute/billing`, { notice: 'This organization is suspended.', noButtons: ['Buy Credits'] });
    await expectReadOnlyPage(p, `${o}/members`, { notice: suspendedNotice('Members remain viewable'), shows: admin.email, noButtons: ['Invite by Email', 'Remove member'] });
    for (const who of [admin, trainer]) {
      await actAs(p, who.token, I.orgId);
      await expectReadOnlyPage(p, `${o}/institute/interview-assignments`, { shows: I.studentName, noButtons: ['Assign Interview', 'Start interview', 'Cancel assignment'] });
      await expectReadOnlyPage(p, `${o}/institute/batches`, { shows: I.batchName, noButtons: ['Add Batch'] });
    }
    await expectReadOnlyPage(p, `${o}/trainer`, { shows: I.batchName, noButtons: [] });

    const message = 'Organization is suspended';
    const reads = [`${o}/students`, `${o}/students/${I.studentId}`, `${o}/batches`, `${o}/interview-assignments`, `${o}/interview-templates`, `${o}/interview-credits`];
    const deliveryWrites: Call[] = [
      ['POST', `${o}/interview-assignments`, { templateId: I.templateId, studentIds: [I.studentId] }],
      ['POST', `${o}/interview-assignments/${I.assignmentId}/start`, {}],
      ['POST', `${o}/interview-assignments/${I.assignmentId}/cancel`, {}],
      ['POST', `${o}/question-sets`, { name: 'Suspended questions', questions: [{ questionText: 'Explain hashing in Java collections.' }] }],
    ];
    const adminWrites: Call[] = [
      ['POST', `${o}/branches`, { name: 'Tallakulam Centre' }],
      ['POST', `${o}/courses`, { name: 'M.Sc Data Science' }],
      ['POST', `${o}/batches`, { name: 'MCA 2027', courseId: I.courseId }],
      ['POST', `${o}/students`, { firstName: 'Priya', lastName: 'Shankar' }],
      ['PUT', `${o}/students/${I.studentId}`, { firstName: 'Renamed' }],
      ['DELETE', `${o}/batches/${I.batchId}`],
      ['POST', `${o}/trainers/invite`, { email: qaEmail('sec010tr') }],
      ['PUT', `${o}/institute-profile`, { description: 'Edited while suspended' }],
      ['POST', `${o}/billing/checkout/credits`, { planCode: 'STARTER', idempotencyKey: `qa-e6-sec010-${Date.now()}` }],
    ];
    await expectReadOnlyApi(api, I.owner.token, [...deliveryWrites, ...adminWrites], reads, message);
    await expectReadOnlyApi(api, admin.token, [...deliveryWrites.slice(0, 2), ...adminWrites.slice(0, 3)], reads, message);
    await expectReadOnlyApi(api, trainer.token, deliveryWrites, [...reads, `${o}/trainer-dashboard`], message);
    expect(await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS), 'refused writes changed nothing').toBe(frozen);

    // The student, in the browser: the assignment is listed (read) but cannot be started (QA-BL-138).
    const st = await secondDevice(browser, baseURL!);
    await signIn(st.page, studentToken);
    await st.page.goto('/student/assignments');
    const row = st.page.getByRole('row').filter({ hasText: I.templateName });
    const refused = st.page.waitForResponse(isApi(`/student-portal/assignments/${I.assignmentId}/start`, 'POST'));
    await row.getByRole('button', { name: 'Start' }).click();
    expect((await refused).status()).toBe(409);
    await expect(st.page.getByRole('alert')).toContainText('This assessment is not available right now.');
    await expect(st.page).toHaveURL(/\/student\/assignments$/);
    expect((await db.collection('institute_student_interview_assignments').findOne({ _id: oid(I.assignmentId) }))!.status).toBe('assigned');
    expect(await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS), 'the refused start consumed no credit').toBe(frozen);

    // Reactivation: the student starts the interview (one organization credit).
    await reactivateInConsole(page, I.orgId, orgName);
    await st.page.reload();
    const started = st.page.waitForResponse(isApi(`/student-portal/assignments/${I.assignmentId}/start`, 'POST'));
    await row.getByRole('button', { name: 'Start' }).click();
    expect((await started).status()).toBe(200);
    await expect(st.page).toHaveURL(/\/interview\/[a-f0-9]{24}$/);
    expect((await db.collection('institute_student_interview_assignments').findOne({ _id: oid(I.assignmentId) }))!.status).toBe('in_progress');
    expect((await db.collection('organization_interview_credit_balances').findOne({ organizationId: oid(I.orgId) }))!.balance).toBe(99);
    await actAs(p, I.owner.token, I.orgId);
    await p.goto(`${o}/institute/students`);
    await expect(p.getByRole('button', { name: 'Add Student', exact: true })).toBeVisible();
    expect(ui.blocked).toEqual([]);
    expect(st.blocked).toEqual([]);
    await ui.context.close();
    await st.context.close();
  });

  test('[TC-E2E-SEC-011] Archived company: owner and recruiter see read-only screens, every write is 409 "Organization is archived", reads work, and the candidate link is unavailable', async ({ page, api, db, request, browser, baseURL }) => {
    test.setTimeout(180_000);
    const orgName = `Banyan Health Analytics ${short()}`;
    const { owner, orgId } = await companyOwner(api, 'sec011', 'Shalini Iyer', orgName);
    const candidateEmail = qaEmail('sec011cand');
    const inv = await invitedCandidate(api, request, owner.token, orgId, { firstName: 'Varun', lastName: 'Bhatt', email: candidateEmail, jobTitle: 'Clinical Data Engineer' });
    const recruiter = await addInvitedMember(api, owner, orgId, 'recruiter', 'Naina Chopra');
    // The owner archives the organization (owner-only; the UI has no archive control, so this is the real endpoint).
    await api.call('DELETE', `/organizations/${orgId}`, { token: owner.token, expected: 200 });
    expect((await db.collection('organizations').findOne({ _id: oid(orgId) }))!.status).toBe('archived');
    const frozen = await orgFingerprint(db, orgId, COMPANY_COLLECTIONS);

    const o = `/organizations/${orgId}`;
    const notice = (rest: string) => `This organization is archived. ${rest}`;
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await expectReadOnlyPage(page, `${o}/employer/jobs`, { notice: notice('Jobs remain viewable, but creating or managing jobs is disabled.'), shows: 'Clinical Data Engineer', noButtons: ['New Job'] });
    await expectReadOnlyPage(page, `${o}/employer/candidates/${inv.candidateId}`, { notice: notice('This candidate is read-only.'), shows: 'Varun Bhatt', noButtons: ['Edit'] });
    await expectReadOnlyPage(page, `${o}/employer/applications/${inv.applicationId}`, { notice: notice('This application is read-only.'), noButtons: ['Add Note', 'Record Decision'] });
    await expectReadOnlyPage(page, `${o}/employer/profile`, { notice: notice('Its employer profile is read-only.'), noButtons: ['Edit'] });
    await expectReadOnlyPage(page, `${o}/employer/billing`, { notice: notice('Subscription and history remain viewable, but purchases are disabled.'), noButtons: ['Upgrade'] });
    await expectReadOnlyPage(page, `${o}/members`, { shows: recruiter.email, noButtons: ['Invite by Email', 'Remove member'] });
    await actAs(page, recruiter.token, orgId);
    await expectReadOnlyPage(page, `${o}/employer/jobs/${inv.jobId}`, { notice: notice('This job is read-only.'), shows: 'Clinical Data Engineer', noButtons: ['Add Candidate'] });
    await expectReadOnlyPage(page, `${o}/employer/candidates`, { notice: notice('Candidates remain viewable, but creating or managing candidates is disabled.'), shows: 'Varun Bhatt', noButtons: ['New Candidate'] });

    const message = 'Organization is archived';
    const writes: Call[] = [
      ['POST', `${o}/jobs`, { title: 'Pharmacovigilance Analyst' }],
      ['POST', `${o}/jobs/${inv.jobId}/status`, { status: 'closed' }],
      ['POST', `${o}/candidates`, { firstName: 'Ira', lastName: 'Das', email: qaEmail('sec011x'), source: 'referral' }],
      ['POST', `${o}/applications/${inv.applicationId}/notes`, { body: 'Note on an archived organization' }],
    ];
    const reads = [`${o}/jobs`, `${o}/candidates/${inv.candidateId}`, `${o}/applications/${inv.applicationId}`];
    await expectReadOnlyApi(api, owner.token, [...writes, ['PUT', `${o}/company-profile`, { headquarters: 'Chennai' }], ['POST', `${o}/invitations`, { email: qaEmail('sec011i'), role: 'member' }]], reads, message);
    await expectReadOnlyApi(api, recruiter.token, writes, reads, message);
    expect(await orgFingerprint(db, orgId, COMPANY_COLLECTIONS)).toBe(frozen);

    // The candidate's link no longer opens an assessment (an archived organization is a generic "unavailable").
    const cand = await secondDevice(browser, baseURL!);
    await cand.page.goto(inv.link);
    await expect(cand.page.getByRole('heading', { name: 'Invitation unavailable' })).toBeVisible();
    await expect(cand.page.getByRole('button', { name: 'Accept Interview Invitation' })).toHaveCount(0);
    await expect(cand.page.getByText(/archived/i)).toHaveCount(0);
    expect((await db.collection('employer_interview_invitations').findOne({ applicationId: oid(inv.applicationId) }))!.status).toBe('active');
    expect(cand.blocked).toEqual([]);
    await cand.context.close();
  });

  test('[TC-E2E-SEC-012] Archived institute: owner and trainer see read-only screens, every write is 409, and the student cannot start an assignment', async ({ page, api, db, browser, baseURL }) => {
    test.setTimeout(180_000);
    const I = await instituteWithData(api, 'sec012', {
      ownerName: 'Fr. Thomas Kurian',
      orgName: `Kochi School of Technology ${short()}`,
      branch: 'Kakkanad Campus',
      course: 'B.Tech Electronics',
      batch: 'ECE 2026 Final Year',
      student: ['Anjali', 'Nair'],
      template: 'Embedded Systems Viva',
    });
    await buyInstituteCredits(api, I.owner, I.orgId);
    const studentToken = await activateStudent(api, I.studentEmail);
    const trainer = await addInvitedMember(api, I.owner, I.orgId, 'trainer', 'Joseph Varghese');
    await api.call('DELETE', `/organizations/${I.orgId}`, { token: I.owner.token, expected: 200 });
    const frozen = await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS);

    const o = `/organizations/${I.orgId}`;
    await signIn(page, I.owner.token, { activeOrganizationId: I.orgId });
    // QA-BL-362 (QA-5B, TC-QA5B-INST-041): the archived institute pages show the shared notice too.
    await expectReadOnlyPage(page, `${o}/institute/students`, { notice: 'This organization is archived. Students remain viewable', shows: I.studentEmail, noButtons: ['Add Student', 'Import File (CSV/XLSX)'] });
    await expectReadOnlyPage(page, `${o}/institute/templates`, { notice: 'This organization is archived. Templates remain viewable', shows: I.templateName, noButtons: ['Add Template'] });
    await expectReadOnlyPage(page, `${o}/institute/interview-assignments`, { notice: 'This organization is archived. Assignments remain viewable', shows: I.studentName, noButtons: ['Assign Interview', 'Start interview'] });
    await expectReadOnlyPage(page, `${o}/institute/profile`, { notice: 'This organization is archived. Its institute profile is read-only.', noButtons: ['Edit'] });
    await expectReadOnlyPage(page, `${o}/institute/billing`, { notice: 'This organization is archived.', noButtons: ['Buy Credits'] });
    await actAs(page, trainer.token, I.orgId);
    await expectReadOnlyPage(page, `${o}/institute/interview-assignments`, { shows: I.studentName, noButtons: ['Assign Interview', 'Start interview', 'Cancel assignment'] });

    const message = 'Organization is archived';
    const writes: Call[] = [
      ['POST', `${o}/interview-assignments`, { templateId: I.templateId, studentIds: [I.studentId] }],
      ['POST', `${o}/interview-assignments/${I.assignmentId}/cancel`, {}],
    ];
    const reads = [`${o}/students`, `${o}/interview-assignments`, `${o}/batches`];
    await expectReadOnlyApi(api, I.owner.token, [...writes, ['POST', `${o}/students`, { firstName: 'Sneha' }], ['POST', `${o}/batches`, { name: 'ECE 2027', courseId: I.courseId }]], reads, message);
    await expectReadOnlyApi(api, trainer.token, writes, reads, message);
    expect(await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS)).toBe(frozen);

    // The student cannot start the archived institute's assignment from the browser; nothing is consumed.
    const st = await secondDevice(browser, baseURL!);
    await signIn(st.page, studentToken);
    await st.page.goto('/student/assignments');
    await expect(st.page.locator('h1.page-title')).toHaveText('My Assignments');
    const row = st.page.getByRole('row').filter({ hasText: I.templateName });
    await expect(row).toBeVisible(); // still listed (read-only history), but it cannot be started
    const refused = st.page.waitForResponse(isApi(`/student-portal/assignments/${I.assignmentId}/start`, 'POST'));
    await row.getByRole('button', { name: 'Start' }).click();
    expect((await refused).status()).toBe(409);
    await expect(st.page.getByRole('alert')).toBeVisible();
    await expect(st.page).toHaveURL(/\/student\/assignments$/);
    const direct = await api.call('POST', `/student-portal/assignments/${I.assignmentId}/start`, { token: studentToken });
    expect(direct.status).toBe(409);
    expect((await db.collection('institute_student_interview_assignments').findOne({ _id: oid(I.assignmentId) }))!.status).toBe('assigned');
    expect(await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS)).toBe(frozen);
    expect(st.blocked).toEqual([]);
    await st.context.close();
  });
});
