/**
 * QA Phase 5, workstream E3: Super Admin operations, full stack.
 *
 * Organization provisioning with owner activation and a recruiter invitation (P0-04), the QA-5 audited credit
 * adjustment dialogs (personal: Users tab; organization: Organizations > Manage), enterprise contracts and
 * manual payments, suspend/reactivate, and the email-delivery console. Every step goes through the admin UI
 * against the real backend; the saved organizations, memberships, ledgers, balances and audit rows are checked
 * in this run's QA database. User deactivation/reactivation is covered by E1 (TC-E2E-AUTH-015) and not repeated.
 */
import { test, expect, signIn, qaEmail, QA_PASSWORD, mailbox, type Account } from '../support/e2e';
import { secondDevice } from '../support/auth';
import { adjustmentAudits, createOrganization, inviteTokenOf, isApi, oid, orgCredits, superAdmin, userCredits } from '../support/billing';

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10); // Asia/Kolkata calendar date

async function openOrganization(page: import('@playwright/test').Page, name: string) {
  await page.goto('/admin/organizations');
  await page.getByRole('textbox', { name: 'Search organizations by name' }).fill(name);
  const row = page.getByRole('region', { name: 'Organizations' }).getByRole('row').filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Manage' }).click();
  const panel = page.getByRole('region', { name: 'Organization management' });
  await expect(panel.getByRole('heading', { name })).toBeVisible();
  await expect(panel.getByText('Loading details...')).toHaveCount(0);
  return panel;
}

test.describe('Super Admin operations (E3)', () => {
  test('[TC-E2E-P0-04] Super Admin provisions a company, the owner activates by the emailed invitation, invites a recruiter, and the recruiter accepts', async ({ page, api, db, browser, baseURL }) => {
    const admin = await superAdmin(api);
    const orgName = `Meridian Talent Labs ${Date.now().toString(36)}`;
    const ownerEmail = qaEmail('p004owner');
    await signIn(page, admin.token);
    await page.goto('/admin/organizations');
    await page.getByRole('button', { name: 'New Organization' }).click();
    await page.getByLabel('Organization Name').fill(orgName);
    await page.getByLabel('Type', { exact: true }).selectOption('company');
    await page.getByLabel('Owner Email').fill(ownerEmail);
    await page.getByLabel('Owner Name (new accounts only)').fill('Nisha Agarwal');
    const created = page.waitForResponse(isApi('/admin/organizations', 'POST'));
    await page.getByRole('button', { name: 'Create Organization' }).click();
    expect((await created).status()).toBe(201);
    await expect(page.getByRole('region', { name: 'Organizations' }).getByRole('row').filter({ hasText: orgName })).toContainText('Nisha Agarwal');

    const org = await db.collection('organizations').findOne({ name: orgName });
    expect(org).toMatchObject({ type: 'company', status: 'active' });
    const pendingOwner = await db.collection('users').findOne({ email: ownerEmail });
    expect(pendingOwner).toMatchObject({ name: 'Nisha Agarwal', pendingPasswordActivation: true, isVerified: false });
    expect(String(org!.ownerUserId)).toBe(String(pendingOwner!._id));
    const audits = await db.collection('organization_provisioning_audits').find({ organizationId: org!._id }).toArray();
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['organization_created', 'owner_invitation_created']));
    expect(audits.every((a) => String(a.actorUserId) === admin.id)).toBe(true);

    // The owner opens the emailed invitation in their own browser and sets a password.
    const invite = await mailbox.waitFor(ownerEmail, /invited to join/i);
    expect(invite.subject).toContain(orgName);
    const ownerLink = mailbox.linkIn(invite, '/accept-invite/');
    const owner = await secondDevice(browser, baseURL!);
    await owner.page.goto(ownerLink);
    await expect(owner.page.getByRole('heading', { name: "You've been invited" })).toBeVisible();
    await owner.page.getByPlaceholder('New password', { exact: true }).fill(QA_PASSWORD);
    await owner.page.getByPlaceholder('Confirm password').fill(QA_PASSWORD);
    const activated = owner.page.waitForResponse(isApi(/\/organization-invitations\/[^/]+\/activate$/, 'POST'));
    await owner.page.getByRole('button', { name: 'Set Password & Activate' }).click();
    expect((await activated).status()).toBe(200);
    await expect(owner.page).toHaveURL(new RegExp(`/organizations/${org!._id}/dashboard$`));
    const activeOwner = await db.collection('users').findOne({ email: ownerEmail });
    expect(activeOwner).toMatchObject({ pendingPasswordActivation: false, isVerified: true });
    const ownerMembership = await db.collection('organization_members').findOne({ organizationId: org!._id, userId: activeOwner!._id });
    expect(ownerMembership).toMatchObject({ role: 'owner', status: 'active' });
    const ownerInvitation = await db.collection('organization_invitations').findOne({ tokenHash: { $exists: true }, organizationId: org!._id, role: 'owner' });
    expect(ownerInvitation?.status).toBe('accepted');
    // The link is single use.
    const replay = await api.call('POST', `/organization-invitations/${inviteTokenOf(ownerLink)}/activate`, { data: { password: 'AnotherPass#2026' } });
    expect(replay.status).toBeGreaterThanOrEqual(400);

    // The owner invites a recruiter from the Recruiters page.
    const recruiterEmail = qaEmail('p004recruiter');
    await owner.page.goto(`/organizations/${org!._id}/employer/recruiters`);
    await owner.page.getByRole('button', { name: 'Invite Recruiter' }).click();
    await owner.page.getByLabel('Name (optional)').fill('Karan Malhotra');
    await owner.page.getByLabel('Email').fill(recruiterEmail);
    const invited = owner.page.waitForResponse(isApi(`/organizations/${org!._id}/recruiters/invite`, 'POST'));
    await owner.page.getByRole('button', { name: 'Send Invite' }).click();
    expect([200, 201]).toContain((await invited).status());
    await expect(owner.page.getByText(recruiterEmail)).toBeVisible();

    // The recruiter accepts through the emailed link in a third browser.
    const recruiterMail = await mailbox.waitFor(recruiterEmail, /invited to join/i);
    const recruiter = await secondDevice(browser, baseURL!);
    await recruiter.page.goto(mailbox.linkIn(recruiterMail, '/accept-invite/'));
    await recruiter.page.getByPlaceholder('New password', { exact: true }).fill(QA_PASSWORD);
    await recruiter.page.getByPlaceholder('Confirm password').fill(QA_PASSWORD);
    await recruiter.page.getByRole('button', { name: 'Set Password & Activate' }).click();
    await expect(recruiter.page).toHaveURL(new RegExp(`/organizations/${org!._id}/dashboard$`));
    const recruiterUser = await db.collection('users').findOne({ email: recruiterEmail });
    const recruiterMembership = await db.collection('organization_members').findOne({ organizationId: org!._id, userId: recruiterUser!._id });
    expect(recruiterMembership).toMatchObject({ role: 'recruiter', status: 'active' });
    expect(await db.collection('organization_members').countDocuments({ organizationId: org!._id, status: 'active' })).toBe(2);

    // The owner sees the recruiter as a member; nobody else was added.
    await owner.page.reload();
    await expect(owner.page.getByRole('region', { name: 'Scrollable content' })).toContainText(recruiterEmail);
    expect(owner.blocked).toEqual([]);
    expect(recruiter.blocked).toEqual([]);
    await owner.context.close();
    await recruiter.context.close();
  });

  test('[TC-E2E-ADM-001] Personal credit adjustment in the Users tab: validation, confirmation, a lost response retried once, balance shown = DB, one audit row naming the admin', async ({ page, api, db }) => {
    const admin = await superAdmin(api, 'Priya Raman (Platform Admin)');
    const user = await api.registerVerified('adm001', { name: 'Deepak Choudhary' });
    await signIn(page, admin.token);
    await page.goto('/admin');
    await page.getByRole('tab', { name: 'Users' }).click();
    await page.getByRole('textbox', { name: 'Search users' }).fill(user.email);
    await expect(page.getByRole('region', { name: 'Users' }).getByRole('row')).toHaveCount(2);
    await page.getByRole('button', { name: `Adjust credits for ${user.name}` }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Adjust interview credits' })).toBeVisible();
    await expect(dialog.getByTestId('current-balance')).toHaveText('1 credit');

    // Client validation mirrors the API rules: no request is sent for an invalid adjustment.
    let adjustRequests = 0;
    page.on('request', (r) => {
      if (r.url().endsWith(`/admin/users/${user.id}/credits/adjust`)) adjustRequests += 1;
    });
    await dialog.getByLabel('Amount').fill('0');
    await dialog.getByLabel('Reason').fill('ok');
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    await expect(dialog.getByText('Amount must not be zero.')).toBeVisible();
    await dialog.getByLabel('Amount').fill('-2');
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    await expect(dialog.getByText('The user has 1 credit; a removal cannot take the balance below zero.')).toBeVisible();
    await dialog.getByLabel('Amount').fill('3');
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    await expect(dialog.getByText('Reason must be at least 5 characters.')).toBeVisible();
    expect(adjustRequests).toBe(0);

    const reason = 'Goodwill credit after an interrupted session (ticket QA-5512)';
    await dialog.getByLabel('Reason').fill(reason);
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm.getByRole('heading', { name: 'Confirm credit adjustment' })).toBeVisible();
    await expect(confirm).toContainText('Add 3 credits (+3)');
    await expect(confirm).toContainText('Balance after4 credits');

    // The server applies the adjustment but the browser loses the response (connection reset): the admin retries.
    const served: number[] = [];
    await page.route(`**/admin/users/${user.id}/credits/adjust`, async (route) => {
      const response = await route.fetch();
      served.push(response.status());
      await route.abort('connectionreset');
    }, { times: 1 });
    await confirm.getByRole('button', { name: 'Confirm adjustment' }).click();
    await expect(confirm.getByRole('alert')).toContainText('a retry is applied at most once');
    expect(served).toEqual([200]);
    const retried = page.waitForResponse(isApi(`/admin/users/${user.id}/credits/adjust`, 'POST'));
    await confirm.getByRole('button', { name: 'Retry adjustment' }).click();
    expect((await retried).status()).toBe(200);
    const done = page.getByRole('dialog');
    await expect(done.getByRole('heading', { name: 'Credits adjusted' })).toBeVisible();
    await expect(done.getByRole('status')).toHaveText(`+3 applied to ${user.name}. New balance: 4 credits.`);

    const credits = await userCredits(db, user.id);
    expect(credits.balance, 'balance shown = balance saved').toBe(4);
    const adjustments = credits.ledger.filter((l) => l.type === 'ADMIN_ADJUSTMENT');
    expect(adjustments.map((l) => [l.amount, l.balanceAfter])).toEqual([[3, 4]]);
    const audits = await adjustmentAudits(db, { action: 'user_credit_adjustment', userId: oid(user.id) });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ creditChange: 3, balanceBefore: 1, balanceAfter: 4, reason, status: 'completed' });
    expect(String(audits[0].actorUserId)).toBe(admin.id);

    // The history in the dialog names the acting admin.
    const history = done.getByRole('region', { name: `Credit history for ${user.name}` });
    await expect(history.getByRole('row').filter({ hasText: reason })).toContainText(`${admin.name} (${admin.email})`);

    // The user sees the new balance on their account.
    await page.evaluate((t) => localStorage.setItem('authToken', t), user.token);
    await page.goto('/account/credits');
    await expect(page.getByRole('row').filter({ hasText: reason })).toContainText('+3');
  });

  test('[TC-E2E-ADM-002] Organization credit adjustment in Manage: confirmed, audited and isolated to that organization; an archived organization is read-only and refused', async ({ page, api, db }) => {
    const admin = await superAdmin(api);
    const owner = await api.registerVerified('adm002', { name: 'Sunita Rao' });
    const orgName = `Greenfield Skills Institute ${Date.now().toString(36)}`;
    const orgId = await createOrganization(api, owner, 'institute', orgName);
    const neighbour = await api.registerVerified('adm002b', { name: 'Harish Kumar' });
    const neighbourId = await createOrganization(api, neighbour, 'institute', `Riverbank Academy ${Date.now().toString(36)}`);

    await signIn(page, admin.token);
    const panel = await openOrganization(page, orgName);
    await panel.getByRole('button', { name: `Adjust credits for ${orgName}` }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(`Organization: ${orgName}`)).toBeVisible();
    await expect(dialog.getByTestId('current-balance')).toHaveText('0 credits');
    await dialog.getByLabel('Amount').fill('-1');
    await dialog.getByLabel('Reason').fill('Remove unused trial credits');
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    await expect(dialog.getByText('The organization has 0 credits; a removal cannot take the balance below zero.')).toBeVisible();

    const reason = 'Pilot programme allowance approved by sales (deal QA-8821)';
    await dialog.getByLabel('Amount').fill('25');
    await dialog.getByLabel('Reason').fill(reason);
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('Add 25 credits (+25)');
    const applied = page.waitForResponse(isApi(`/admin/organizations/${orgId}/interview-credits/adjust`, 'POST'));
    await confirm.getByRole('button', { name: 'Confirm adjustment' }).click();
    expect((await applied).status()).toBe(200);
    await expect(page.getByRole('dialog').getByRole('status')).toHaveText(`+25 applied to ${orgName}. New balance: 25 credits.`);
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: `Adjust credits for ${orgName}` })).toBeFocused();

    const credits = await orgCredits(db, orgId);
    expect(credits.balance).toBe(25);
    expect(credits.ledger.map((l) => [l.type, l.amount, l.balanceAfter])).toEqual([['ADMIN_ADJUSTMENT', 25, 25]]);
    const audits = await adjustmentAudits(db, { action: 'organization_credit_adjustment', organizationId: oid(orgId) });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ creditChange: 25, balanceAfter: 25, reason, status: 'completed' });
    expect(String(audits[0].actorUserId)).toBe(admin.id);
    // Tenant isolation: the other organization and the owner's personal balance are untouched.
    expect((await orgCredits(db, neighbourId)).ledger).toHaveLength(0);
    expect((await userCredits(db, owner.id)).balance).toBe(1);

    // The institute owner sees the new organization balance.
    await page.evaluate(([t, o]) => {
      localStorage.setItem('authToken', t);
      localStorage.setItem('activeOrganizationId', o);
    }, [owner.token, orgId] as const);
    await page.goto(`/organizations/${orgId}/institute/billing`);
    await expect(page.getByText('Interview Credit Balance', { exact: true }).locator('..')).toContainText('25');
    await expect(page.getByRole('region', { name: 'Credit transactions' })).toContainText(reason);

    // The owner archives the organization; the admin console then offers no adjustment and the API refuses one.
    await api.call('DELETE', `/organizations/${orgId}`, { token: owner.token, expected: 200 });
    await page.evaluate((t) => localStorage.setItem('authToken', t), admin.token);
    const archived = await openOrganization(page, orgName);
    await expect(archived.getByText('This organization is archived and read-only: its interview credits cannot be adjusted.')).toBeVisible();
    await expect(archived.getByRole('button', { name: `Adjust credits for ${orgName}` })).toHaveCount(0);
    const refused = await api.call('POST', `/admin/organizations/${orgId}/interview-credits/adjust`, {
      token: admin.token,
      data: { amount: 5, reason: 'Attempt on an archived organization', idempotencyKey: `qa-e3-archived-${Date.now()}` },
    });
    expect(refused.status).toBe(409);
    expect((await orgCredits(db, orgId)).balance).toBe(25);
    expect(await adjustmentAudits(db, { action: 'organization_credit_adjustment', organizationId: oid(orgId) })).toHaveLength(1);
  });

  test('[TC-QA5B-CRD-050] QA-BL-316: a suspended organization is adjusted through Manage with the suspended warning, the mandatory reason and the confirmation; the audit row records the status; the organization still cannot consume the credits', async ({ page, api, db }) => {
    const admin = await superAdmin(api);
    const owner = await api.registerVerified('crd050', { name: 'Meera Pillai' });
    const orgName = `Lakeside Polytechnic ${Date.now().toString(36)}`;
    const orgId = await createOrganization(api, owner, 'institute', orgName);
    await api.call('POST', `/admin/organizations/${orgId}/suspend`, { token: admin.token, data: { reason: 'Unpaid invoice review' }, expected: 200 });
    expect((await db.collection('organizations').findOne({ _id: oid(orgId) }))!.status).toBe('suspended');

    await signIn(page, admin.token);
    const panel = await openOrganization(page, orgName);
    await expect(panel.getByText('This organization is suspended: it cannot use interview credits until it is reactivated.', { exact: false })).toBeVisible();
    await panel.getByRole('button', { name: `Adjust credits for ${orgName}` }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('credit-suspended-warning')).toContainText('This organization is suspended. It cannot use interview credits until it is reactivated.');
    await expect(dialog.getByTestId('current-balance')).toHaveText('0 credits');
    await dialog.getByLabel('Amount').fill('10');
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    await expect(dialog.getByText('Enter a reason for this adjustment.')).toBeVisible();
    const reason = 'Credits restored after billing dispute (ticket QA-9031)';
    await dialog.getByLabel('Reason').fill(reason);
    await dialog.getByRole('button', { name: 'Review adjustment' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm.getByTestId('credit-suspended-warning')).toBeVisible();
    await expect(confirm).toContainText('Add 10 credits (+10)');
    const applied = page.waitForResponse(isApi(`/admin/organizations/${orgId}/interview-credits/adjust`, 'POST'));
    await confirm.getByRole('button', { name: 'Confirm adjustment' }).click();
    expect((await applied).status()).toBe(200);
    await expect(page.getByRole('dialog').getByRole('status')).toHaveText(`+10 applied to ${orgName}. New balance: 10 credits.`);

    const audits = await adjustmentAudits(db, { action: 'organization_credit_adjustment', organizationId: oid(orgId) });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ creditChange: 10, balanceAfter: 10, reason, status: 'completed', metadata: { organizationStatus: 'suspended' } });
    expect(String(audits[0].actorUserId)).toBe(admin.id);

    // Still read-only for the organization itself: a credit-consuming write is refused and the balance is unchanged.
    // (the credit-consuming assignment start; the organization middleware refuses it before any lookup or debit)
    const refused = await api.call('POST', `/organizations/${orgId}/interview-assignments/${orgId}/start`, { token: owner.token, data: {} });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe('Organization is suspended');
    expect((await orgCredits(db, orgId)).balance).toBe(10);
    expect((await orgCredits(db, orgId)).ledger.map((l) => l.type)).toEqual(['ADMIN_ADJUSTMENT']);
  });

  test('[TC-E2E-ADM-003] Enterprise contract: created as a draft, activated once (credits and plan granted), and a manual payment recorded against it', async ({ page, api, db }) => {
    const admin = await superAdmin(api);
    const owner = await api.registerVerified('adm003', { name: 'Gautam Bhatia' });
    const orgName = `Orbit Logistics ${Date.now().toString(36)}`;
    const orgId = await createOrganization(api, owner, 'company', orgName);
    await signIn(page, admin.token);
    const panel = await openOrganization(page, orgName);
    await expect(panel.getByText('No contracts yet.')).toBeVisible();

    await panel.getByRole('button', { name: 'New Contract' }).click();
    await panel.getByLabel('Start Date').fill(today());
    await panel.getByLabel('Billing Model').selectOption('annual');
    await panel.getByLabel('Plan Code (optional)').fill('COMPANY_PRO');
    await panel.getByLabel('Contract Value (₹, optional)').fill('250000');
    await panel.getByLabel('Credit Allowance (optional)').fill('500');
    await panel.getByLabel('Renewal Terms (optional)').fill('Renews annually unless cancelled 30 days before the end date');
    await panel.getByLabel('External Reference (optional)').fill('PO-2026-118');
    const created = page.waitForResponse(isApi(`/admin/organizations/${orgId}/contracts`, 'POST'));
    await panel.getByRole('button', { name: 'Create Contract (draft)' }).click();
    expect((await created).status()).toBe(201);
    const contracts = panel.getByRole('region', { name: 'Contracts' });
    const row = contracts.getByRole('row').nth(1);
    await expect(row).toContainText('draft');
    await expect(row).toContainText('₹250000.00');
    const draft = await db.collection('organization_contracts').findOne({ organizationId: oid(orgId) });
    expect(draft).toMatchObject({ status: 'draft', billingModel: 'annual', planCode: 'COMPANY_PRO', contractValueInrPaise: 25000000, creditAllowance: 500, externalReference: 'PO-2026-118' });
    expect((await orgCredits(db, orgId)).balance, 'a draft grants nothing').toBe(0);

    const activated = page.waitForResponse(isApi(`/admin/organizations/${orgId}/contracts/${draft!._id}/activate`, 'POST'));
    await row.getByRole('button', { name: 'Activate' }).click();
    expect((await activated).status()).toBe(200);
    await expect(row).toContainText('active');
    await expect(row.getByRole('button', { name: 'Activate' })).toHaveCount(0);
    const active = await db.collection('organization_contracts').findOne({ _id: draft!._id });
    expect(active!.status).toBe('active');
    const credits = await orgCredits(db, orgId);
    expect(credits.ledger.map((l) => [l.type, l.amount, l.idempotencyKey])).toEqual([['GRANT', 500, `contract-activate:${draft!._id}`]]);
    const subs = await db.collection('organization_subscriptions').find({ organizationId: oid(orgId), status: 'active' }).toArray();
    expect(subs.map((s) => [s.planCode, s.source])).toEqual([['COMPANY_PRO', 'contract']]);
    await expect(panel.getByText('Pro (active)')).toBeVisible();
    // Activating again is refused by the API (never a second grant).
    const again = await api.call('POST', `/admin/organizations/${orgId}/contracts/${draft!._id}/activate`, { token: admin.token });
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect((await orgCredits(db, orgId)).balance).toBe(500);

    // A bank transfer is recorded against the contract.
    await panel.getByRole('button', { name: 'Record Payment' }).first().click();
    await panel.getByLabel('Method').selectOption('bank_transfer');
    await panel.getByLabel('Amount (₹)').fill('125000');
    await panel.getByLabel('Payment Date').fill(today());
    await panel.getByLabel('Contract (optional)').selectOption(String(draft!._id));
    await panel.getByLabel('Reference Note (optional)').fill('NEFT UTR QAE2E0001');
    const recorded = page.waitForResponse(isApi(`/admin/organizations/${orgId}/manual-payments`, 'POST'));
    await panel.getByRole('button', { name: 'Record Payment' }).last().click();
    expect((await recorded).status()).toBe(201);
    await expect(panel.getByRole('region', { name: 'Manual payments' })).toContainText('NEFT UTR QAE2E0001');
    const payment = await db.collection('organization_manual_payments').findOne({ organizationId: oid(orgId) });
    expect(payment).toMatchObject({ method: 'bank_transfer', amountPaise: 12500000, referenceNote: 'NEFT UTR QAE2E0001' });
    expect(String(payment!.contractId)).toBe(String(draft!._id));

    // The company owner sees the contract-managed plan by name on their billing page.
    await page.evaluate(([t, o]) => {
      localStorage.setItem('authToken', t);
      localStorage.setItem('activeOrganizationId', o);
    }, [owner.token, orgId] as const);
    await page.goto(`/organizations/${orgId}/employer/billing`);
    await expect(page.getByText(`Contract Managed — ${active!.contractCode}`)).toBeVisible();
    await expect(page.getByText(/Plan: Pro/)).toBeVisible();
    await expect(page.getByText('COMPANY_PRO')).toHaveCount(0);
  });

  test('[TC-E2E-ADM-004] Suspend and reactivate: the owner sees a read-only organization and every write is refused 409; reactivation restores writes', async ({ page, api, db, browser, baseURL }) => {
    const admin = await superAdmin(api);
    const owner: Account = await api.registerVerified('adm004', { name: 'Pooja Desai' });
    const orgName = `Horizon Learning Hub ${Date.now().toString(36)}`;
    const orgId = await createOrganization(api, owner, 'institute', orgName);
    const write = () =>
      api.call('PATCH', `/organizations/${orgId}/billing/profile`, { token: owner.token, data: { billingAddress: `12 MG Road, Pune ${Date.now()}` } });
    expect((await write()).status).toBe(200);

    await signIn(page, admin.token);
    const panel = await openOrganization(page, orgName);
    page.once('dialog', (d) => d.accept());
    const suspended = page.waitForResponse(isApi(`/admin/organizations/${orgId}/suspend`, 'POST'));
    await panel.getByRole('button', { name: 'Suspend' }).click();
    expect((await suspended).status()).toBe(200);
    await expect(panel.getByText('suspended', { exact: true })).toBeVisible();
    expect((await db.collection('organizations').findOne({ _id: oid(orgId) }))!.status).toBe('suspended');

    // The owner: reads still work, the UI is read-only, and writes are refused centrally.
    const ownerDevice = await secondDevice(browser, baseURL!);
    await signIn(ownerDevice.page, owner.token, { activeOrganizationId: orgId });
    await ownerDevice.page.goto(`/organizations/${orgId}/institute/billing`);
    await expect(ownerDevice.page.getByText('This organization is suspended.', { exact: false })).toBeVisible();
    await expect(ownerDevice.page.getByRole('button', { name: 'Buy Credits' })).toHaveCount(0);
    const refused = await write();
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe('Organization is suspended');
    const checkout = await api.call('POST', `/organizations/${orgId}/billing/checkout/credits`, {
      token: owner.token,
      data: { planCode: 'STARTER', idempotencyKey: `qa-e3-suspended-${Date.now()}` },
    });
    expect(checkout.status).toBe(409);
    expect((await api.call('GET', `/organizations/${orgId}/interview-credits`, { token: owner.token })).status).toBe(200);

    // Reactivation restores the owner's write access.
    const reactivated = page.waitForResponse(isApi(`/admin/organizations/${orgId}/reactivate`, 'POST'));
    await panel.getByRole('button', { name: 'Reactivate' }).click();
    expect((await reactivated).status()).toBe(200);
    await expect(panel.getByText('active', { exact: true })).toBeVisible();
    expect((await write()).status).toBe(200);
    await ownerDevice.page.reload();
    await expect(ownerDevice.page.locator('#buy-credits').getByRole('button', { name: 'Buy Credits' }).first()).toBeVisible();
    await expect(ownerDevice.page.getByText('This organization is suspended.', { exact: false })).toHaveCount(0);

    const audits = await db.collection('organization_provisioning_audits').find({ organizationId: oid(orgId) }).sort({ createdAt: 1 }).toArray();
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['organization_suspended', 'organization_reactivated']));
    expect(audits.filter((a) => /suspended|reactivated/.test(a.action)).every((a) => String(a.actorUserId) === admin.id)).toBe(true);
    expect(ownerDevice.blocked).toEqual([]);
    await ownerDevice.context.close();
  });

  test('[TC-E2E-ADM-005] The Email console lists real deliveries with masked recipients only, filtered by template', async ({ page, api, db }) => {
    const admin = await superAdmin(api);
    const user = await api.registerVerified('adm005', { name: 'Aditi Kulkarni' });
    // The user's verification email was recorded as a delivery (full address stored server-side only).
    const mine = await db.collection('emaildeliveries').findOne({ recipient: user.email });
    expect(mine, 'delivery saved for the verification email').toBeTruthy();
    expect(['sent', 'delivered', 'queued']).toContain(mine!.status);
    const templateCode = String(mine!.templateCode);

    await signIn(page, admin.token);
    await page.goto('/admin');
    await page.getByRole('tab', { name: 'Email' }).click();
    const filtered = page.waitForResponse((r) => r.url().includes('/admin/email-deliveries') && r.url().includes(`templateCode=${templateCode}`));
    await page.getByRole('textbox', { name: 'Filter by template code' }).fill(templateCode);
    expect((await filtered).status()).toBe(200);
    const table = page.getByRole('region', { name: 'Email deliveries' });
    await expect(table.getByRole('row').nth(1)).toContainText(templateCode);
    const rows = table.getByRole('row');
    const count = await rows.count();
    for (let i = 1; i < count; i++) await expect(rows.nth(i)).toContainText(templateCode);
    // Only masked recipients are shown: no full address of any user appears in the console.
    await expect(table).not.toContainText(user.email);
    await expect(table).not.toContainText(admin.email);
    expect(await db.collection('emaildeliveries').countDocuments({ templateCode })).toBeGreaterThan(0);
  });
});
