/**
 * QA Phase 5, workstream E5: institute management through the browser against the real backend.
 *
 * Self-service institute creation, the institute profile (cleared optional values saved as null), branch /
 * course / batch edits and deactivation, trainer invitation and profile, the people import (re-import and
 * mixed trainer/student rows), the QA-5 server-backed student search on Interview Assignments with a roster
 * over 100, the organization-credit rule at interview start, and a light permission check for TRAINER and
 * ORG_MEMBER (cross-organization isolation and suspension are covered in depth by workstream E6).
 */
import { test, expect, signIn } from '../support/e2e';
import {
  addInvitedMember,
  apiAssign,
  apiBatch,
  apiBranch,
  apiCourse,
  apiQuestionSetAndTemplate,
  apiStudent,
  activateStudentViaApi,
  assignmentsOf,
  batchesOf,
  branchesOf,
  buyInstituteCredits,
  clickAndWait,
  coursesOf,
  inst,
  instituteOwner,
  isApi,
  membership,
  navLabels,
  oid,
  orgCredits,
  orgDoc,
  otherBrowser,
  peopleCsv,
  qaEmail,
  short,
  studentByEmail,
  studentsOf,
  userByEmail,
} from '../support/institute';
import { mailbox, QA_PASSWORD } from '../support/e2e';

test.describe('Institute management (E5)', () => {
  test('[TC-E2E-INST-001] A signed-in user creates an institute on the Create Organization page and becomes its owner', async ({ page, api, db }) => {
    const user = await api.registerVerified('inst001', { name: 'Dr. Kavita Joshi' });
    await signIn(page, user.token);
    await page.goto('/organizations/new');
    await expect(page.locator('h1.page-title')).toHaveText('Create Organization');
    await page.getByRole('button', { name: 'Institute' }).click();
    const name = `Vidyalankar Placement Academy ${short()}`;
    await page.getByLabel('Organization Name').fill(name);
    await page.getByLabel(/Institute Type/).selectOption({ label: 'Training Institute' });
    await page.getByLabel(/Affiliation/).fill('Savitribai Phule Pune University');
    const created = page.waitForResponse(isApi('/organizations', 'POST'));
    await page.getByRole('button', { name: 'Create Organization' }).click();
    expect((await created).status()).toBe(201);
    const org = await db.collection('organizations').findOne({ name });
    expect(org).toMatchObject({ type: 'institute', status: 'active', instituteProfile: { instituteKind: 'training-institute', affiliation: 'Savitribai Phule Pune University' } });
    expect(String(org!.ownerUserId)).toBe(user.id);
    await expect(page).toHaveURL(new RegExp(`/organizations/${org!._id}/dashboard$`));
    expect(await membership(db, String(org!._id), user.id)).toMatchObject({ role: 'owner', status: 'active' });
    // The institute section of the navigation is offered to the owner.
    const labels = await navLabels(page);
    for (const l of ['Institute Profile', 'Branches', 'Courses', 'Batches', 'Students', 'Trainers', 'Interview Templates', 'Interview Assignments', 'Placement Readiness', 'Billing & Credits']) {
      expect(labels, `owner nav has ${l}`).toContain(l);
    }
    expect(labels).not.toContain('Trainer Dashboard');
  });

  test('[TC-E2E-INST-002] Institute profile edit saves the details; clearing an optional number and selection saves null', async ({ page, api, db }) => {
    const { owner, orgId } = await instituteOwner(api, 'inst002', 'Prof. Arvind Menon', `Malabar Engineering College ${short()}`);
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(inst(orgId, 'profile'));
    await expect(page.locator('h1.page-title')).toHaveText('Institute Profile');
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Institute Type').selectOption({ label: 'College' });
    await page.getByLabel('Official Name').fill('Malabar College of Engineering and Technology');
    await page.getByLabel('Accreditation').fill('NAAC A+');
    await page.getByLabel('Established Year').fill('1998');
    await page.getByLabel('Student Count').fill('2400');
    await page.getByLabel('Placement Email').fill('placements@qa.example.com');
    await clickAndWait(page, 'Save Changes', `/organizations/${orgId}/institute-profile`, 'PUT', 200);
    await expect(page.getByText('Institute profile saved.')).toBeVisible();
    let saved = (await orgDoc(db, orgId))!.instituteProfile;
    expect(saved).toMatchObject({ instituteKind: 'college', officialName: 'Malabar College of Engineering and Technology', accreditation: 'NAAC A+', establishedYear: 1998, studentCount: 2400 });

    // Clear the optional number and the selection.
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Student Count').fill('');
    await page.getByLabel('Institute Type').selectOption('');
    const put = page.waitForResponse(isApi(`/organizations/${orgId}/institute-profile`, 'PUT'));
    await page.getByRole('button', { name: 'Save Changes' }).click();
    const res = await put;
    expect(res.status()).toBe(200);
    const sent = res.request().postDataJSON();
    expect(sent.studentCount).toBeNull();
    expect(sent.instituteKind).toBeNull();
    saved = (await orgDoc(db, orgId))!.instituteProfile;
    expect(saved.studentCount ?? null).toBeNull();
    expect(saved.instituteKind ?? null).toBeNull();
    expect(saved).toMatchObject({ establishedYear: 1998, accreditation: 'NAAC A+' });
    const studentCountRow = page.locator('dl > div').filter({ hasText: 'Student Count' });
    await expect(studentCountRow.locator('dd')).toHaveText('—');
  });

  test('[TC-E2E-INST-003] Branch, course and batch edits save to the database; clearing optional batch fields saves null; a deactivated branch becomes inactive', async ({ page, api, db }) => {
    const { owner, orgId } = await instituteOwner(api, 'inst003', 'Sunita Bhattacharya', `Kolkata Skill Institute ${short()}`);
    const branchId = await apiBranch(api, owner.token, orgId, 'Salt Lake Campus', { city: 'Kolkata' });
    const courseId = await apiCourse(api, owner.token, orgId, 'Full Stack Development', { durationMonths: 6 });
    await apiBatch(api, owner.token, orgId, 'FSD Weekend Batch', courseId, { academicYear: '2026', capacity: 40 });
    await signIn(page, owner.token, { activeOrganizationId: orgId });

    // Branch edit (contact email blank is allowed: QA-BL-350)
    await page.goto(inst(orgId, 'branches'));
    await page.getByRole('row').filter({ hasText: 'Salt Lake Campus' }).getByRole('button', { name: 'Edit branch' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Salt Lake Sector V Campus');
    await page.getByLabel('Postal Code').fill('700091');
    await clickAndWait(page, 'Save Changes', `/organizations/${orgId}/branches/${branchId}`, 'PUT', 200);
    await expect(page.getByRole('cell', { name: 'Salt Lake Sector V Campus' })).toBeVisible();
    expect((await branchesOf(db, orgId))[0]).toMatchObject({ name: 'Salt Lake Sector V Campus', postalCode: '700091', city: 'Kolkata' });

    // Course edit
    await page.goto(inst(orgId, 'courses'));
    await page.getByRole('row').filter({ hasText: 'Full Stack Development' }).getByRole('button', { name: 'Edit course' }).click();
    await page.getByLabel('Duration (months, optional)').fill('9');
    await page.getByLabel('Branch (optional)').selectOption({ label: 'Salt Lake Sector V Campus' });
    await clickAndWait(page, 'Save Changes', `/organizations/${orgId}/courses/${courseId}`, 'PUT', 200);
    const [course] = await coursesOf(db, orgId);
    expect(course.durationMonths).toBe(9);
    expect(String(course.branchId)).toBe(branchId);

    // Batch edit: clear capacity and academic year
    await page.goto(inst(orgId, 'batches'));
    await page.getByRole('row').filter({ hasText: 'FSD Weekend Batch' }).getByRole('button', { name: 'Edit batch' }).click();
    await page.getByLabel('Name', { exact: true }).fill('FSD Weekend Batch 2026');
    await page.getByLabel('Capacity (optional)').fill('');
    await page.getByLabel('Academic Year (optional)').fill('');
    const [batchBefore] = await batchesOf(db, orgId);
    await clickAndWait(page, 'Save Changes', `/organizations/${orgId}/batches/${batchBefore._id}`, 'PUT', 200);
    const [batch] = await batchesOf(db, orgId);
    expect(batch.name).toBe('FSD Weekend Batch 2026');
    expect(batch.capacity ?? null).toBeNull();
    expect(batch.academicYear ?? null).toBeNull();

    // Deactivate the branch (browser confirm accepted)
    await page.goto(inst(orgId, 'branches'));
    page.once('dialog', (d) => d.accept());
    const del = page.waitForResponse(isApi(`/organizations/${orgId}/branches/${branchId}`, 'DELETE'));
    await page.getByRole('row').filter({ hasText: 'Salt Lake Sector V Campus' }).getByRole('button', { name: 'Deactivate branch' }).click();
    expect((await del).status()).toBe(200);
    await expect.poll(async () => (await branchesOf(db, orgId))[0].status).toBe('inactive');
  });

  test('[TC-E2E-INST-004] Trainer invitation: email captured, accepted, TRAINER membership; owner edits the trainer profile; the trainer gets the Trainer Dashboard and no management controls', async ({ page, api, db, browser, baseURL }) => {
    const { owner, orgId } = await instituteOwner(api, 'inst004', 'Rekha Pillai', `Kochi Tech Academy ${short()}`);
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    const email = qaEmail('inst004trainer');
    await page.goto(inst(orgId, 'trainers'));
    await page.getByRole('button', { name: 'Invite Trainer' }).click();
    await page.getByLabel('Name (optional)').fill('Sanjay Nair');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await clickAndWait(page, 'Send Invite', `/organizations/${orgId}/trainers/invite`, 'POST', [200, 201]);
    await expect(page.getByText(email)).toBeVisible(); // pending invitation listed
    const invitation = await db.collection('organization_invitations').findOne({ organizationId: oid(orgId), email });
    expect(invitation).toMatchObject({ role: 'trainer', status: 'pending' });

    const mail = await mailbox.waitFor(email, /invited to join/i);
    const trainer = await otherBrowser(browser, baseURL!);
    await trainer.page.goto(mailbox.linkIn(mail, '/accept-invite/'));
    await trainer.page.getByPlaceholder('New password', { exact: true }).fill(QA_PASSWORD);
    await trainer.page.getByPlaceholder('Confirm password').fill(QA_PASSWORD);
    await trainer.page.getByRole('button', { name: 'Set Password & Activate' }).click();
    await expect(trainer.page).toHaveURL(new RegExp(`/organizations/${orgId}/dashboard$`));
    const user = await userByEmail(db, email);
    const member = await membership(db, orgId, user!._id);
    expect(member).toMatchObject({ role: 'trainer', status: 'active' });
    expect((await db.collection('organization_invitations').findOne({ _id: invitation!._id }))!.status).toBe('accepted');

    // The trainer's navigation follows the TRAINER permission set (organization:view, members:view,
    // question-sets, interviews, analytics) and adds the Trainer Dashboard, which only a TRAINER gets.
    const labels = await navLabels(trainer.page);
    for (const l of ['Trainer Dashboard', 'Students', 'Interview Templates', 'Interview Assignments', 'Placement Readiness']) expect(labels, `trainer nav has ${l}`).toContain(l);
    await trainer.page.goto(inst(orgId, 'students'));
    await expect(trainer.page.locator('h1.page-title')).toHaveText('Students');
    await expect(trainer.page.getByRole('button', { name: 'Add Student', exact: true })).toHaveCount(0);
    await trainer.page.goto(`/organizations/${orgId}/trainer`);
    await expect(trainer.page.locator('h1.page-title')).toHaveText('Trainer Dashboard');
    await expect(trainer.page.getByText('You have no course or batch assignments yet.')).toBeVisible();

    // Owner fills in the trainer profile.
    await page.reload();
    await page.getByRole('region', { name: 'Trainers' }).getByText(email).click();
    await page.getByLabel('Employee Code').fill('KTA-T-0042');
    await page.getByLabel('Designation').fill('Senior Placement Trainer');
    await page.getByLabel('Department').fill('Training & Placement Cell');
    await page.getByLabel('Specialization (comma-separated)').fill('Data Structures, Aptitude, Communication');
    await clickAndWait(page, 'Save Profile', new RegExp(`/trainers/${member!._id}/profile$`), 'PUT', 200);
    await expect(page.getByText('Profile saved.')).toBeVisible();
    const profile = await db.collection('institute_trainer_profiles').findOne({ organizationId: oid(orgId) });
    expect(profile).toMatchObject({ employeeCode: 'KTA-T-0042', designation: 'Senior Placement Trainer', department: 'Training & Placement Cell', specialization: ['Data Structures', 'Aptitude', 'Communication'] });
    expect(trainer.blocked).toEqual([]);
    await trainer.context.close();
  });

  test('[TC-E2E-INST-005] People import: a mixed file invites the trainer and creates students; re-importing the same file creates no duplicates', async ({ page, api, db }) => {
    const { owner, orgId } = await instituteOwner(api, 'inst005', 'Harpreet Kaur', `Punjab Career Institute ${short()}`);
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    const rows = [
      { name: 'Gurpreet Singh Sandhu', email: qaEmail('inst005gurpreet'), userType: 'STUDENT' },
      { name: 'Simran Kaur Gill', email: qaEmail('inst005simran'), userType: 'student' },
      { name: 'Amandeep Sidhu', email: qaEmail('inst005trainer'), userType: 'TRAINER' },
    ];
    const file = { name: 'punjab-intake-2026.csv', mimeType: 'text/csv', buffer: peopleCsv([...rows, { ...rows[0], name: 'Gurpreet Duplicate' }]) };
    const importOnce = async () => {
      await page.goto(inst(orgId, 'students'));
      await page.getByRole('button', { name: 'Import File (CSV/XLSX)' }).click();
      const dialog = page.getByRole('dialog', { name: 'Import Trainers & Students' });
      await dialog.getByLabel('People file (CSV or XLSX)').setInputFiles(file);
      const preview = page.waitForResponse(isApi(`/organizations/${orgId}/people/import/preview`, 'POST'));
      await dialog.getByRole('button', { name: 'Preview' }).click();
      const body = (await (await preview).json()).data;
      return { dialog, preview: body };
    };

    const first = await importOnce();
    expect(first.preview).toMatchObject({ totalRows: 4, validRows: 3, duplicateRows: 1 });
    await expect(first.dialog.getByText('Trainers', { exact: true }).locator('..')).toContainText('1');
    const commit = page.waitForResponse(isApi(`/organizations/${orgId}/people/import/commit`, 'POST'));
    await first.dialog.getByRole('button', { name: 'Confirm Import (3 rows)' }).click();
    const result = (await (await commit).json()).data;
    expect(result).toMatchObject({ created: 2, invited: 1, failed: 1 });
    await first.dialog.getByRole('button', { name: 'Done' }).click();
    expect((await studentsOf(db, orgId)).map((s) => s.email).sort()).toEqual([rows[0].email, rows[1].email].sort());
    expect(await db.collection('organization_invitations').countDocuments({ organizationId: oid(orgId), email: rows[2].email, role: 'trainer', status: 'pending' })).toBe(1);
    await mailbox.waitFor(rows[0].email, /set up your/i);
    await mailbox.waitFor(rows[2].email, /invited to join/i);
    await expect(page.getByRole('cell', { name: rows[1].email })).toBeVisible();

    // Same file again: nothing new.
    const second = await importOnce();
    expect(second.preview.validRows).toBe(0);
    await expect(second.dialog.getByRole('button', { name: /Confirm Import/ })).toBeDisabled();
    expect(await studentsOf(db, orgId)).toHaveLength(2);
    expect(await db.collection('organization_invitations').countDocuments({ organizationId: oid(orgId), email: rows[2].email })).toBe(1);
  });

  test('[TC-E2E-INST-006] Interview Assignments with a roster over 100: the student is found by server search to assign, and the searchable filter shows only that student', async ({ page, api, db }) => {
    test.setTimeout(240_000);
    const { owner, orgId } = await instituteOwner(api, 'inst006', 'Nandini Rao', `Hyderabad Placement Hub ${short()}`);
    const first = ['Aarav', 'Ishaan', 'Diya', 'Saanvi', 'Reyansh', 'Myra', 'Kabir', 'Anika', 'Vihaan', 'Aditi'];
    const last = ['Reddy', 'Naidu', 'Varma', 'Chowdary', 'Rao'];
    const roster = Array.from({ length: 104 }, (_, i) => ({
      firstName: first[i % first.length],
      lastName: `${last[i % last.length]}`,
      enrollmentNumber: `HPH-2026-${String(i + 1).padStart(4, '0')}`,
    }));
    await api.call('POST', `/organizations/${orgId}/students/bulk`, { token: owner.token, data: { students: roster }, expected: [200, 201] });
    // Student #105 — alphabetically and by creation last, so not in the first page of 100.
    const target = await apiStudent(api, owner.token, orgId, { firstName: 'Zoya', lastName: 'Tummala', enrollmentNumber: 'HPH-2026-0105' });
    expect(await studentsOf(db, orgId)).toHaveLength(105);
    const { templateId } = await apiQuestionSetAndTemplate(api, owner.token, orgId, 'Aptitude Screening Round');
    // Another student already has an assignment, so the filter has something to hide.
    const other = (await studentsOf(db, orgId))[0];
    await apiAssign(api, owner.token, orgId, templateId, [String(other._id)]);
    await signIn(page, owner.token, { activeOrganizationId: orgId });

    await page.goto(inst(orgId, 'interview-assignments'));
    await expect(page.locator('h1.page-title')).toHaveText('Interview Assignments');
    await page.getByRole('button', { name: 'Assign Interview' }).click();
    await page.getByLabel('Template', { exact: true }).selectOption({ label: 'Aptitude Screening Round' });
    const search = page.waitForResponse((r) => isApi(`/organizations/${orgId}/students`, 'GET')(r) && new URL(r.url()).searchParams.get('search') === 'Tummala');
    await page.getByPlaceholder('Search students').fill('Tummala');
    expect((await search).status()).toBe(200);
    await page.locator('label').filter({ hasText: 'Zoya Tummala' }).getByRole('checkbox').check();
    await page.locator('form').getByRole('button', { name: 'Assign Interview' }).click();
    await expect(page.getByText('1 assigned, 0 failed of 1')).toBeVisible();
    const assignments = await assignmentsOf(db, orgId);
    expect(assignments.map((a) => String(a.studentId))).toEqual([String(other._id), target]);
    await page.locator('form').getByRole('button', { name: 'Close' }).click();

    // The list filter: a combobox that asks the server.
    const combo = page.getByRole('combobox', { name: 'Filter by student' });
    await combo.click();
    const filterSearch = page.waitForResponse((r) => isApi(`/organizations/${orgId}/students`, 'GET')(r) && new URL(r.url()).searchParams.get('search') === 'HPH-2026-0105');
    await combo.fill('HPH-2026-0105');
    expect((await filterSearch).status()).toBe(200);
    const listed = page.waitForResponse((r) => isApi(`/organizations/${orgId}/interview-assignments`, 'GET')(r) && new URL(r.url()).searchParams.get('studentId') === target);
    await page.getByRole('option', { name: /Zoya Tummala/ }).click();
    const body = (await (await listed).json()).data;
    expect(body.assignments.map((a: { studentId?: string; student?: { id: string } }) => a.studentId ?? a.student?.id)).toEqual([target]);
    const rows = page.getByRole('row').filter({ hasText: 'Aptitude Screening Round' });
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Zoya Tummala');
  });

  test('[TC-E2E-INST-007] With no organization credits the student cannot start: the start is refused, nothing is consumed and the assignment stays assigned', async ({ page, api, db, browser, baseURL }) => {
    const { owner, orgId } = await instituteOwner(api, 'inst007', 'Mohammed Irfan', `Lucknow Career Point ${short()}`);
    const email = qaEmail('inst007student');
    await apiStudent(api, owner.token, orgId, { firstName: 'Fatima', lastName: 'Siddiqui', email, enrollmentNumber: 'LCP-26-019' });
    const student = (await studentByEmail(db, orgId, email))!;
    const { templateId } = await apiQuestionSetAndTemplate(api, owner.token, orgId, 'Mock HR Round');
    const [assignmentId] = await apiAssign(api, owner.token, orgId, templateId, [String(student._id)]);
    const studentToken = await activateStudentViaApi(api, email);
    expect((await orgCredits(db, orgId)).balance).toBe(0);

    await signIn(page, studentToken);
    await page.goto(`/student/assignments/${assignmentId}`);
    const start = page.waitForResponse(isApi(`/student-portal/assignments/${assignmentId}/start`, 'POST'));
    await page.getByRole('button', { name: 'Start Interview' }).click();
    const res = await start;
    expect(res.status()).toBe(402);
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/student/assignments/${assignmentId}$`));
    const after = await db.collection('institute_student_interview_assignments').findOne({ _id: oid(assignmentId) });
    expect(after!.status).toBe('assigned');
    expect(after!.interviewId ?? null).toBeNull();
    expect((await orgCredits(db, orgId)).ledger).toHaveLength(0);
    expect(await db.collection('interviews').countDocuments({ userId: student.userId })).toBe(0);

    // Once the institute buys credits the same student can start.
    await buyInstituteCredits(api, owner, orgId, 'STARTER');
    const retry = page.waitForResponse(isApi(`/student-portal/assignments/${assignmentId}/start`, 'POST'));
    await page.getByRole('button', { name: 'Start Interview' }).click();
    expect((await retry).status()).toBe(200);
    await expect(page).toHaveURL(/\/interview\/[a-f0-9]{24}$/);
    expect((await orgCredits(db, orgId)).balance).toBe(99);
  });

  test('[TC-E2E-INST-008] Trainer and plain member cannot perform owner actions: controls hidden and the API refuses (403)', async ({ page, api, db, browser, baseURL }) => {
    const { owner, orgId } = await instituteOwner(api, 'inst008', 'Geeta Krishnan', `Chennai Coding School ${short()}`);
    const courseId = await apiCourse(api, owner.token, orgId, 'Java Full Stack');
    await apiBatch(api, owner.token, orgId, 'Java Evening Batch', courseId);
    const trainer = await addInvitedMember(api, owner, orgId, 'trainer', 'Balaji Subramanian');
    const member = await addInvitedMember(api, owner, orgId, 'member', 'Lavanya Iyer');

    // Trainer
    await signIn(page, trainer.token, { activeOrganizationId: orgId });
    await page.goto(inst(orgId, 'branches'));
    await expect(page.locator('h1.page-title')).toHaveText('Branches');
    await expect(page.getByRole('button', { name: 'Add Branch' })).toHaveCount(0);
    await page.goto(inst(orgId, 'students'));
    await expect(page.locator('h1.page-title')).toHaveText('Students');
    await expect(page.getByRole('button', { name: 'Add Student', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Import File (CSV/XLSX)' })).toHaveCount(0);
    await page.goto(inst(orgId, 'trainers'));
    await expect(page.locator('h1.page-title')).toHaveText('Trainers');
    await expect(page.getByRole('button', { name: 'Invite Trainer' })).toHaveCount(0);
    expect((await api.call('POST', `/organizations/${orgId}/branches`, { token: trainer.token, data: { name: 'Rogue Branch' } })).status).toBe(403);
    expect((await api.call('POST', `/organizations/${orgId}/students`, { token: trainer.token, data: { firstName: 'Rogue' } })).status).toBe(403);
    expect((await api.call('POST', `/organizations/${orgId}/trainers/invite`, { token: trainer.token, data: { email: qaEmail('rogue') } })).status).toBe(403);
    expect((await api.call('POST', `/organizations/${orgId}/billing/checkout/credits`, { token: trainer.token, data: { planCode: 'STARTER', idempotencyKey: 'qa-e5-rogue-0001' } })).status).toBe(403);

    // Member
    const memberPage = await otherBrowser(browser, baseURL!);
    await signIn(memberPage.page, member.token, { activeOrganizationId: orgId });
    await memberPage.page.goto(inst(orgId, 'batches'));
    await expect(memberPage.page.locator('h1.page-title')).toHaveText('Batches');
    await expect(memberPage.page.getByRole('cell', { name: 'Java Evening Batch' })).toBeVisible();
    await expect(memberPage.page.getByRole('button', { name: 'Add Batch' })).toHaveCount(0);
    const labels = await navLabels(memberPage.page);
    for (const l of ['Trainers', 'Interview Templates', 'Placement Readiness', 'Trainer Dashboard']) expect(labels, `member nav must not offer ${l}`).not.toContain(l);
    expect((await api.call('POST', `/organizations/${orgId}/batches`, { token: member.token, data: { name: 'Rogue', courseId } })).status).toBe(403);
    expect((await api.call('POST', `/organizations/${orgId}/question-sets`, { token: member.token, data: { name: 'Rogue', questions: [{ questionText: 'Why?' }] } })).status).toBe(403);
    expect((await api.call('GET', `/organizations/${orgId}/trainer-dashboard`, { token: member.token })).status).toBe(403);

    // Nothing was written by either of them.
    expect(await branchesOf(db, orgId)).toHaveLength(0);
    expect(await studentsOf(db, orgId)).toHaveLength(0);
    expect(await batchesOf(db, orgId)).toHaveLength(1);
    expect(await db.collection('questionsets').countDocuments({ organizationId: oid(orgId) })).toBe(0);
    expect(memberPage.blocked).toEqual([]);
    await memberPage.context.close();
  });
});
