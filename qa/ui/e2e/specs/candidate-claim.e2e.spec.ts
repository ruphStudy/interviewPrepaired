/**
 * QA-6B — QA-BL-046/047 durable candidate identity linking, full stack (docs/design/candidate-identity-linking.md
 * section 13.1). Invite-then-register: an employer invites an address that has no account yet; the candidate registers
 * and verifies afterwards, so the record is NOT shown by email alone (recycled-address rule b). Opening the emailed
 * link while signed in and choosing "Add to my account" claims it (atomic, proof = signed in + verified + same address
 * + valid token); the record then appears in the Candidate Portal. A different signed-in account opening the same
 * (forwarded) link is refused with the generic message and gains nothing.
 * Pipeline setup that is not the subject of the test goes through the real API (support/employer.ts).
 */
import { test, expect, qaEmail } from '../support/e2e';
import { loginViaUi, secondDevice } from '../support/auth';
import { candidateByEmail, clickAndWait, companyOwner, invitedCandidate, isApi, oid } from '../support/employer';

test.describe('Candidate identity linking (QA-6B)', () => {
  test('[TC-E2E-QA6B-LNK-001] invite, then register, then open the emailed link while signed in and add it: the record appears in the Candidate Portal; a forwarded link opened by another account is refused', async ({
    page,
    api,
    db,
    request,
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000);
    const orgName = `Saffron Analytics ${Date.now().toString(36)}`;
    const a = await companyOwner(api, 'lnk001owner', 'Pooja Iyer', orgName);
    const email = qaEmail('lnk001ritu');
    const inv = await invitedCandidate(api, request, a.owner.token, a.orgId, { firstName: 'Ritu', lastName: 'Sharma', email, jobTitle: 'Data Platform Engineer' });

    // Ritu registers only after the invitation was sent, verifies her address and signs in through the login form.
    const ritu = await api.registerVerified('lnk001ritu', { email, name: 'Ritu Sharma' });
    expect((await loginViaUi(page, ritu.email, ritu.password)).status()).toBe(200);

    // Not shown by email alone: the invitation predates her verification.
    await page.goto('/candidate-portal');
    const before = page.waitForResponse(isApi('/candidate-portal/dashboard', 'GET'));
    await page.reload();
    expect((await (await before).json()).data.dashboards).toEqual([]);
    await expect(page.getByText('Data Platform Engineer')).toHaveCount(0);

    // A different signed-in account opening the forwarded link is refused generically and nothing is linked.
    const other = await api.registerVerified('lnk001other', { name: 'Forwarded To' });
    const device = await secondDevice(browser, baseURL!);
    expect((await loginViaUi(device.page, other.email, other.password)).status()).toBe(200);
    await device.page.goto(inv.link);
    await expect(device.page.getByRole('heading', { name: 'Keep this assessment in your account' })).toBeVisible();
    await clickAndWait(device.page, 'Add to my account', '/candidate-portal/links/claim', 'POST', 409);
    await expect(device.page.getByText(/could not be added to your account/)).toBeVisible();
    expect((await candidateByEmail(db, a.orgId, email))!.linkedUserId).toBeUndefined();
    await device.context.close();

    // Ritu opens the emailed link while signed in and adds the assessment to her account.
    await page.goto(inv.link);
    await expect(page.getByRole('heading', { name: 'Keep this assessment in your account' })).toBeVisible();
    await expect(page.getByText(`Signed in as ${ritu.email}.`)).toBeVisible();
    await clickAndWait(page, 'Add to my account', '/candidate-portal/links/claim', 'POST', 200);
    await expect(page.getByText('Added to your Candidate Portal.')).toBeVisible();
    const record = await candidateByEmail(db, a.orgId, email);
    expect(String(record!.linkedUserId)).toBe(String(oid(ritu.id)));
    expect(record!.linkMethod).toBe('invitation_token');

    // The record now appears in her Candidate Portal (sidebar entry included).
    const after = page.waitForResponse(isApi('/candidate-portal/dashboard', 'GET'));
    await page.getByRole('link', { name: 'Open Candidate Portal' }).click();
    const body = await (await after).json();
    expect(body.data.dashboards.map((d: { organization: { name: string } }) => d.organization.name)).toEqual([orgName]);
    const block = page.locator('.card').filter({ has: page.getByRole('heading', { name: orgName }) });
    await expect(block).toContainText('Data Platform Engineer');
    await expect(block).toContainText('Invited');
    await expect(page.locator('nav:visible').first().getByRole('link', { name: 'Candidate Portal' })).toBeVisible();
  });
});
