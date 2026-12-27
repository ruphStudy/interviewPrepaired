/**
 * QA Phase 5, workstream E5: the student portal, full stack.
 *
 * A student added by the institute receives an account-setup email, activates the account from the emailed
 * link, signs in and finds the institute's assignments; an interview left half-way is resumed without a
 * second organization credit; a student cannot open another student's assignment. Checked in this run's
 * QA database (roster row, linked account, assignment status, interview, organization credit ledger).
 */
import { test, expect, signIn, mailbox } from '../support/e2e';
import {
  STUDENT_ANSWERS,
  activateFromEmailInBrowser,
  activateStudentViaApi,
  apiAssign,
  apiBatch,
  apiCourse,
  apiQuestionSetAndTemplate,
  apiStudent,
  buyInstituteCredits,
  clickAndWait,
  completeAssignedInterviewByTyping,
  inst,
  instituteOwner,
  isApi,
  loginInBrowser,
  membership,
  navLabels,
  oid,
  orgCredits,
  otherBrowser,
  qaEmail,
  short,
  studentByEmail,
  userByEmail,
  withoutBrowserSpeech,
} from '../support/institute';

test.describe('Student portal (E5)', () => {
  test('[TC-E2E-STU-001] Owner adds a student by hand; the student activates from the emailed link, signs in and sees the Student Portal with the institute', async ({ page, api, db, browser, baseURL }) => {
    const orgName = `Nagpur Institute of Management ${short()}`;
    const { owner, orgId } = await instituteOwner(api, 'stu001', 'Dr. Prakash Wankhede', orgName);
    const courseId = await apiCourse(api, owner.token, orgId, 'MBA Finance');
    await apiBatch(api, owner.token, orgId, 'MBA-FIN 2026', courseId);
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    const email = qaEmail('stu001pooja');
    await page.goto(inst(orgId, 'students'));
    await page.getByRole('button', { name: 'Add Student', exact: true }).click();
    await page.getByLabel('First Name').fill('Pooja');
    await page.getByLabel('Last Name (optional)').fill('Ghodke');
    await page.getByLabel('Email (optional)').fill(email);
    await page.getByLabel('Phone (optional)').fill('+91 98220 45671');
    await page.getByLabel('Enrollment Number (optional)').fill('NIM-MBA-2026-031');
    await page.getByLabel('Graduation Year (optional)').fill('2026');
    await page.getByLabel('Batch (optional)').selectOption({ label: 'MBA-FIN 2026' });
    await clickAndWait(page, 'Create Student', `/organizations/${orgId}/students`, 'POST', 201);
    await expect(page.getByRole('cell', { name: email })).toBeVisible();

    const row = await studentByEmail(db, orgId, email);
    expect(row).toMatchObject({ firstName: 'Pooja', lastName: 'Ghodke', enrollmentNumber: 'NIM-MBA-2026-031', graduationYear: 2026, status: 'active' });
    expect(String(row!.courseId)).toBe(courseId);
    const account = await userByEmail(db, email);
    expect(account).toMatchObject({ pendingPasswordActivation: true, name: 'Pooja Ghodke' });
    expect(String(row!.userId)).toBe(String(account!._id));
    expect(await membership(db, orgId, account!._id), 'a student is not an organization member').toBeNull();

    // The student opens the emailed link on their own device.
    const student = await otherBrowser(browser, baseURL!);
    const setup = await mailbox.waitFor(email, /set up your/i);
    expect(setup.subject).toBe('Set up your EnterSkill account');
    expect(mailbox.textOf(setup)).toContain(orgName);
    await activateFromEmailInBrowser(student.page, email);
    expect((await userByEmail(db, email))!.pendingPasswordActivation).toBe(false);
    await loginInBrowser(student.page, email);
    const labels = await navLabels(student.page);
    for (const l of ['Student Dashboard', 'My Assignments', 'My History', 'Readiness']) expect(labels).toContain(l);
    await student.page.getByRole('link', { name: 'Student Dashboard' }).click();
    await expect(student.page.locator('h1.page-title')).toHaveText('Hi, Pooja');
    const block = student.page.locator('.card').filter({ has: student.page.getByRole('heading', { name: orgName }) });
    await expect(block).toContainText('Pooja Ghodke · NIM-MBA-2026-031');
    await expect(block).toContainText('No upcoming assignments right now.');
    // The emailed link is single use.
    const link = mailbox.linkIn(setup, '/reset-password/');
    const replay = await api.call('PUT', `/auth/reset-password/${link.split('/reset-password/')[1]}`, { data: { password: 'Another#Pass2026' } });
    expect(replay.status).toBe(400);
    expect(student.blocked).toEqual([]);
    await student.context.close();
  });

  test('[TC-E2E-STU-002] [QA-BL-351] A student who activates from the emailed set-up link has a verified email (the link proved it), like an invited member', async ({ page, api, db }) => {
    const { owner, orgId } = await instituteOwner(api, 'stu002', 'Shalini Mathur', `Jaipur Commerce Academy ${short()}`);
    const email = qaEmail('stu002rohit');
    await apiStudent(api, owner.token, orgId, { firstName: 'Rohit', lastName: 'Saxena', email });
    await activateFromEmailInBrowser(page, email);
    await loginInBrowser(page, email);
    await page.goto('/student');
    await expect(page.locator('h1.page-title')).toHaveText('Hi, Rohit');
    expect((await userByEmail(db, email))!.isVerified, 'email ownership proven by the emailed link').toBe(true);
    await expect(page.getByText('Please verify your email to unlock all EnterSkill features.')).toBeHidden();
  });

  test('[TC-E2E-STU-003] A student who leaves the interview half-way resumes the same interview from My Assignments; only one organization credit is consumed', async ({ page, api, db }) => {
    const { owner, orgId } = await instituteOwner(api, 'stu003', 'Venkatesh Iyengar', `Mysuru Tech Institute ${short()}`);
    await buyInstituteCredits(api, owner, orgId);
    const email = qaEmail('stu003divya');
    await apiStudent(api, owner.token, orgId, { firstName: 'Divya', lastName: 'Hegde', email, enrollmentNumber: 'MTI-CS-118' });
    const studentRow = (await studentByEmail(db, orgId, email))!;
    const { templateId } = await apiQuestionSetAndTemplate(api, owner.token, orgId, 'Operating Systems Viva');
    const [assignmentId] = await apiAssign(api, owner.token, orgId, templateId, [String(studentRow._id)]);
    const token = await activateStudentViaApi(api, email);
    await withoutBrowserSpeech(page);
    await signIn(page, token);

    await page.goto('/student/assignments');
    const row = page.getByRole('row').filter({ hasText: 'Operating Systems Viva' });
    const started = page.waitForResponse(isApi(`/student-portal/assignments/${assignmentId}/start`, 'POST'));
    await row.getByRole('button', { name: 'Start' }).click();
    expect((await started).status()).toBe(200);
    await expect(page).toHaveURL(/\/interview\/[a-f0-9]{24}$/);
    const interviewId = page.url().split('/interview/')[1];
    await page.getByRole('button', { name: 'Start Interview' }).click();
    await page.locator('#typedInterviewAnswer').fill(STUDENT_ANSWERS[0]);
    const first = page.waitForResponse(isApi('/interview/answer', 'POST'));
    await page.getByRole('button', { name: 'Submit Answer' }).click();
    expect((await first).status()).toBe(200);

    // Leave and come back through My Assignments.
    await page.goto('/student/assignments');
    await expect(row).toContainText('in progress');
    await row.getByRole('button', { name: 'Resume' }).click();
    await expect(page).toHaveURL(new RegExp(`/interview/${interviewId}$`));
    const assignment = await db.collection('institute_student_interview_assignments').findOne({ _id: oid(assignmentId) });
    expect(String(assignment!.interviewId)).toBe(interviewId);
    const credits = await orgCredits(db, orgId);
    expect(credits.ledger.filter((l) => l.type === 'CONSUME')).toHaveLength(1);
    expect(credits.balance).toBe(99);
    expect(await db.collection('interviews').countDocuments({ userId: studentRow.userId })).toBe(1);

    // Finish the remaining question; the assignment completes.
    await expect(page.locator('#typedInterviewAnswer').or(page.getByRole('button', { name: 'Start Interview' }))).toBeVisible();
    if (await page.getByRole('button', { name: 'Start Interview' }).isVisible()) await page.getByRole('button', { name: 'Start Interview' }).click();
    await page.locator('#typedInterviewAnswer').fill(STUDENT_ANSWERS[1]);
    const second = page.waitForResponse(isApi('/interview/answer', 'POST'));
    await page.getByRole('button', { name: 'Submit Answer' }).click();
    expect((await second).status()).toBe(200);
    await expect
      .poll(async () => (await db.collection('institute_student_interview_assignments').findOne({ _id: oid(assignmentId) }))?.status, { timeout: 30_000 })
      .toBe('completed');
    const interview = await db.collection('interviews').findOne({ _id: oid(interviewId) });
    expect(interview!.questions.map((q: { answerText?: string }) => q.answerText)).toEqual(STUDENT_ANSWERS);
    expect((await orgCredits(db, orgId)).balance).toBe(99);
  });

  test('[TC-E2E-STU-004] A student cannot open or start another student\'s assignment by URL or API', async ({ page, api, db }) => {
    const { owner, orgId } = await instituteOwner(api, 'stu004', 'Arjun Bhosale', `Kolhapur Engineering Academy ${short()}`);
    await buyInstituteCredits(api, owner, orgId);
    const a = qaEmail('stu004sneha');
    const b = qaEmail('stu004omkar');
    await apiStudent(api, owner.token, orgId, { firstName: 'Sneha', lastName: 'Patil', email: a });
    await apiStudent(api, owner.token, orgId, { firstName: 'Omkar', lastName: 'Jadhav', email: b });
    const { templateId } = await apiQuestionSetAndTemplate(api, owner.token, orgId, 'DBMS Fundamentals');
    const [, omkarAssignment] = await apiAssign(api, owner.token, orgId, templateId, [String((await studentByEmail(db, orgId, a))!._id), String((await studentByEmail(db, orgId, b))!._id)]);
    const snehaToken = await activateStudentViaApi(api, a);
    await signIn(page, snehaToken);

    await page.goto(`/student/assignments/${omkarAssignment}`);
    await expect(page.getByRole('heading', { name: "Couldn't load assignment" })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Interview' })).toHaveCount(0);
    const detail = await api.call('GET', `/student-portal/assignments/${omkarAssignment}`, { token: snehaToken });
    expect([403, 404]).toContain(detail.status);
    const start = await api.call('POST', `/student-portal/assignments/${omkarAssignment}/start`, { token: snehaToken });
    expect([403, 404]).toContain(start.status);
    // Nothing happened to Omkar's assignment or the institute's credits.
    expect((await db.collection('institute_student_interview_assignments').findOne({ _id: oid(omkarAssignment) }))!.status).toBe('assigned');
    expect((await orgCredits(db, orgId)).balance).toBe(100);
    // Sneha's own list shows only her assignment.
    await page.goto('/student/assignments');
    await expect(page.getByRole('row').filter({ hasText: 'DBMS Fundamentals' })).toHaveCount(1);
  });
  test('[TC-E2E-STU-005] @mobile On a phone the student finds the assignment from the dashboard and reaches the start screen', async ({ page, api, db }) => {
    const orgName = `Indore Commerce College ${short()}`;
    const { owner, orgId } = await instituteOwner(api, 'stu005', 'Ramesh Dubey', orgName);
    const email = qaEmail('stu005nikita');
    await apiStudent(api, owner.token, orgId, { firstName: 'Nikita', lastName: 'Agrawal', email, enrollmentNumber: 'ICC-BCOM-077' });
    const { templateId } = await apiQuestionSetAndTemplate(api, owner.token, orgId, 'Business Communication Mock');
    const [assignmentId] = await apiAssign(api, owner.token, orgId, templateId, [String((await studentByEmail(db, orgId, email))!._id)]);
    const token = await activateStudentViaApi(api, email);
    await signIn(page, token);
    await page.goto('/student');
    await expect(page.locator('h1.page-title')).toHaveText('Hi, Nikita');
    const block = page.locator('.card').filter({ has: page.getByRole('heading', { name: orgName }) });
    await expect(block.locator('.stat-tile').filter({ hasText: 'Pending' })).toContainText('1');
    await block.getByRole('button', { name: 'View All Assignments' }).click();
    await expect(page).toHaveURL(/\/student\/assignments\?organizationId=/);
    await page.getByRole('row').filter({ hasText: 'Business Communication Mock' }).getByRole('button', { name: 'View' }).click();
    await expect(page).toHaveURL(new RegExp(`/student/assignments/${assignmentId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Business Communication Mock' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Interview' })).toBeVisible();
    // No horizontal overflow on a 390 px screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});
