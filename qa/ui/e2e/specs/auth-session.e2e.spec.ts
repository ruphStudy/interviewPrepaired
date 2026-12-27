/**
 * QA Phase 5, workstream E1: login, logout, sign-out everywhere, password reset and session handling, full stack.
 *
 * Login RATE LIMITING is deliberately not exercised here: the E2E backend runs the accepted test-only
 * express-rate-limit passthrough (every browser request comes from 127.0.0.1). The product limiter stays
 * covered by backend/test/api/auth/rateLimit.api.test.ts. The per-account lockout below is a different,
 * database-backed control and runs for real.
 */
import { test, expect, qaEmail, QA_PASSWORD, signIn, seed } from '../support/e2e';
import {
  DEACTIVATED_NOTICE,
  SESSION_EXPIRED_NOTICE,
  expectLoginRefused,
  isApi,
  loginViaUi,
  mintExpiredToken,
  openProfileMenu,
  secondDevice,
  securityEvents,
  sessionIdOf,
  sessionsOf,
  storedToken,
  userByEmail,
} from '../support/auth';

const NEW_PASSWORD = 'QaE2E#Renewed2027!';

test.describe('Login, logout and sessions (E1)', () => {
  test('[TC-E2E-AUTH-010] Login refuses a wrong password generically, signs in with the right one, and logout revokes that session on the server @mobile', async ({ page, api, db }) => {
    const user = await api.registerVerified('login');
    await expectLoginRefused(page, user.email, 'Wrong#Password1', 'Invalid credentials');
    await expectLoginRefused(page, qaEmail('nosuchuser'), QA_PASSWORD, 'Invalid credentials');
    let saved = await userByEmail(db, user.email);
    expect(saved!.failedLoginAttempts).toBe(1);

    const ok = await loginViaUi(page, user.email, QA_PASSWORD);
    expect(ok.status()).toBe(200);
    await expect(page).toHaveURL(/\/dashboard$/);
    const token = await storedToken(page);
    expect(token).toBeTruthy();
    saved = await userByEmail(db, user.email);
    expect(saved!.failedLoginAttempts, 'success resets the failure counter').toBe(0);
    expect(saved!.lastLogin).toBeInstanceOf(Date);
    const sid = sessionIdOf(token!);
    const session = await db.collection('authsessions').findOne({ sessionId: sid });
    expect(session?.status).toBe('active');
    expect(String(session?.userId)).toBe(String(saved!._id));
    expect(await securityEvents(db, saved!._id)).toEqual(expect.arrayContaining(['login_failure', 'login_success']));

    await openProfileMenu(page);
    const out = page.waitForResponse(isApi('/auth/logout', 'POST'));
    await page.getByRole('button', { name: 'Logout' }).click();
    expect((await out).status()).toBe(200);
    await expect(page).toHaveURL(/\/login$/);
    expect(await storedToken(page)).toBeNull();
    const revoked = await db.collection('authsessions').findOne({ sessionId: sid });
    expect(revoked?.status).toBe('revoked');
    expect(revoked?.revokedReason).toBe('logout');
    expect((await api.call('GET', '/auth/me', { token: token! })).status, 'the logged-out token is refused').toBe(401);

    // Protected pages now send the visitor to sign in.
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('[TC-E2E-AUTH-011] Five wrong passwords lock the account: even the right password is refused with the same generic message', async ({ page, api, db }) => {
    const user = await api.registerVerified('lockout');
    for (let i = 0; i < 5; i += 1) {
      await expectLoginRefused(page, user.email, `Wrong#Password${i}`, 'Invalid credentials');
    }
    const saved = await userByEmail(db, user.email);
    expect(saved!.failedLoginAttempts).toBe(5);
    expect(saved!.loginLockedUntil.getTime()).toBeGreaterThan(Date.now() + 10 * 60 * 1000);
    await expectLoginRefused(page, user.email, QA_PASSWORD, 'Invalid credentials');
    expect(await securityEvents(db, saved!._id)).toContain('account_temporarily_locked');
    // Only the registration session exists: no session was issued while the account was locked.
    expect((await sessionsOf(db, saved!._id)).length).toBe(1);
  });

  test('[TC-E2E-AUTH-012] Sign out of all devices revokes every session: the other device is sent to sign in with the session-expired notice', async ({ page, browser, api, db, baseURL }) => {
    const user = await api.registerVerified('logoutall');
    const other = await secondDevice(browser, baseURL!);
    try {
      expect((await loginViaUi(other.page, user.email, QA_PASSWORD)).status()).toBe(200);
      await expect(other.page).toHaveURL(/\/dashboard$/);
      expect((await loginViaUi(page, user.email, QA_PASSWORD)).status()).toBe(200);
      const otherToken = await storedToken(other.page);

      await page.goto('/settings');
      const all = page.waitForResponse(isApi('/auth/logout-all', 'POST'));
      await page.getByRole('button', { name: 'Sign out of all devices' }).click();
      expect((await all).status()).toBe(200);
      await expect(page).toHaveURL(/\/login$/);
      expect(await storedToken(page)).toBeNull();

      const saved = await userByEmail(db, user.email);
      const sessions = await sessionsOf(db, saved!._id);
      expect(sessions.length).toBe(3); // registration + two logins
      expect(sessions.every((s) => s.status === 'revoked')).toBe(true);
      expect(sessions.filter((s) => s.revokedReason === 'logout_all').length).toBe(3);
      expect(saved!.tokensInvalidBefore).toBeInstanceOf(Date);
      expect(await securityEvents(db, saved!._id)).toContain('logout_all');

      // The other device's next screen is refused by the server and lands on sign in with the right notice.
      expect((await api.call('GET', '/auth/me', { token: otherToken! })).status).toBe(401);
      await other.page.goto('/history');
      await expect(other.page).toHaveURL(/\/login$/);
      await expect(other.page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);
      expect(await storedToken(other.page)).toBeNull();
      expect(other.blocked).toEqual([]);
    } finally {
      await other.context.close();
    }
  });

  test('[TC-E2E-AUTH-013] Password reset by emailed link: generic response, single-use token, sessions revoked, old password refused and the new one works', async ({ page, browser, api, mail, db, baseURL }) => {
    const user = await api.registerVerified('reset');
    const other = await secondDevice(browser, baseURL!);
    try {
      expect((await loginViaUi(other.page, user.email, QA_PASSWORD)).status()).toBe(200);

      // An unknown address gets the same answer and no email.
      const ghost = qaEmail('ghost');
      await page.goto('/forgot-password');
      await page.getByLabel('Email Address').fill(ghost);
      await page.getByRole('button', { name: 'Send Reset Instructions' }).click();
      await expect(page.getByRole('status')).toHaveText('If an account exists for this email, password reset instructions have been sent.');
      expect(await mail.list(ghost)).toEqual([]);

      const since = new Date().toISOString();
      await page.goto('/login');
      await page.getByRole('link', { name: 'Forgot password?' }).click();
      await expect(page).toHaveURL(/\/forgot-password$/);
      await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible(); // react-router 7: the URL changes before the new screen renders
      await page.getByLabel('Email Address').fill(user.email);
      const forgot = page.waitForResponse(isApi('/auth/forgot-password', 'POST'));
      await page.getByRole('button', { name: 'Send Reset Instructions' }).click();
      expect((await forgot).status()).toBe(200);
      await expect(page.getByRole('status')).toHaveText('If an account exists for this email, password reset instructions have been sent.');
      const message = await mail.waitFor(user.email, /reset/i, { since });
      const link = mail.linkIn(message, '/reset-password/');
      const rawToken = link.split('/reset-password/')[1];
      let saved = await userByEmail(db, user.email);
      expect(saved!.resetPasswordToken, 'only a hash of the reset token is stored').toMatch(/^[a-f0-9]{64}$/);
      expect(saved!.resetPasswordToken).not.toBe(rawToken);
      expect(saved!.resetPasswordExpire.getTime()).toBeGreaterThan(Date.now());

      await page.goto(link);
      await page.getByLabel('New Password', { exact: true }).fill(NEW_PASSWORD);
      await page.getByLabel('Confirm New Password').fill(`${NEW_PASSWORD}x`);
      await page.getByRole('button', { name: 'Reset Password' }).click();
      await expect(page.getByRole('alert')).toHaveText('Passwords do not match');

      await page.getByLabel('Confirm New Password').fill(NEW_PASSWORD);
      const reset = page.waitForResponse(isApi(/\/auth\/reset-password\//, 'PUT'));
      await page.getByRole('button', { name: 'Reset Password' }).click();
      expect((await reset).status()).toBe(200);
      await expect(page.getByRole('status')).toContainText('Your password has been reset successfully');
      await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });

      saved = await userByEmail(db, user.email);
      expect(saved!.resetPasswordToken, 'reset token consumed').toBeUndefined();
      expect(saved!.tokensInvalidBefore).toBeInstanceOf(Date);
      const sessions = await sessionsOf(db, saved!._id);
      expect(sessions.every((s) => s.status === 'revoked')).toBe(true);
      expect(sessions.some((s) => s.revokedReason === 'password_reset')).toBe(true);
      expect(await securityEvents(db, saved!._id)).toContain('password_reset');

      // The device that was signed in before the reset is signed out.
      await other.page.goto('/history');
      await expect(other.page).toHaveURL(/\/login$/);
      await expect(other.page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);

      await expectLoginRefused(page, user.email, QA_PASSWORD, 'Invalid credentials');
      expect((await loginViaUi(page, user.email, NEW_PASSWORD)).status()).toBe(200);
      await expect(page).toHaveURL(/\/dashboard$/);

      // The emailed link cannot be used a second time.
      const reuse = await secondDevice(browser, baseURL!);
      try {
        await reuse.page.goto(link);
        await reuse.page.getByLabel('New Password', { exact: true }).fill('QaE2E#Hijack2027!');
        await reuse.page.getByLabel('Confirm New Password').fill('QaE2E#Hijack2027!');
        const again = reuse.page.waitForResponse(isApi(/\/auth\/reset-password\//, 'PUT'));
        await reuse.page.getByRole('button', { name: 'Reset Password' }).click();
        expect((await again).status()).toBe(400);
        await expect(reuse.page.getByRole('alert')).toHaveText('Invalid or expired reset token');
      } finally {
        await reuse.context.close();
      }
      expect((await api.call('POST', '/auth/login', { data: { email: user.email, password: NEW_PASSWORD } })).status, 'the new password still works').toBe(200);
    } finally {
      await other.context.close();
    }
  });

  test('[TC-E2E-P0-03] Session expiry, a revoked session and a deactivated account each land on sign in with the right notice (login rate limit: API suite)', async ({ page, browser, api, db, baseURL }) => {
    test.info().annotations.push({
      type: 'coverage',
      description: 'Login rate limiting is covered by backend/test/api/auth/rateLimit.api.test.ts; the E2E backend runs the accepted test-only limiter passthrough.',
    });
    const user = await api.registerVerified('p003');
    const saved = await userByEmail(db, user.email);

    // 1. Expired token in storage.
    const expired = mintExpiredToken(String(saved!._id), sessionIdOf(user.token));
    const expiredDevice = await secondDevice(browser, baseURL!);
    try {
      await signIn(expiredDevice.page, expired);
      await expiredDevice.page.goto('/dashboard');
      await expect(expiredDevice.page).toHaveURL(/\/login$/);
      await expect(expiredDevice.page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);
      expect(await storedToken(expiredDevice.page)).toBeNull();
    } finally {
      await expiredDevice.context.close();
    }

    // 2. Revoked session: the user signs this session out from elsewhere (same session id revoked on the server).
    const live = await api.login(user.email);
    await signIn(page, live);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
    await api.call('POST', '/auth/logout', { token: live, expected: 200 });
    expect((await db.collection('authsessions').findOne({ sessionId: sessionIdOf(live) }))?.status).toBe('revoked');
    await page.goto('/history');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);

    // 3. Deactivated account: existing session refused with the deactivation notice, and login refused.
    const third = await secondDevice(browser, baseURL!);
    try {
      expect((await loginViaUi(third.page, user.email, QA_PASSWORD)).status()).toBe(200);
      // A Super Admin deactivates the account (admin API; the admin console path is TC-E2E-AUTH-015).
      const adminEmail = qaEmail('p003admin');
      await seed.superAdmin(adminEmail);
      const adminToken = await api.login(adminEmail);
      await api.call('PUT', `/admin/users/${saved!._id}`, { token: adminToken, data: { isActive: false }, expected: 200 });
      expect((await userByEmail(db, user.email))!.isActive).toBe(false);
      await third.page.goto('/history');
      await expect(third.page).toHaveURL(/\/login$/);
      await expect(third.page.getByRole('status')).toHaveText(DEACTIVATED_NOTICE);
      await expectLoginRefused(third.page, user.email, QA_PASSWORD, 'Your account has been deactivated');
    } finally {
      await third.context.close();
    }
  });

  test('[TC-E2E-AUTH-014] A tampered token or a session past its server-side lifetime is refused; the lapsed session is marked expired', async ({ page, browser, api, db, baseURL }) => {
    const user = await api.registerVerified('lapsed');
    await signIn(page, `${user.token.slice(0, -4)}AAAA`);
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);

    const device = await secondDevice(browser, baseURL!);
    try {
      expect((await loginViaUi(device.page, user.email, QA_PASSWORD)).status()).toBe(200);
      const token = await storedToken(device.page);
      const sid = sessionIdOf(token!);
      // Seven-day session lifetime elapses (moved into the past on the session record instead of waiting).
      await db.collection('authsessions').updateOne({ sessionId: sid }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
      await device.page.goto('/history');
      await expect(device.page).toHaveURL(/\/login$/);
      await expect(device.page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);
      expect((await db.collection('authsessions').findOne({ sessionId: sid }))?.status).toBe('expired');
    } finally {
      await device.context.close();
    }
  });

  test('[TC-E2E-AUTH-015] Super Admin deactivates a user in the admin console: the open session is refused, login is refused, and reactivation restores login', async ({ page, browser, api, db, baseURL }) => {
    const user = await api.registerVerified('deact');
    const adminEmail = qaEmail('e1admin');
    await seed.superAdmin(adminEmail);
    expect((await loginViaUi(page, user.email, QA_PASSWORD)).status()).toBe(200);

    const admin = await secondDevice(browser, baseURL!);
    try {
      expect((await loginViaUi(admin.page, adminEmail, QA_PASSWORD)).status()).toBe(200);
      await admin.page.goto('/admin');
      await admin.page.getByRole('tab', { name: 'Users' }).click();
      await admin.page.getByLabel('Search users').fill(user.email);
      const row = admin.page.getByRole('row').filter({ hasText: user.email });
      await expect(row).toHaveCount(1);
      await expect(row.getByText('Active', { exact: true })).toBeVisible();
      const put = admin.page.waitForResponse(isApi(/\/admin\/users\/[a-f0-9]{24}$/, 'PUT'));
      await row.getByRole('button', { name: 'Deactivate' }).click();
      expect((await put).status()).toBe(200);
      await expect(row.getByText('Inactive', { exact: true })).toBeVisible();
      expect((await userByEmail(db, user.email))!.isActive).toBe(false);

      await page.goto('/history');
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('status')).toHaveText(DEACTIVATED_NOTICE);
      await expectLoginRefused(page, user.email, QA_PASSWORD, 'Your account has been deactivated');

      const reactivate = admin.page.waitForResponse(isApi(/\/admin\/users\/[a-f0-9]{24}$/, 'PUT'));
      await row.getByRole('button', { name: 'Activate' }).click();
      expect((await reactivate).status()).toBe(200);
      await expect(row.getByText('Active', { exact: true })).toBeVisible();
      expect((await userByEmail(db, user.email))!.isActive).toBe(true);
      expect(admin.blocked).toEqual([]);
    } finally {
      await admin.context.close();
    }
    expect((await loginViaUi(page, user.email, QA_PASSWORD)).status()).toBe(200);
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('[TC-E2E-AUTH-017] An expired password-reset link is refused and changes nothing; a fresh request issues a new working link', async ({ page, api, mail, db }) => {
    const user = await api.registerVerified('resetexp');
    const since = new Date().toISOString();
    await page.goto('/forgot-password');
    await page.getByLabel('Email Address').fill(user.email);
    await page.getByRole('button', { name: 'Send Reset Instructions' }).click();
    await expect(page.getByRole('status')).toHaveText('If an account exists for this email, password reset instructions have been sent.');
    const link = mail.linkIn(await mail.waitFor(user.email, /reset/i, { since }), '/reset-password/');
    const before = await userByEmail(db, user.email);

    // The reset window elapses (expiry moved into the past on the server record instead of waiting).
    await db.collection('users').updateOne({ _id: before!._id }, { $set: { resetPasswordExpire: new Date(Date.now() - 1000) } });
    await page.goto(link);
    await page.getByLabel('New Password', { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel('Confirm New Password').fill(NEW_PASSWORD);
    const refused = page.waitForResponse(isApi(/\/auth\/reset-password\//, 'PUT'));
    await page.getByRole('button', { name: 'Reset Password' }).click();
    expect((await refused).status()).toBe(400);
    await expect(page.getByRole('alert')).toHaveText('Invalid or expired reset token');
    const after = await userByEmail(db, user.email);
    expect(after!.password, 'password unchanged').toBe(before!.password);
    expect(await securityEvents(db, after!._id)).not.toContain('password_reset');
    expect((await loginViaUi(page, user.email, QA_PASSWORD)).status(), 'the old password still works').toBe(200);
    await expect(page).toHaveURL(/\/dashboard$/);

    // A new request replaces the token and its link works.
    await openProfileMenu(page);
    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page).toHaveURL(/\/login$/);
    const again = new Date().toISOString();
    await page.getByRole('link', { name: 'Forgot password?' }).click();
    await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible(); // react-router 7: the URL changes before the new screen renders
    await page.getByLabel('Email Address').fill(user.email);
    await page.getByRole('button', { name: 'Send Reset Instructions' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    const fresh = mail.linkIn(await mail.waitFor(user.email, /reset/i, { since: again }), '/reset-password/');
    expect(fresh).not.toBe(link);
    await page.goto(fresh);
    await page.getByLabel('New Password', { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel('Confirm New Password').fill(NEW_PASSWORD);
    const ok = page.waitForResponse(isApi(/\/auth\/reset-password\//, 'PUT'));
    await page.getByRole('button', { name: 'Reset Password' }).click();
    expect((await ok).status()).toBe(200);
    expect((await userByEmail(db, user.email))!.password).not.toBe(before!.password);
    expect((await api.call('POST', '/auth/login', { data: { email: user.email, password: NEW_PASSWORD } })).status).toBe(200);
  });

  test('[TC-E2E-AUTH-016] QA-BL-300: a browser session opened before an admin deactivation stays signed out after the account is reactivated', async ({ page, api, db }) => {
    const user = await api.registerVerified('deactsess');
    const adminEmail = qaEmail('e1admin2');
    await seed.superAdmin(adminEmail);
    const adminToken = await api.login(adminEmail);
    expect((await loginViaUi(page, user.email, QA_PASSWORD)).status()).toBe(200);
    const staleToken = await storedToken(page);
    const saved = await userByEmail(db, user.email);

    // The admin deactivates the account (e.g. suspected compromise) and the next request is refused...
    await api.call('PUT', `/admin/users/${saved!._id}`, { token: adminToken, data: { isActive: false }, expected: 200 });
    expect((await api.call('GET', '/auth/me', { token: staleToken! })).status).toBe(401);
    // ...then reactivates it before the browser makes another request.
    await api.call('PUT', `/admin/users/${saved!._id}`, { token: adminToken, data: { isActive: true }, expected: 200 });

    // AuthSessionService documents account deactivation as a session-revocation trigger, so the session opened
    // before the deactivation must not come back to life: the user must sign in again.
    expect((await db.collection('authsessions').findOne({ sessionId: sessionIdOf(staleToken!) }))?.status).toBe('revoked');
    await page.goto('/history');
    await expect(page).toHaveURL(/\/login$/);
  });
});
