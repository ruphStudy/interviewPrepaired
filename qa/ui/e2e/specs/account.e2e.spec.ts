/**
 * QA Phase 5, workstream E1: account settings, privacy (consent, data export) and account deletion, full stack.
 *
 * Production frontend build -> real backend -> in-memory QA database. Background jobs (export generation,
 * deletion clean-up) run in the real backend's in-process job runner; the tests wait for their saved outcome.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { test, expect, QA_PASSWORD, signIn, ObjectId } from '../support/e2e';
import {
  SESSION_EXPIRED_NOTICE,
  acceptPolicies,
  expectLoginRefused,
  fillRegistration,
  isApi,
  loginViaUi,
  secondDevice,
  securityEvents,
  sessionsOf,
  storedToken,
  userByEmail,
} from '../support/auth';

const NEW_PASSWORD = 'QaE2E#Changed2027!';
const JOB_WAIT = { timeout: 75_000, intervals: [500, 1000, 2000] };

test.describe('Account settings, privacy and deletion (E1)', () => {
  test('[TC-E2E-ACCT-001] Change password in Settings: the current password is checked, then every session is revoked and only the new password works', async ({ page, api, db }) => {
    const user = await api.registerVerified('chpw');
    expect((await loginViaUi(page, user.email, QA_PASSWORD)).status()).toBe(200);
    const before = await db.collection('users').findOne({ email: user.email });

    await page.goto('/settings');
    await page.getByLabel('Current Password').first().fill('Not#MyPassword1');
    await page.getByLabel('New Password', { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel('Confirm New Password').fill(NEW_PASSWORD);
    const wrong = page.waitForResponse(isApi('/auth/password', 'PUT'));
    await page.getByRole('button', { name: 'Change Password' }).click();
    expect((await wrong).status()).toBe(401);
    await expect(page.getByText('Current password is incorrect')).toBeVisible();
    await expect(page, 'a wrong current password does not sign the user out').toHaveURL(/\/settings$/);
    expect(await storedToken(page)).toBeTruthy();
    expect((await userByEmail(db, user.email))!.password, 'password hash unchanged').toBe(before!.password);

    await page.getByLabel('Current Password').first().fill(QA_PASSWORD);
    await page.getByLabel('Confirm New Password').fill(`${NEW_PASSWORD}x`);
    await page.getByRole('button', { name: 'Change Password' }).click();
    await expect(page.getByText('New passwords do not match')).toBeVisible();

    await page.getByLabel('Confirm New Password').fill(NEW_PASSWORD);
    const ok = page.waitForResponse(isApi('/auth/password', 'PUT'));
    await page.getByRole('button', { name: 'Change Password' }).click();
    expect((await ok).status()).toBe(200);
    await expect(page.getByText('Password changed. Redirecting you to sign in...')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });

    const after = await userByEmail(db, user.email);
    expect(after!.password).not.toBe(before!.password);
    expect(after!.tokensInvalidBefore).toBeInstanceOf(Date);
    const sessions = await sessionsOf(db, after!._id);
    expect(sessions.every((s) => s.status === 'revoked')).toBe(true);
    expect(sessions.some((s) => s.revokedReason === 'password_changed')).toBe(true);
    expect(await securityEvents(db, after!._id)).toContain('password_changed');

    await expectLoginRefused(page, user.email, QA_PASSWORD, 'Invalid credentials');
    expect((await loginViaUi(page, user.email, NEW_PASSWORD)).status()).toBe(200);
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('[TC-E2E-ACCT-002] Profile and Settings show the saved account; the theme choice persists in this browser and is not written to the account', async ({ page, api, db }) => {
    const user = await api.registerVerified('profile', { name: 'Priya Natarajan' });
    await signIn(page, user.token, { theme: 'light' });
    await page.goto('/profile');
    await expect(page.getByRole('heading', { name: 'Priya Natarajan' })).toBeVisible();
    await expect(page.getByText(user.email).first()).toBeVisible();
    // Read-only until "Edit name" is chosen (QA-5C, QA-BL-390: the "Coming soon" label became a name-only edit).
    await expect(page.getByRole('button', { name: 'Edit name' })).toBeVisible();
    await expect(page.getByRole('button', { name: /save/i })).toHaveCount(0);

    await page.goto('/settings');
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await page.getByRole('button', { name: 'Switch to Dark' }).click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expect(page.getByRole('button', { name: 'Switch to Light' })).toBeVisible();
    const saved = await userByEmail(db, user.email);
    expect(saved!.preferences?.theme ?? 'light', 'theme is a browser preference, not saved on the account').not.toBe('dark');
  });

  test('[TC-E2E-ACCT-003] User edits their display name in the profile and the new name is saved', async ({ page, api, db }) => {
    // QA-5C (QA-BL-390, approved): name-only edit on the Profile page through the existing PUT /auth/profile.
    const user = await api.registerVerified('rename', { name: 'Kavya Raman' });
    await signIn(page, user.token);
    await page.goto('/profile');
    await expect(page.getByRole('heading', { name: 'Kavya Raman' })).toBeVisible();
    const before = await userByEmail(db, user.email);

    await page.getByRole('button', { name: 'Edit name' }).click();
    const field = page.getByLabel('Name', { exact: true });
    await expect(field).toHaveValue('Kavya Raman');
    await field.fill('   ');
    await page.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Please add a name' })).toBeVisible();
    expect((await userByEmail(db, user.email))!.name, 'an empty name is never sent').toBe('Kavya Raman');

    await field.fill('  Kavya Raman Iyer  ');
    const saved = page.waitForResponse(isApi('/auth/profile', 'PUT'));
    await page.getByRole('button', { name: 'Save name' }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole('status').filter({ hasText: 'Name updated.' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Kavya Raman Iyer', level: 2 })).toBeVisible();
    await expect(page.locator('header').getByText('Kavya Raman Iyer').first()).toBeVisible();

    const after = await userByEmail(db, user.email);
    expect(after!.name, 'trimmed name saved on the account').toBe('Kavya Raman Iyer');
    expect(after!.email, 'email unchanged').toBe(before!.email);
    expect(after!.isVerified, 'a name change never touches verification').toBe(true);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Kavya Raman Iyer', level: 2 })).toBeVisible();
  });

  test('[TC-E2E-ACCT-004] Data export: the request is saved, the job produces the file in storage, and the user downloads exactly their own data', async ({ page, api, db, stack }) => {
    const user = await api.registerVerified('export', { name: 'Arjun Kapoor' });
    await signIn(page, user.token);
    await page.goto('/settings');
    await expect(page.getByText('No export requests yet.')).toBeVisible();

    const requested = page.waitForResponse(isApi('/privacy/export', 'POST'));
    await page.getByRole('button', { name: 'Request Data Export' }).click();
    const res = await requested;
    expect(res.status()).toBe(202);
    const requestId = (await res.json()).data.id as string;
    const saved = await userByEmail(db, user.email);

    const row = await db.collection('privacy_export_requests').findOne({ userId: saved!._id });
    expect(String(row!._id)).toBe(requestId);
    expect(await db.collection('privacy_action_audits').countDocuments({ subjectUserId: saved!._id, action: 'export_requested' })).toBe(1);
    expect(await db.collection('operational_jobs').countDocuments({ jobType: 'PRIVACY_EXPORT_GENERATION', 'payload.exportRequestId': requestId })).toBe(1);

    await expect.poll(async () => (await db.collection('privacy_export_requests').findOne({ _id: row!._id }))?.status, JOB_WAIT).toBe('completed');
    const done = await db.collection('privacy_export_requests').findOne({ _id: row!._id });
    expect(done!.expiresAt.getTime()).toBeGreaterThan(Date.now());
    const stored = path.join(stack.storage, done!.objectKey);
    expect(fs.existsSync(stored), 'export file written to storage').toBe(true);
    expect(await db.collection('privacy_action_audits').countDocuments({ subjectUserId: saved!._id, action: 'export_completed' })).toBe(1);

    await page.reload();
    await expect(page.getByText(/Completed/i).first()).toBeVisible();
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download' }).click();
    const download = await downloadEvent;
    expect(download.suggestedFilename()).toBe(`privacy-export-${requestId}.json`);
    const file = await download.path();
    const bytes = fs.readFileSync(file!);
    expect(createHash('sha256').update(bytes).digest('hex'), 'downloaded bytes match the stored checksum').toBe(done!.checksumSha256);
    const bundle = JSON.parse(bytes.toString('utf8'));
    expect(bundle.account.email).toBe(user.email);
    expect(bundle.account.name).toBe('Arjun Kapoor');
    expect(bundle.privacy.consents).toHaveLength(2);
    expect(bundle.billing.subscription.planCode).toBe("FREE");
    const text = bytes.toString('utf8');
    expect(text).not.toContain(saved!.password);
    expect(text).not.toMatch(/"password"|resetPasswordToken|emailVerificationTokenHash/);
  });

  test('[TC-E2E-P0-10] User exports their data, then deletes their account: anonymised, sessions revoked, history removed, address suppressed, login refused', async ({ page, browser, api, db, mail, baseURL }) => {
    const user = await api.registerVerified('p010', { name: 'Neha Verma' });
    const saved = await userByEmail(db, user.email);
    // A practice interview exists in their history (set up through the real API with the user's own questions;
    // the AI-generated interview journey belongs to workstream E2).
    const started = await api.call('POST', '/interview/start', {
      token: user.token,
      data: {
        interviewMode: 'uploaded',
        questions: [{ questionText: 'Explain how closures work in JavaScript.' }, { questionText: 'How would you debounce a search input?' }],
      },
      expected: [200, 201],
    });
    expect(started.status).toBeLessThan(300);
    expect(await db.collection('interviews').countDocuments({ userId: saved!._id })).toBe(1);

    expect((await loginViaUi(page, user.email, QA_PASSWORD)).status()).toBe(200);
    const other = await secondDevice(browser, baseURL!);
    try {
      expect((await loginViaUi(other.page, user.email, QA_PASSWORD)).status()).toBe(200);

      // 1. Export first.
      await page.goto('/settings');
      const exp = page.waitForResponse(isApi('/privacy/export', 'POST'));
      await page.getByRole('button', { name: 'Request Data Export' }).click();
      expect((await exp).status()).toBe(202);
      await expect.poll(async () => (await db.collection('privacy_export_requests').findOne({ userId: saved!._id }))?.status, JOB_WAIT).toBe('completed');
      await page.reload();
      const dl = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download' }).click();
      const bundle = JSON.parse(fs.readFileSync((await (await dl).path())!, 'utf8'));
      expect(bundle.account.email).toBe(user.email);
      expect(bundle.interviews).toHaveLength(1);

      // 2. Delete: a wrong password is refused and nothing changes.
      await page.getByRole('button', { name: 'Delete My Account' }).click();
      await page.locator('#settings-delete-password').fill('Not#MyPassword1');
      await page.getByLabel('Type DELETE to confirm').fill('delete');
      await expect(page.getByRole('button', { name: 'Permanently Delete Account' }), 'confirmation is case-sensitive').toBeDisabled();
      await page.getByLabel('Type DELETE to confirm').fill('DELETE');
      const wrong = page.waitForResponse(isApi('/privacy/delete-account', 'POST'));
      await page.getByRole('button', { name: 'Permanently Delete Account' }).click();
      expect((await wrong).status()).toBe(401);
      await expect(page.getByText('Current password is incorrect')).toBeVisible();
      await expect(page).toHaveURL(/\/settings$/);
      expect((await userByEmail(db, user.email))!.isDeleted ?? false).toBe(false);

      // 3. Delete with the right password.
      await page.locator('#settings-delete-password').fill(QA_PASSWORD);
      const del = page.waitForResponse(isApi('/privacy/delete-account', 'POST'));
      await page.getByRole('button', { name: 'Permanently Delete Account' }).click();
      expect((await del).status()).toBe(202);
      await expect(page.getByText('Account deletion in progress. Signing you out...')).toBeVisible();
      await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
      expect(await storedToken(page)).toBeNull();

      const gone = await db.collection('users').findOne({ _id: saved!._id });
      expect(gone!.isDeleted).toBe(true);
      expect(gone!.isActive).toBe(false);
      expect(gone!.deletedAt).toBeInstanceOf(Date);
      expect(gone!.name).toBe('Deleted User');
      expect(gone!.email).not.toBe(user.email);
      expect(gone!.email).toMatch(/\.invalid$/);
      expect(await db.collection('users').countDocuments({ email: user.email }), 'original address released').toBe(0);
      const sessions = await sessionsOf(db, saved!._id);
      expect(sessions.length).toBeGreaterThanOrEqual(3);
      expect(sessions.every((s) => s.status === 'revoked')).toBe(true);
      expect(sessions.some((s) => s.revokedReason === 'account_deletion')).toBe(true);
      expect(await db.collection('privacy_action_audits').countDocuments({ subjectUserId: saved!._id, action: 'deletion_requested' })).toBe(1);

      // Background clean-up: interview history removed, original address suppressed, audit completed.
      await expect.poll(async () => (await db.collection('privacy_action_audits').findOne({ subjectUserId: saved!._id, action: 'deletion_requested' }))?.status, JOB_WAIT).toBe('completed');
      expect(await db.collection('interviews').countDocuments({ userId: saved!._id })).toBe(0);
      const suppression = await db.collection('emailsuppressions').findOne({ normalizedEmail: user.email });
      expect(suppression?.source).toBe('account_deletion');
      // Retained by policy: consent records and the export request history (financial/audit retention).
      expect(await db.collection('user_consents').countDocuments({ userId: saved!._id })).toBe(2);

      // 4. Every way back in is closed, without revealing that the account was deleted.
      await other.page.goto('/history');
      await expect(other.page).toHaveURL(/\/login$/);
      await expect(other.page.getByRole('status')).toHaveText(SESSION_EXPIRED_NOTICE);
      await expectLoginRefused(page, user.email, QA_PASSWORD, 'Invalid credentials');
      const since = new Date().toISOString();
      await page.goto('/forgot-password');
      await page.getByLabel('Email Address').fill(user.email);
      await page.getByRole('button', { name: 'Send Reset Instructions' }).click();
      await expect(page.getByRole('status')).toHaveText('If an account exists for this email, password reset instructions have been sent.');
      expect((await mail.list(user.email)).filter((m) => m.capturedAt >= since)).toEqual([]);

      // 5. The address can be used for a brand-new account, which does receive its verification email (QA-BL-058).
      await page.goto('/register');
      await fillRegistration(page, { name: 'Neha Verma', email: user.email, password: NEW_PASSWORD });
      await acceptPolicies(page);
      const reg = page.waitForResponse(isApi('/auth/register', 'POST'));
      await page.getByRole('button', { name: 'Create account' }).click();
      expect((await reg).status()).toBe(201);
      await mail.waitFor(user.email, /verify/i, { since });
      const fresh = await userByEmail(db, user.email);
      expect(String(fresh!._id)).not.toBe(String(saved!._id));
      expect(await db.collection('interviews').countDocuments({ userId: fresh!._id }), 'no history carried over').toBe(0);
      expect(other.blocked).toEqual([]);
    } finally {
      await other.context.close();
    }
  });

  test('[TC-E2E-ACCT-006] A second export while one is in progress is refused with a clear message; cancelling the delete flow changes nothing', async ({ page, api, db }) => {
    const user = await api.registerVerified('exportdup', { name: 'Sana Qureshi' });
    const saved = await userByEmail(db, user.email);
    await signIn(page, user.token);
    await page.goto('/settings');

    const first = page.waitForResponse(isApi('/privacy/export', 'POST'));
    await page.getByRole('button', { name: 'Request Data Export' }).click();
    expect((await first).status()).toBe(202);
    await expect(page.getByRole('button', { name: 'Request Data Export' })).toBeEnabled();
    // The in-process job runner picks the request up on its next poll (tens of seconds), so it is still open here.
    const open = (await db.collection('privacy_export_requests').findOne({ userId: saved!._id }))?.status;
    expect(['pending', 'processing'], 'first export still in progress').toContain(open);
    const second = page.waitForResponse(isApi('/privacy/export', 'POST'));
    await page.getByRole('button', { name: 'Request Data Export' }).click();
    expect((await second).status()).toBe(409);
    await expect(page.getByText('A data export is already in progress for your account')).toBeVisible();
    expect(await db.collection('privacy_export_requests').countDocuments({ userId: saved!._id }), 'one request saved').toBe(1);
    expect(await db.collection('privacy_action_audits').countDocuments({ subjectUserId: saved!._id, action: 'export_requested' })).toBe(1);

    // Delete flow: client-side confirmation, then Cancel.
    await page.getByRole('button', { name: 'Delete My Account' }).click();
    await page.getByLabel('Type DELETE to confirm').fill('DELETE');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Delete My Account' })).toBeVisible();
    const after = await userByEmail(db, user.email);
    expect(after!.isDeleted ?? false).toBe(false);
    expect(after!.isActive).toBe(true);
    expect(await db.collection('privacy_action_audits').countDocuments({ subjectUserId: saved!._id, action: 'deletion_requested' })).toBe(0);
    expect((await api.call('GET', '/auth/me', { token: user.token })).status, 'session still valid').toBe(200);
  });

  test('[TC-E2E-ACCT-005] QA-BL-301: deleting the account of an organization\'s only owner must not leave the organization owned solely by a deleted account', async ({ page, api, db }) => {
    const user = await api.registerVerified('orgowner', { name: 'Vikram Desai' });
    const org = await api.call('POST', '/organizations', {
      token: user.token,
      data: { name: `Desai Talent Partners ${Date.now().toString(36)}`, type: 'company' },
      expected: [200, 201],
    });
    const orgId = String(org.body.data.organization.id);
    const orgName = String(org.body.data.organization.name);
    const saved = await userByEmail(db, user.email);
    const created = await db.collection('organizations').findOne({ _id: new ObjectId(orgId) });
    expect(String(created?.ownerUserId), 'the user is the organization owner').toBe(String(saved!._id));

    await signIn(page, user.token);
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Delete My Account' }).click();
    await page.locator('#settings-delete-password').fill(QA_PASSWORD);
    await page.getByLabel('Type DELETE to confirm').fill('DELETE');
    const del = page.waitForResponse(isApi('/privacy/delete-account', 'POST'));
    await page.getByRole('button', { name: 'Permanently Delete Account' }).click();
    const status = (await del).status();

    // Either policy is acceptable (refuse deletion until ownership is transferred, or transfer/close the
    // organization); what must not happen is an active organization whose only owner is a deleted account.
    const account = await db.collection('users').findOne({ _id: saved!._id });
    const organization = await db.collection('organizations').findOne({ _id: new ObjectId(orgId) });
    const owner = await db.collection('users').findOne({ _id: organization!.ownerUserId });
    const activeOwnerMembers = await db.collection('organization_members').countDocuments({ organizationId: organization!._id, role: 'owner', status: 'active', userId: { $ne: saved!._id } });
    test.info().annotations.push({
      type: 'observed',
      description: `delete-account HTTP ${status}; account isDeleted=${account!.isDeleted}; organization status=${organization!.status}; owner isDeleted=${owner?.isDeleted}; other active owner members=${activeOwnerMembers}`,
    });
    const orphaned = account!.isDeleted === true && organization!.status === 'active' && owner?.isDeleted === true && activeOwnerMembers === 0;
    expect(orphaned, 'organization left active with only a deleted owner').toBe(false);

    // Approved policy (QA-5B): deletion is refused until ownership is transferred or the organization is archived,
    // and the Settings page says why, naming the organization.
    expect(status).toBe(409);
    expect(account!.isDeleted).not.toBe(true);
    await expect(page.getByText(/You are the only owner of 1 organization/)).toBeVisible();
    await expect(page.getByRole('list', { name: 'Organizations you own alone' })).toContainText(orgName);
    await expect(page).toHaveURL(/\/settings$/);
  });
});
