/**
 * QA Phase 5: harness self-test. Proves the full stack is real (frontend build -> real backend -> in-memory
 * QA database) and that only external providers are stood in for.
 */
import { test, expect, qaEmail, QA_PASSWORD, signIn } from '../support/e2e';

test.describe('E2E harness', () => {
  test('[TC-E2E-HARN-001] A visitor registers in the browser, verifies with the emailed code, and the account is saved verified', async ({ page, mail, db, stack }) => {
    const email = qaEmail('harness');
    await page.goto('/register');
    await page.getByLabel('Full Name').fill('QA Harness Person');
    await page.getByLabel(/^Email/).fill(email);
    await page.getByLabel(/^Password/).fill(QA_PASSWORD);
    await page.getByLabel(/Confirm Password/i).fill(QA_PASSWORD);
    await page.getByRole('checkbox').nth(0).check();
    await page.getByRole('checkbox').nth(1).check();
    const registered = page.waitForResponse((r) => r.url().startsWith(stack.apiBase) && r.url().endsWith('/auth/register'));
    await page.getByRole('button', { name: /create account|sign up|register/i }).click();
    expect((await registered).status()).toBe(201);

    const saved = await db.collection('users').findOne({ email });
    expect(saved, 'user document saved by the real backend').toBeTruthy();
    expect(saved!.isVerified).toBe(false);
    expect(saved!.password).not.toBe(QA_PASSWORD); // hashed

    const message = await mail.waitFor(email, /verify/i);
    const code = mail.codeIn(message);
    await page.getByRole('button', { name: /enter code instead/i }).click();
    const verified = page.waitForResponse((r) => r.url().endsWith('/auth/verify-email-code'));
    await page.getByLabel('6-digit verification code').fill(code);
    await page.getByLabel('6-digit verification code').press('Enter');
    expect((await verified).status()).toBe(200);
    // The banner confirms, then disappears once the refreshed account is verified.
    await expect(page.getByText('Please verify your email to unlock all EnterSkill features.')).toBeHidden();
    await expect.poll(async () => (await db.collection('users').findOne({ email }))?.isVerified).toBe(true);
  });

  test('[TC-E2E-HARN-002] The provider stand-ins are wired: a card purchase goes through the fake checkout and the backend fulfils it', async ({ page, api, db, rzp }) => {
    const user = await api.registerVerified('harnessbuyer');
    const before = await db.collection('users').findOne({ email: user.email });
    await signIn(page, user.token);
    await page.goto('/pricing');
    await expect(page.getByRole('heading').first()).toBeVisible();
    const buttons = page.getByRole('button', { name: /^Upgrade to / });
    await expect(buttons.first()).toBeVisible();
    const verify = page.waitForResponse((r) => /\/billing\/.*verify/.test(r.url()) && r.request().method() === 'POST');
    await buttons.first().click();
    expect((await verify).status()).toBeLessThan(300);
    const opened = await page.evaluate(() => (window as any).__QA_RZP_OPENED);
    expect(opened[0].key).toBe('rzp_test_qaE2EFake');
    const state = await rzp.state();
    expect(state.payments.length).toBeGreaterThan(0);
    const orders = await db.collection('paymentorders').find({ userId: before!._id }).toArray();
    expect(orders.length, 'payment order saved for this user').toBeGreaterThan(0);
  });

  test('[TC-E2E-HARN-003] The database under test is this run\'s in-memory QA database, never the development one', async ({ db, stack }) => {
    expect(stack.mongoUri).not.toContain(':27017');
    expect(db.databaseName).toMatch(/_qa_\d+$/);
    const names = (await db.admin().listDatabases()).databases.map((d) => d.name);
    expect(names).not.toContain('interview-coach');
    expect(names).not.toContain('backupofprodutiondta');
  });
});
