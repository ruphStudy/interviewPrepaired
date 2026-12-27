/**
 * QA Phase 5, workstream E1: registration and email verification, full stack.
 *
 * Production frontend build -> real backend -> in-memory QA database. Only email delivery is captured
 * (provider boundary). Every test creates its own accounts and checks the saved database state.
 */
import { test, expect, qaEmail, QA_PASSWORD } from '../support/e2e';
import { acceptPolicies, fillRegistration, isApi, loginViaUi, userByEmail } from '../support/auth';

const BANNER = 'Please verify your email to unlock all EnterSkill features.';

test.describe('Registration and email verification (E1)', () => {
  test('[TC-E2E-AUTH-001] Registration shows the real API validation reasons, refuses a duplicate email, and saves nothing for rejected attempts', async ({ page, api, db }) => {
    const email = qaEmail('regvalid');
    await page.goto('/register');

    // Submit stays disabled until both policies are accepted (client), and the API is never called.
    await fillRegistration(page, { name: 'Ananya Rao', email, password: QA_PASSWORD });
    await expect(page.getByRole('button', { name: 'Create account' })).toBeDisabled();

    // A password that only passes the client length check because of spaces: the API trims and rejects it.
    const spaced = '        Q';
    await fillRegistration(page, { name: 'Ananya Rao', email, password: spaced });
    await acceptPolicies(page);
    const rejected = page.waitForResponse(isApi('/auth/register', 'POST'));
    await page.getByRole('button', { name: 'Create account' }).click();
    const rejectedRes = await rejected;
    expect(rejectedRes.status()).toBe(400);
    await expect(page.getByRole('alert')).toContainText('Password must be between 8 and 128 characters');
    expect(await userByEmail(db, email), 'no account saved for a rejected registration').toBeNull();

    // Duplicate email: another person already registered with this address.
    const existing = await api.registerVerified('regdup');
    await fillRegistration(page, { name: 'Second Person', email: existing.email, password: QA_PASSWORD });
    const dup = page.waitForResponse(isApi('/auth/register', 'POST'));
    await page.getByRole('button', { name: 'Create account' }).click();
    expect((await dup).status()).toBe(409);
    await expect(page.getByRole('alert')).toContainText('User already exists with this email');
    await expect(page).toHaveURL(/\/register$/);
    expect(await db.collection('users').countDocuments({ email: existing.email })).toBe(1);
    const original = await userByEmail(db, existing.email);
    expect(original!.name, 'the existing account is untouched').toBe(existing.name);
  });

  test('[TC-E2E-AUTH-002] A visitor registers, consent and FREE plan are saved, and the emailed verification link verifies the account once', async ({ page, api, mail, db, stack }) => {
    const email = qaEmail('reglink');
    await page.goto('/register');
    await fillRegistration(page, { name: 'Rohan Mehta', email, password: QA_PASSWORD });
    await acceptPolicies(page);
    const registered = page.waitForResponse(isApi('/auth/register', 'POST'));
    await page.getByRole('button', { name: 'Create account' }).click();
    expect((await registered).status()).toBe(201);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText(BANNER)).toBeVisible();

    const user = await userByEmail(db, email);
    expect(user).toBeTruthy();
    expect(user!.name).toBe('Rohan Mehta');
    expect(user!.isVerified).toBe(false);
    expect(user!.password).not.toContain(QA_PASSWORD);
    expect(user!.emailVerificationTokenHash, 'only a hash of the link token is stored').toMatch(/^[a-f0-9]{64}$/);

    // Consent recorded with the policy versions the server publishes.
    const policy = (await api.call('GET', '/privacy/policy-config', { expected: 200 })).body.data;
    const consents = await db.collection('user_consents').find({ userId: user!._id }).toArray();
    expect(consents.map((c) => [c.consentType, c.version, c.accepted, c.source]).sort()).toEqual(
      [
        ['privacy_policy', policy.privacyPolicyVersion, true, 'registration'],
        ['terms', policy.termsVersion, true, 'registration'],
      ].sort()
    );
    const subscription = await db.collection('usersubscriptions').findOne({ userId: user!._id });
    expect(subscription?.planCode, 'a FREE subscription is created at registration').toBe('FREE');

    // One verification email, containing both the link and a code.
    const messages = await mail.list(email);
    expect(messages).toHaveLength(1);
    const link = mail.linkIn(messages[0], '/verify-email/');
    expect(link.startsWith(`${stack.origin}/verify-email/`)).toBe(true);
    expect(mail.textOf(messages[0])).toMatch(/\b\d{6}\b/);

    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Email verified!' })).toBeVisible();
    await page.getByRole('button', { name: 'Go to Dashboard' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText(BANNER)).toBeHidden();

    const verified = await userByEmail(db, email);
    expect(verified!.isVerified).toBe(true);
    expect(verified!.emailVerifiedAt).toBeInstanceOf(Date);
    expect(verified!.emailVerificationTokenHash, 'link token retired').toBeUndefined();
    expect(verified!.emailVerificationCodeHash, 'sibling code retired').toBeUndefined();
    const events = await db.collection('authsecurityevents').countDocuments({ userId: user!._id, eventType: 'email_verified' });
    expect(events).toBe(1);

    // The link is single-use.
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Invalid link' })).toBeVisible();

    // Settings shows the verified state and the consent history saved at registration.
    await page.goto('/settings');
    await expect(page.getByText('Verified', { exact: true })).toBeVisible();
    await expect(page.getByText(`Terms of Service v${policy.termsVersion}`)).toBeVisible();
    await expect(page.getByText(`Privacy Policy v${policy.privacyPolicyVersion}`)).toBeVisible();
  });

  test('[TC-E2E-AUTH-003] Verification by code: a wrong code is refused, resend honours the cooldown, a resent code replaces the old one and verifies', async ({ page, mail, db }) => {
    const email = qaEmail('regcode');
    await page.goto('/register');
    await fillRegistration(page, { name: 'Meera Iyer', email, password: QA_PASSWORD });
    await acceptPolicies(page);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText(BANNER)).toBeVisible();
    const first = mail.codeIn(await mail.waitFor(email, /verify/i));
    const wrong = first === '000000' ? '111111' : '000000';

    await page.getByRole('button', { name: 'Enter code instead' }).click();
    const codeInput = page.getByLabel('6-digit verification code');
    await codeInput.fill(wrong);
    const badRes = page.waitForResponse(isApi('/auth/verify-email-code', 'POST'));
    await page.getByRole('button', { name: 'Verify code' }).click();
    expect((await badRes).status()).toBe(400);
    await expect(page.getByRole('alert')).toHaveText('Incorrect code. Please check and try again.');
    let saved = await userByEmail(db, email);
    expect(saved!.isVerified).toBe(false);
    expect(saved!.emailVerificationCodeAttempts).toBe(1);

    // Resend within the one-minute cooldown: no new email.
    const cooldown = page.waitForResponse(isApi('/auth/resend-verification', 'POST'));
    await page.getByRole('button', { name: 'Resend verification email' }).click();
    expect((await cooldown.then((r) => r.json())).data.status).toBe('cooldown');
    await expect(page.getByText('A verification email was just sent.')).toBeVisible();
    expect(await mail.list(email)).toHaveLength(1);

    // The cooldown elapses (moved into the past on the server record instead of waiting a real minute).
    await db.collection('users').updateOne({ _id: saved!._id }, { $set: { emailVerificationSentAt: new Date(Date.now() - 2 * 60 * 1000) } });
    const sent = page.waitForResponse(isApi('/auth/resend-verification', 'POST'));
    await page.getByRole('button', { name: 'Resend verification email' }).click();
    expect((await sent.then((r) => r.json())).data.status).toBe('sent');
    await expect(page.getByText('Verification email sent — check your inbox.')).toBeVisible();
    await expect.poll(async () => (await mail.list(email)).length).toBe(2);
    const second = mail.codeIn((await mail.list(email))[1]);
    saved = await userByEmail(db, email);
    expect(saved!.emailVerificationCodeAttempts, 'a resend resets the attempt counter').toBe(0);

    if (second !== first) {
      await codeInput.fill(first);
      const oldRes = page.waitForResponse(isApi('/auth/verify-email-code', 'POST'));
      await page.getByRole('button', { name: 'Verify code' }).click();
      expect((await oldRes).status(), 'the superseded code no longer works').toBe(400);
      await expect(page.getByRole('alert')).toHaveText('Incorrect code. Please check and try again.');
    }

    await codeInput.fill(second);
    const okRes = page.waitForResponse(isApi('/auth/verify-email-code', 'POST'));
    await codeInput.press('Enter');
    expect((await okRes).status()).toBe(200);
    await expect(page.getByText(BANNER)).toBeHidden();
    saved = await userByEmail(db, email);
    expect(saved!.isVerified).toBe(true);
    expect(saved!.emailVerifiedAt).toBeInstanceOf(Date);
  });

  test('[TC-E2E-AUTH-004] Five wrong verification codes lock code entry; the correct code is then refused until a new code is requested', async ({ page, mail, db }) => {
    const email = qaEmail('reglock');
    await page.goto('/register');
    await fillRegistration(page, { name: 'Kabir Shah', email, password: QA_PASSWORD });
    await acceptPolicies(page);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText(BANNER)).toBeVisible();
    const code = mail.codeIn(await mail.waitFor(email, /verify/i));
    const wrong = code === '999999' ? '888888' : '999999';

    await page.getByRole('button', { name: 'Enter code instead' }).click();
    const codeInput = page.getByLabel('6-digit verification code');
    for (let i = 1; i <= 5; i += 1) {
      await codeInput.fill(wrong);
      const res = page.waitForResponse(isApi('/auth/verify-email-code', 'POST'));
      await page.getByRole('button', { name: 'Verify code' }).click();
      expect((await res).status()).toBe(400);
      await expect(page.getByRole('alert')).toHaveText('Incorrect code. Please check and try again.');
    }
    expect((await userByEmail(db, email))!.emailVerificationCodeAttempts).toBe(5);

    await codeInput.fill(code);
    const locked = page.waitForResponse(isApi('/auth/verify-email-code', 'POST'));
    await page.getByRole('button', { name: 'Verify code' }).click();
    expect((await locked).status()).toBe(429);
    await expect(page.getByRole('alert')).toHaveText('Too many incorrect attempts. Request a new code.');
    const saved = await userByEmail(db, email);
    expect(saved!.isVerified, 'the correct code does not bypass the lock').toBe(false);
  });

  test('[TC-E2E-AUTH-018] An unverified user resends verification from Settings: cooldown first, then a new link replaces the old one and verifies the account', async ({ page, api, mail, db }) => {
    const user = await api.registerVerified('setverify', { verify: false });
    const firstMail = await mail.waitFor(user.email, /verify/i);
    const firstLink = mail.linkIn(firstMail, '/verify-email/');
    const before = await userByEmail(db, user.email);

    await loginViaUiAndOpenSettings(page, user.email);
    await expect(page.getByText('Not verified', { exact: true })).toBeVisible();
    // The app-wide banner has its own resend button: use the one in the Settings email row.
    const emailRow = page
      .locator('div', { has: page.getByText('Not verified', { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Resend verification email' }) })
      .last();
    const resend = emailRow.getByRole('button', { name: 'Resend verification email' });

    // Registration just sent an email: the server answers "cooldown" and sends nothing.
    const cooldown = page.waitForResponse(isApi('/auth/resend-verification', 'POST'));
    await resend.click();
    expect((await cooldown.then((r) => r.json())).data.status).toBe('cooldown');
    await expect(page.getByText('A verification email was just sent. Please check your inbox.')).toBeVisible();
    expect(await mail.list(user.email)).toHaveLength(1);

    // The one-minute cooldown elapses (moved into the past on the server record instead of waiting).
    await db.collection('users').updateOne({ _id: before!._id }, { $set: { emailVerificationSentAt: new Date(Date.now() - 2 * 60 * 1000) } });
    const sent = page.waitForResponse(isApi('/auth/resend-verification', 'POST'));
    await resend.click();
    expect((await sent.then((r) => r.json())).data.status).toBe('sent');
    await expect(page.getByText('Verification email sent — check your inbox.')).toBeVisible();
    await expect.poll(async () => (await mail.list(user.email)).length).toBe(2);
    const secondLink = mail.linkIn((await mail.list(user.email))[1], '/verify-email/');
    expect(secondLink).not.toBe(firstLink);
    const resent = await userByEmail(db, user.email);
    expect(resent!.emailVerificationTokenHash, 'a new link token hash replaces the old one').not.toBe(before!.emailVerificationTokenHash);
    expect(resent!.isVerified).toBe(false);

    // The superseded link no longer verifies; the new one does.
    await page.goto(firstLink);
    await expect(page.getByRole('heading', { name: 'Invalid link' })).toBeVisible();
    expect((await userByEmail(db, user.email))!.isVerified).toBe(false);
    await page.goto(secondLink);
    await expect(page.getByRole('heading', { name: 'Email verified!' })).toBeVisible();
    const verified = await userByEmail(db, user.email);
    expect(verified!.isVerified).toBe(true);
    expect(verified!.emailVerificationTokenHash).toBeUndefined();

    await page.goto('/settings');
    await expect(page.getByText('Verified', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resend verification email' })).toHaveCount(0);
  });
});

async function loginViaUiAndOpenSettings(page: import('@playwright/test').Page, email: string) {
  expect((await loginViaUi(page, email, QA_PASSWORD)).status()).toBe(200);
  await page.goto('/settings');
}
