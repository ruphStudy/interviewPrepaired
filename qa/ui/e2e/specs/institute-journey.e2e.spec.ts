/**
 * QA Phase 5, workstream E5: the institute end-to-end journey (planned case TC-E2E-P0-07), full stack.
 *
 * The institute owner sets up a branch, course and batch, invites a trainer (who accepts the emailed link) and
 * assigns them the batch, imports students from a CSV file through the real file input, places them in the
 * batch, builds a question set and interview template and assigns it to a student found with the searchable
 * student picker. The student activates the account from the emailed link, completes the interview by typing,
 * and sees the result; the trainer then sees the batch results and the student's report; the owner sees the
 * placement readiness. Every step is checked in this run's QA database (roster, accounts, memberships,
 * assignments, the organization credit ledger, the interview itself).
 */
import { test, expect, signIn } from '../support/e2e';
import {
  PLACEMENT_QUESTIONS,
  STUDENT_ANSWERS,
  assignmentsOf,
  batchesOf,
  branchesOf,
  buyInstituteCredits,
  clickAndWait,
  completeAssignedInterviewByTyping,
  coursesOf,
  activateFromEmailInBrowser,
  inst,
  instituteOwner,
  interviewById,
  isApi,
  loginInBrowser,
  membership,
  orgCredits,
  otherBrowser,
  peopleCsv,
  qaEmail,
  short,
  studentByEmail,
  studentsOf,
  userByEmail,
} from '../support/institute';
import { mailbox, QA_PASSWORD } from '../support/e2e';

test.describe('Institute journey (E5)', () => {
  test('[TC-E2E-P0-07] Institute owner sets up branch, course, batch, imports students by CSV and assigns a template; the student completes it; the trainer sees the results', async ({
    page,
    api,
    db,
    browser,
    baseURL,
  }) => {
    test.setTimeout(420_000);
    const tag = short();
    const { owner, orgId } = await instituteOwner(api, 'p007owner', 'Dr. Meenakshi Iyer', `Sahyadri Institute of Technology ${tag}`);
    await buyInstituteCredits(api, owner, orgId, 'STARTER');
    expect((await orgCredits(db, orgId)).balance).toBe(100);
    await signIn(page, owner.token, { activeOrganizationId: orgId });

    // 1. Branch
    await page.goto(inst(orgId, 'branches'));
    await expect(page.locator('h1.page-title')).toHaveText('Branches');
    await page.getByRole('button', { name: 'Add Branch' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Pune Main Campus');
    await page.getByLabel('Code (optional)').fill('PUN-01');
    await page.getByLabel('City', { exact: true }).fill('Pune');
    await page.getByLabel('State', { exact: true }).fill('Maharashtra');
    await clickAndWait(page, 'Create Branch', `/organizations/${orgId}/branches`, 'POST', 201);
    await expect(page.getByRole('cell', { name: 'Pune Main Campus' })).toBeVisible();
    const [branch] = await branchesOf(db, orgId);
    expect(branch).toMatchObject({ name: 'Pune Main Campus', code: 'PUN-01', city: 'Pune', state: 'Maharashtra', status: 'active' });

    // 2. Course under the branch
    await page.goto(inst(orgId, 'courses'));
    await page.getByRole('button', { name: 'Add Course' }).click();
    await page.getByLabel('Name', { exact: true }).fill('B.Tech Computer Engineering');
    await page.getByLabel('Code (optional)').fill('BTECH-CE');
    await page.getByLabel('Branch (optional)').selectOption({ label: 'Pune Main Campus' });
    await page.getByLabel('Duration (months, optional)').fill('48');
    await clickAndWait(page, 'Create Course', `/organizations/${orgId}/courses`, 'POST', 201);
    await expect(page.getByRole('cell', { name: 'B.Tech Computer Engineering' })).toBeVisible();
    const [course] = await coursesOf(db, orgId);
    expect(course).toMatchObject({ name: 'B.Tech Computer Engineering', code: 'BTECH-CE', durationMonths: 48, status: 'active' });
    expect(String(course.branchId)).toBe(String(branch._id));

    // 3. Batch under the course (the branch follows the course)
    await page.goto(inst(orgId, 'batches'));
    await page.getByRole('button', { name: 'Add Batch' }).click();
    await page.getByLabel('Name', { exact: true }).fill('CE 2026 Placement Batch A');
    await page.getByLabel('Course', { exact: true }).selectOption({ label: 'B.Tech Computer Engineering' });
    await page.getByLabel('Academic Year (optional)').fill('2025-26');
    await page.getByLabel('Capacity (optional)').fill('60');
    await clickAndWait(page, 'Create Batch', `/organizations/${orgId}/batches`, 'POST', 201);
    await expect(page.getByRole('cell', { name: 'CE 2026 Placement Batch A' })).toBeVisible();
    const [batch] = await batchesOf(db, orgId);
    expect(batch).toMatchObject({ name: 'CE 2026 Placement Batch A', academicYear: '2025-26', capacity: 60, status: 'active' });
    expect(String(batch.courseId)).toBe(String(course._id));
    expect(String(batch.branchId)).toBe(String(branch._id));

    // 4. Trainer: invited from the Trainers page, accepts the emailed link in their own browser
    const trainerEmail = qaEmail('p007trainer');
    await page.goto(inst(orgId, 'trainers'));
    await page.getByRole('button', { name: 'Invite Trainer' }).click();
    await page.getByLabel('Name (optional)').fill('Prof. Rohan Kulkarni');
    await page.getByLabel('Email', { exact: true }).fill(trainerEmail);
    await clickAndWait(page, 'Send Invite', `/organizations/${orgId}/trainers/invite`, 'POST', [200, 201]);
    const trainerMail = await mailbox.waitFor(trainerEmail, /invited to join/i);
    const trainer = await otherBrowser(browser, baseURL!);
    await trainer.page.goto(mailbox.linkIn(trainerMail, '/accept-invite/'));
    await trainer.page.getByPlaceholder('New password', { exact: true }).fill(QA_PASSWORD);
    await trainer.page.getByPlaceholder('Confirm password').fill(QA_PASSWORD);
    const activated = trainer.page.waitForResponse(isApi(/\/organization-invitations\/[^/]+\/activate$/, 'POST'));
    await trainer.page.getByRole('button', { name: 'Set Password & Activate' }).click();
    expect((await activated).status()).toBe(200);
    await expect(trainer.page).toHaveURL(new RegExp(`/organizations/${orgId}/dashboard$`));
    const trainerUser = await userByEmail(db, trainerEmail);
    const trainerMember = await membership(db, orgId, trainerUser!._id);
    expect(trainerMember).toMatchObject({ role: 'trainer', status: 'active' });

    // The owner gives the trainer the batch (Teaching Assignments on the trainer's page).
    await page.reload();
    await page.getByRole('region', { name: 'Trainers' }).getByText(trainerEmail).click();
    await expect(page).toHaveURL(new RegExp(`/institute/trainers/${trainerMember!._id}$`));
    await page.getByRole('button', { name: 'Add Assignment' }).click();
    await page.getByRole('radio', { name: 'Batch' }).check();
    await page.getByLabel('Select batch').selectOption({ label: 'CE 2026 Placement Batch A' });
    await clickAndWait(page, 'Add', new RegExp(`/trainers/${trainerMember!._id}/assignments$`), 'POST', [200, 201]);
    const teaching = await db.collection('institute_trainer_assignments').find({ organizationId: batch.organizationId, trainerMembershipId: trainerMember!._id }).toArray();
    expect(teaching.map((t) => String(t.batchId))).toEqual([String(batch._id)]);

    // 5. Students: CSV import through the real file input — preview, then commit.
    const ananya = { name: 'Ananya Deshpande', email: qaEmail('p007ananya'), userType: 'STUDENT' };
    const vivek = { name: 'Vivek Raghunathan', email: qaEmail('p007vivek'), userType: 'STUDENT' };
    const csv = peopleCsv([ananya, vivek, { name: 'Bad Row', email: 'not-an-email', userType: 'STUDENT' }]);
    await page.goto(inst(orgId, 'students'));
    await page.getByRole('button', { name: 'Import File (CSV/XLSX)' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import Trainers & Students' });
    await dialog.getByLabel('People file (CSV or XLSX)').setInputFiles({ name: 'ce-2026-batch-a.csv', mimeType: 'text/csv', buffer: csv });
    const preview = page.waitForResponse(isApi(`/organizations/${orgId}/people/import/preview`, 'POST'));
    await dialog.getByRole('button', { name: 'Preview' }).click();
    const previewRes = await preview;
    expect(previewRes.status()).toBe(200);
    expect(previewRes.request().headers()['content-type']).toContain('multipart/form-data'); // QA-BL-160
    await expect(dialog.getByRole('cell', { name: ananya.email })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'not-an-email' })).toBeVisible();
    expect(await studentsOf(db, orgId), 'a preview saves nothing').toHaveLength(0);
    const commit = page.waitForResponse(isApi(`/organizations/${orgId}/people/import/commit`, 'POST'));
    await dialog.getByRole('button', { name: 'Confirm Import (2 rows)' }).click();
    expect((await commit).status()).toBe(200);
    await expect(dialog.getByText('Created', { exact: true }).locator('..')).toContainText('2');
    await expect(dialog.getByText('Failed', { exact: true }).locator('..')).toContainText('1');
    await dialog.getByRole('button', { name: 'Done' }).click();

    const roster = await studentsOf(db, orgId);
    expect(roster.map((s) => [s.firstName, s.lastName, s.email, s.status])).toEqual([
      ['Ananya', 'Deshpande', ananya.email, 'active'],
      ['Vivek', 'Raghunathan', vivek.email, 'active'],
    ]);
    for (const s of roster) {
      const account = await userByEmail(db, s.email);
      expect(account, `account created for ${s.email}`).toBeTruthy();
      expect(String(s.userId)).toBe(String(account!._id));
      expect(account!.pendingPasswordActivation).toBe(true);
      expect(await membership(db, orgId, account!._id), 'a student is not an organization member').toBeNull();
    }

    // Place both imported students in the batch (select rows -> Assign Selected).
    await expect(page.getByRole('checkbox', { name: 'Select Ananya Deshpande' })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select Ananya Deshpande' }).check();
    await page.getByRole('checkbox', { name: 'Select Vivek Raghunathan' }).check();
    await page.getByRole('button', { name: 'Assign Selected (2)' }).click();
    await page.getByLabel('Batch', { exact: true }).selectOption({ label: 'CE 2026 Placement Batch A' });
    await clickAndWait(page, 'Assign', `/organizations/${orgId}/students/assign`, 'POST', 200);
    await expect.poll(async () => (await studentsOf(db, orgId)).map((s) => String(s.batchId))).toEqual([String(batch._id), String(batch._id)]);

    // 6. Question set + interview template for the batch
    await page.goto(inst(orgId, 'templates'));
    await page.getByRole('button', { name: 'Add Template' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Campus Placement Technical Round 1');
    await page.getByRole('button', { name: '+ Create Question Set' }).click();
    await page.getByPlaceholder('Question set name').fill('CS Fundamentals for Placements');
    await page.getByPlaceholder('Question 1').fill(PLACEMENT_QUESTIONS[0].questionText);
    await page.getByRole('button', { name: 'Add Question' }).click();
    await page.getByPlaceholder('Question 2').fill(PLACEMENT_QUESTIONS[1].questionText);
    await clickAndWait(page, 'Create Question Set', `/organizations/${orgId}/question-sets`, 'POST', 201);
    await expect(page.getByLabel('Question Set', { exact: true })).toHaveValue(/[a-f0-9]{24}/);
    await page.getByLabel('Batch (optional)').selectOption({ label: 'CE 2026 Placement Batch A' });
    await clickAndWait(page, 'Create Template', `/organizations/${orgId}/interview-templates`, 'POST', 201);
    await expect(page.getByRole('cell', { name: 'Campus Placement Technical Round 1' })).toBeVisible();
    const qs = await db.collection('questionsets').findOne({ organizationId: batch.organizationId });
    expect(qs!.questions.map((q: { questionText: string }) => q.questionText)).toEqual(PLACEMENT_QUESTIONS.map((q) => q.questionText));
    const template = await db.collection('institute_interview_templates').findOne({ organizationId: batch.organizationId });
    expect(template).toMatchObject({ name: 'Campus Placement Technical Round 1', status: 'active' });
    expect(String(template!.questionSetId)).toBe(String(qs!._id));
    expect(String(template!.batchId)).toBe(String(batch._id));

    // 7. Assign it to Ananya, found with the searchable picker of the assignment form
    await page.goto(inst(orgId, 'interview-assignments'));
    await page.getByRole('button', { name: 'Assign Interview' }).click();
    await page.getByLabel('Template', { exact: true }).selectOption({ label: 'Campus Placement Technical Round 1' });
    await page.getByPlaceholder('Search students').fill('Deshpande');
    const pick = page.locator('label').filter({ hasText: 'Ananya Deshpande' }).getByRole('checkbox');
    await pick.check();
    await expect(page.locator('label').filter({ hasText: 'Vivek Raghunathan' })).toHaveCount(0);
    await page.getByLabel('Instructions (optional)').fill('Answer in your own words; this round checks fundamentals.');
    const assigned = page.waitForResponse(isApi(`/organizations/${orgId}/interview-assignments`, 'POST'));
    await page.locator('form').getByRole('button', { name: 'Assign Interview' }).click();
    expect((await assigned).status()).toBe(200);
    await expect(page.getByText('1 assigned, 0 failed of 1')).toBeVisible();
    const [assignment] = await assignmentsOf(db, orgId);
    const ananyaRow = await studentByEmail(db, orgId, ananya.email);
    expect(assignment).toMatchObject({ status: 'assigned' });
    expect(String(assignment.studentId)).toBe(String(ananyaRow!._id));
    expect((await orgCredits(db, orgId)).balance, 'assigning reserves nothing; credits are consumed at start').toBe(100);

    // 8. The student activates the account from the emailed link and signs in
    const student = await otherBrowser(browser, baseURL!);
    await activateFromEmailInBrowser(student.page, ananya.email);
    const ananyaUser = await userByEmail(db, ananya.email);
    expect(ananyaUser!.pendingPasswordActivation).toBe(false);
    await loginInBrowser(student.page, ananya.email);
    await student.page.goto('/student/assignments');
    await expect(student.page.locator('h1.page-title')).toHaveText('My Assignments');
    const row = student.page.getByRole('row').filter({ hasText: 'Campus Placement Technical Round 1' });
    await expect(row).toContainText(/assigned/i);
    await row.getByRole('button', { name: 'View' }).click();
    await expect(student.page).toHaveURL(new RegExp(`/student/assignments/${assignment._id}$`));
    await expect(student.page.getByText('Answer in your own words; this round checks fundamentals.')).toBeVisible();
    const started = student.page.waitForResponse(isApi(`/student-portal/assignments/${assignment._id}/start`, 'POST'));
    await student.page.getByRole('button', { name: 'Start Interview' }).click();
    expect((await started).status()).toBe(200);
    const afterStart = await db.collection('institute_student_interview_assignments').findOne({ _id: assignment._id });
    expect(afterStart!.status).toBe('in_progress');
    const interviewId = String(afterStart!.interviewId);
    const credits = await orgCredits(db, orgId);
    expect(credits.balance, 'one organization credit consumed at start').toBe(99);
    expect(credits.ledger.filter((l) => l.type === 'CONSUME').map((l) => [l.amount, l.balanceAfter])).toEqual([[-1, 99]]);

    // 9. The student answers both questions by typing
    await completeAssignedInterviewByTyping(student.page, interviewId, STUDENT_ANSWERS);
    await expect.poll(async () => (await interviewById(db, interviewId))?.status, { timeout: 30_000 }).toMatch(/completed|evaluated/);
    const interview = await interviewById(db, interviewId);
    expect(String(interview!.userId)).toBe(String(ananyaUser!._id));
    expect(interview!.questions.map((q: { answerText?: string }) => q.answerText)).toEqual(STUDENT_ANSWERS);
    await expect.poll(async () => (await db.collection('institute_student_interview_assignments').findOne({ _id: assignment._id }))?.status, { timeout: 30_000 }).toBe('completed');

    // The student's result and history show the saved score; the full report downloads as a real PDF.
    await student.page.goto('/student/assignments');
    await student.page.getByRole('row').filter({ hasText: 'Campus Placement Technical Round 1' }).getByRole('button', { name: 'Result' }).click();
    await expect(student.page).toHaveURL(new RegExp(`/student/assignments/${assignment._id}/result$`));
    await expect(student.page.getByRole('heading', { level: 1, name: 'Campus Placement Technical Round 1' })).toBeVisible();
    // The final report is generated and saved the first time the result is opened.
    await expect.poll(async () => typeof (await interviewById(db, interviewId))?.finalReport?.overallScore, { timeout: 30_000 }).toBe('number');
    const finalScore = (await interviewById(db, interviewId))!.finalReport.overallScore as number;
    await expect(student.page.getByText(finalScore.toFixed(1)).first()).toBeVisible();
    await student.page.goto('/student/history');
    await expect(student.page.getByRole('heading', { name: 'Campus Placement Technical Round 1' })).toBeVisible();
    await expect(student.page.locator('main.page-container')).toContainText(finalScore.toFixed(1));
    await student.page.goto(`/report/${interviewId}`);
    const pdf = student.page.waitForResponse(isApi(`/interview/report/${interviewId}/pdf`, 'GET'));
    const download = student.page.waitForEvent('download');
    await student.page.getByRole('button', { name: 'Download PDF' }).click();
    expect((await pdf).status()).toBe(200);
    const bytes = require('fs').readFileSync(await (await download).path()) as Buffer;
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');

    // 10. The trainer sees the completed assignment for the batch and the student's report.
    await trainer.page.goto(`/organizations/${orgId}/trainer`);
    await expect(trainer.page.locator('h1.page-title')).toHaveText('Trainer Dashboard');
    await expect(trainer.page.getByText('CE 2026 Placement Batch A')).toBeVisible();
    const completedTile = trainer.page.locator('.stat-tile').filter({ hasText: 'Completed' });
    await expect(completedTile.locator('.stat-tile-value')).toHaveText('1');
    const activity = trainer.page.locator('.divide-y > div').filter({ hasText: 'Ananya Deshpande' });
    await expect(activity).toContainText('completed');
    await activity.getByRole('link', { name: 'View Reports' }).click();
    await expect(trainer.page).toHaveURL(new RegExp(`/trainer/students/${ananyaRow!._id}/reports$`));
    await expect(trainer.page.locator('main.page-container')).toContainText(finalScore.toFixed(1));
    await trainer.page.goto(`/organizations/${orgId}/trainer/students/${ananyaRow!._id}/reports/${assignment._id}`);
    await expect(trainer.page.getByText(PLACEMENT_QUESTIONS[0].questionText)).toBeVisible();
    await expect(trainer.page.getByText(finalScore.toFixed(1)).first()).toBeVisible();
    await trainer.page.goto(`/organizations/${orgId}/trainer/batches/${batch._id}/analytics`);
    await expect(trainer.page.locator('h1.page-title')).toHaveText('CE 2026 Placement Batch A — Analytics');
    await expect(trainer.page.getByText('Ananya Deshpande').first()).toBeVisible();
    await trainer.page.goto(`/organizations/${orgId}/trainer`);
    await trainer.page.locator('.surface-muted').filter({ hasText: 'CE 2026 Placement Batch A' }).getByRole('button', { name: 'Skill Gaps' }).click();
    await expect(trainer.page.locator('h1.page-title')).toHaveText('CE 2026 Placement Batch A — Skill Gaps');
    const tile = (label: string) => trainer.page.locator('.stat-tile').filter({ has: trainer.page.getByText(label, { exact: true }) }).locator('.stat-tile-value');
    await expect(tile('Students')).toHaveText('2');
    await expect(tile('Completed Interviews')).toHaveText('1');

    // 11. Placement readiness: owner, trainer and student see the same score for Ananya; Vivek has no data yet.
    await page.goto(inst(orgId, 'readiness'));
    await expect(page.locator('h1.page-title')).toHaveText('Placement Readiness');
    const readinessRes = page.waitForResponse(isApi(`/organizations/${orgId}/batches/${batch._id}/readiness`, 'GET'));
    await page.locator('#f-institute-readiness-batch').selectOption({ label: 'CE 2026 Placement Batch A' });
    const readiness = (await (await readinessRes).json()).data;
    const ananyaReadiness = readiness.students.find((r: { student: { id: string } }) => r.student.id === String(ananyaRow!._id));
    expect(ananyaReadiness).toMatchObject({ interviewsCompleted: 1, scoredInterviews: 1, insufficientData: false });
    const score = (ananyaReadiness.readinessScore as number).toFixed(0);
    const ananyaCard = page.locator('.divide-y > div').filter({ hasText: 'Ananya Deshpande' });
    await expect(ananyaCard).toContainText('1 interviews completed · 1 scored');
    await expect(ananyaCard).toContainText(score);
    await expect(page.locator('.divide-y > div').filter({ hasText: 'Vivek Raghunathan' })).toContainText('Not enough completed interviews yet.');
    await trainer.page.goto(`/organizations/${orgId}/trainer/batches/${batch._id}/readiness`);
    await expect(trainer.page.locator('.divide-y > div').filter({ hasText: 'Ananya Deshpande' })).toContainText(score);
    await student.page.goto('/student/readiness');
    await expect(student.page.locator('h1.page-title')).toHaveText('Placement Readiness');
    await expect(student.page.getByRole('heading', { name: `Sahyadri Institute of Technology ${tag}` })).toBeVisible();
    await expect(student.page.locator('.text-4xl')).toHaveText(score);

    expect(trainer.blocked).toEqual([]);
    expect(student.blocked).toEqual([]);
    await trainer.context.close();
    await student.context.close();
  });
});
