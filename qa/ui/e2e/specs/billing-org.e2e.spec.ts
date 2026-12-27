/**
 * QA Phase 5, workstream E3: organization (B2B) billing, full stack.
 *
 * The institute owner buys interview credits and the company owner buys a subscription through their
 * organization billing pages (real backend, Razorpay stood in at the provider boundary only); a non-owner
 * role sees no purchase action and the API refuses the checkout. Balances, ledgers, orders and subscriptions
 * are checked in this run's QA database.
 */
import { test, expect, signIn } from '../support/e2e';
import { addInvitedMember, createOrganization, deliverCaptured, isApi, oid, orgCredits, ordersOfOrg } from '../support/billing';

test.describe('Organization billing (E3)', () => {
  test('[TC-E2E-BILL-010] Institute owner buys a credit plan on the billing page: org balance, ledger and purchase history are saved once, by plan name', async ({ page, api, db, rzp }) => {
    const owner = await api.registerVerified('bill010', { name: 'Dr. Lakshmi Narayan' });
    const orgId = await createOrganization(api, owner, 'institute', `Sunrise Coaching Academy ${Date.now().toString(36)}`);
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`/organizations/${orgId}/institute/billing`);
    await expect(page.locator('h1.page-title')).toHaveText('Billing & Credits');
    const buy = page.locator('#buy-credits');
    const starter = buy.locator('.surface-muted').filter({ has: page.getByRole('heading', { name: 'Starter', exact: true }) });
    await expect(starter).toContainText('100 interview credits');

    const verify = page.waitForResponse(isApi('/billing/payments/verify', 'POST'));
    await starter.getByRole('button', { name: 'Buy Credits' }).click();
    expect((await verify).status()).toBe(200);
    await expect(page.getByText('Interview credits added. New balance: 100.')).toBeVisible();

    const [order] = await ordersOfOrg(db, orgId);
    expect(order).toMatchObject({ buyerType: 'organization', purchaseType: 'organization_credit_pack', planCode: 'STARTER', amountPaise: 299900, status: 'paid', fulfillmentStatus: 'fulfilled' });
    expect(String(order.userId)).toBe(owner.id);
    // Razorpay's captured webhook for the same payment arrives too: still one grant.
    await deliverCaptured(rzp, { paymentId: order.providerPaymentId, providerOrderId: order.providerOrderId, amountPaise: 299900 });
    const credits = await orgCredits(db, orgId);
    expect(credits.balance).toBe(100);
    expect(credits.ledger.map((l) => [l.type, l.amount, l.balanceAfter, l.idempotencyKey])).toEqual([['GRANT', 100, 100, `org-credit-grant:${order._id}`]]);
    expect(credits.ledger[0].description).toBe('100 interview credit(s) — Starter plan');
    // Organization credits never touch the owner's personal balance.
    const personal = await db.collection('interviewcreditbalances').findOne({ userId: oid(owner.id) });
    expect(personal?.balance ?? 0).toBe(1);

    await page.reload();
    await expect(page.getByText('Interview Credit Balance', { exact: true }).locator('..')).toContainText('100');
    const ledgerRow = page.getByRole('region', { name: 'Credit transactions' }).getByRole('row').filter({ hasText: '100 interview credit(s) — Starter plan' });
    await expect(ledgerRow).toContainText('+100');
    const purchase = page.getByRole('region', { name: 'Online purchases' }).getByRole('row').nth(1);
    await expect(purchase).toContainText('Starter');
    await expect(purchase).toContainText('paid');
    await expect(page.getByRole('region', { name: 'Online purchases' })).not.toContainText('STARTER');
  });

  test('[TC-E2E-BILL-011] Company owner upgrades the organization plan on the billing page: subscription active by name, order paid once', async ({ page, api, db, rzp }) => {
    const owner = await api.registerVerified('bill011', { name: 'Vikram Shah' });
    const orgId = await createOrganization(api, owner, 'company', `Northwind Analytics ${Date.now().toString(36)}`);
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`/organizations/${orgId}/employer/billing`);
    await expect(page.locator('h1.page-title')).toHaveText('Billing & Subscription');
    const growth = page.locator('.surface-muted').filter({ has: page.getByRole('heading', { name: 'Growth', exact: true }) });
    await expect(growth).toContainText('/ month');

    const verify = page.waitForResponse(isApi('/billing/payments/verify', 'POST'));
    await growth.getByRole('button', { name: 'Upgrade' }).click();
    expect((await verify).status()).toBe(200);
    await expect(page.getByText('Subscription activated successfully.')).toBeVisible();

    const [order] = await ordersOfOrg(db, orgId);
    expect(order).toMatchObject({ buyerType: 'organization', purchaseType: 'organization_subscription', planCode: 'COMPANY_GROWTH', amountPaise: 999900, status: 'paid', fulfillmentStatus: 'fulfilled' });
    await deliverCaptured(rzp, { paymentId: order.providerPaymentId, providerOrderId: order.providerOrderId, amountPaise: 999900 });
    const subs = await db.collection('organization_subscriptions').find({ organizationId: oid(orgId) }).toArray();
    expect(subs.filter((s) => s.status === 'active').map((s) => [s.planCode, s.source])).toEqual([['COMPANY_GROWTH', 'payment']]);
    expect(await ordersOfOrg(db, orgId)).toHaveLength(1);

    await page.reload();
    const current = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Current Plan' }) });
    await expect(current).toContainText('Growth');
    await expect(current).not.toContainText('COMPANY_GROWTH');
    await expect(growth.getByRole('button', { name: 'Current Plan' })).toBeDisabled();
    const history = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Purchase History' }) });
    await expect(history.getByRole('row').nth(1)).toContainText('Growth');
    await expect(history).not.toContainText('COMPANY_GROWTH');
  });

  test('[TC-E2E-BILL-012] A recruiter (company) and a trainer (institute) see no purchase action, and the API refuses their checkout', async ({ page, api, db }) => {
    const companyOwner = await api.registerVerified('bill012co', { name: 'Ananya Sen' });
    const companyId = await createOrganization(api, companyOwner, 'company', `Bluepeak Hiring ${Date.now().toString(36)}`);
    const recruiter = await addInvitedMember(api, companyOwner, companyId, 'recruiter', 'Rohit Verma');
    const instituteOwner = await api.registerVerified('bill012in', { name: 'Farah Siddiqui' });
    const instituteId = await createOrganization(api, instituteOwner, 'institute', `Lakeview Institute ${Date.now().toString(36)}`);
    const trainer = await addInvitedMember(api, instituteOwner, instituteId, 'trainer', 'Joseph Mathew');

    // Recruiter: the plan catalog has no Upgrade button.
    await signIn(page, recruiter.token, { activeOrganizationId: companyId });
    await page.goto(`/organizations/${companyId}/employer/billing`);
    await expect(page.locator('h1.page-title, h2.section-title').filter({ hasText: /Billing & Subscription|No access/ }).first()).toBeVisible();
    await expect(page.getByText('Loading organization...')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Upgrade' })).toHaveCount(0);
    const recruiterCheckout = await api.call('POST', `/organizations/${companyId}/billing/checkout/subscription`, {
      token: recruiter.token,
      data: { planCode: 'COMPANY_GROWTH', idempotencyKey: `qa-e3-recruiter-${Date.now()}` },
    });
    expect(recruiterCheckout.status).toBe(403);

    // Trainer: no Buy Credits.
    await page.evaluate(([t, o]) => {
      localStorage.setItem('authToken', t);
      localStorage.setItem('activeOrganizationId', o);
    }, [trainer.token, instituteId] as const);
    await page.goto(`/organizations/${instituteId}/institute/billing`);
    await expect(page.locator('h1.page-title, h2.section-title').filter({ hasText: /Billing & Credits|No access/ }).first()).toBeVisible();
    await expect(page.getByText('Loading organization...')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Buy Credits' })).toHaveCount(0);
    const trainerCheckout = await api.call('POST', `/organizations/${instituteId}/billing/checkout/credits`, {
      token: trainer.token,
      data: { planCode: 'STARTER', idempotencyKey: `qa-e3-trainer-${Date.now()}` },
    });
    expect(trainerCheckout.status).toBe(403);

    // Nothing was ordered or granted for either organization.
    expect(await ordersOfOrg(db, companyId)).toHaveLength(0);
    expect(await ordersOfOrg(db, instituteId)).toHaveLength(0);
    expect((await orgCredits(db, instituteId)).balance).toBe(0);
  });
});
