/**
 * QA-6B — student consent flow (QA-BL-009 follow-up), full stack. A person already has their own verified EnterSkill
 * account; the institute creates a student record with that address (QA-5C: not linked without consent), sends a link
 * invitation from the student's page, and the person accepts it from the emailed link while signed in with that
 * address. A forwarded link opened by a different account is refused and links nothing.
 * Setup that is not the subject of the test goes through the real API (support/institute.ts).
 */
import { test, expect, qaEmail, mailbox } from '../support/e2e';
import { apiStudent, clickAndWait, inst, instituteOwner, loginInBrowser, otherBrowser, short, studentByEmail, oid } from '../support/institute';

test.describe('Student link invitation (QA-6B)', () => {
  test('[TC-E2E-QA6B-STU-001] the institute sends a link invitation; a different account is refused; the invited account accepts and the record is linked', async ({
    page,
    api,
    db,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const orgName = `Lotus Institute ${short()}`;
    const { owner, orgId } = await instituteOwner(api, 'stu001owner', 'Kavita Rao', orgName);
    const email = qaEmail('stu001meera');
    const meera = await api.registerVerified('stu001meera', { email, name: 'Meera Nair' });
    const studentId = await apiStudent(api, owner.token, orgId, { firstName: 'Meera', lastName: 'Nair', email });
    expect((await studentByEmail(db, orgId, email))!.userId).toBeUndefined();

    // The owner sends the invitation from the student's page.
    await loginInBrowser(page, owner.email, owner.password);
    await page.goto(inst(orgId, `students/${studentId}`));
    const panel = page.getByTestId('student-link-invitation');
    await expect(panel).toContainText('No link invitation has been sent.');
    const since = new Date(Date.now() - 1000).toISOString();
    await clickAndWait(page, 'Send Link Invitation', /\/link-invitation$/, 'POST', 201);
    await expect(panel).toContainText(/pending/i);
    await expect(panel).toContainText(`Sent to ${email}`);
    const mail = await mailbox.waitFor(email, /asks to link your/i, { since });
    const link = mailbox.linkIn(mail, '/student-link/');

    // A different signed-in account opening the forwarded link is refused and nothing is linked.
    const other = await api.registerVerified('stu001other', { name: 'Forwarded To' });
    const device = await otherBrowser(browser, baseURL!);
    await loginInBrowser(device.page, other.email, other.password);
    await device.page.goto(link);
    await expect(device.page.getByRole('heading', { name: 'Link your account' })).toBeVisible();
    await clickAndWait(device.page, 'Accept and Link Account', /\/student-link-invitations\/[^/]+\/accept$/, 'POST', 403);
    await expect(device.page.getByText(/sent to a different email address/)).toBeVisible();
    expect((await studentByEmail(db, orgId, email))!.userId).toBeUndefined();
    await device.context.close();

    // Meera signs in with the invited address and accepts.
    await page.context().clearCookies();
    await page.evaluate(() => localStorage.clear());
    await loginInBrowser(page, meera.email, meera.password);
    await page.goto(link);
    await expect(page.getByText(orgName)).toBeVisible();
    await clickAndWait(page, 'Accept and Link Account', /\/student-link-invitations\/[^/]+\/accept$/, 'POST', 200);
    await expect(page.getByRole('heading', { name: 'Account linked' })).toBeVisible();
    expect(String((await studentByEmail(db, orgId, email))!.userId)).toBe(String(oid(meera.id)));
    const invitation = await db.collection('institute_student_link_invitations').findOne({ studentId: oid(studentId) });
    expect(invitation!.status).toBe('accepted');

    // The link is single-use.
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Invitation unavailable' })).toBeVisible();
  });
});
