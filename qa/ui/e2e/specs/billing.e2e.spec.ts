/**
 * QA Phase 5, workstream E3: individual (B2C) billing, full stack.
 *
 * Production frontend build -> real backend -> in-memory QA database. Razorpay is stood in for only at the
 * provider boundary (checkout widget, provider ledger, signed webhooks); payment verification, webhook
 * signature checks, settlement, credit grants and refunds all run the product's own code. Every test creates
 * its own buyer and checks the saved orders, ledger rows and balances, not only the screens.
 */
import { test, expect, signIn, type Api } from '../support/e2e';
import {
  checkoutsOpened,
  deliverCaptured,
  isApi,
  nextCheckout,
  ordersOfUser,
  printsOf,
  recordPrint,
  superAdmin,
  userCredits,
  webhookEventsFor,
} from '../support/billing';

const packCard = (page: import('@playwright/test').Page, name: string) =>
  page.locator('.card').filter({ has: page.getByRole('heading', { name, exact: true }) });

/** The free starter credit is used by an earlier interview (setup, through the real API). */
async function useFreeCredit(api: Api, token: string) {
  await api.call('POST', '/interview/start', {
    token,
    data: { topic: 'React', difficulty: 'beginner', experienceYears: 1, totalQuestions: 1 },
    expected: 201,
  });
}

async function buyPack(page: import('@playwright/test').Page, name: string) {
  const verify = page.waitForResponse(isApi('/billing/payments/verify', 'POST'));
  await packCard(page, name).getByRole('button', { name: 'Buy Now' }).click();
  return verify;
}

test.describe('Individual billing (E3)', () => {
  test('[TC-E2E-P0-02] A user with no credits is sent to pricing, pays in test-mode checkout, and verify plus webhook grant the credits exactly once @mobile', async ({ page, api, db, rzp, stack }) => {
    const user = await api.registerVerified('p002', { name: 'Kavya Iyer' });
    await useFreeCredit(api, user.token);
    expect((await userCredits(db, user.id)).balance).toBe(0);

    await signIn(page, user.token);
    await page.goto('/setup');
    await page.getByLabel(/Interview Topic/).selectOption('Banking');
    await page.getByLabel(/Difficulty Level/).selectOption('intermediate');
    await page.getByLabel(/Years of Experience/).fill('3');
    await page.getByLabel(/Number of Questions/).fill('2');
    const refused = page.waitForResponse(isApi('/interview/start', 'POST'));
    await page.getByRole('button', { name: 'Start Interview' }).click();
    expect((await refused).status()).toBe(402);
    await expect(page.getByRole('heading', { name: "You're out of interview credits" })).toBeVisible();

    await page.getByRole('button', { name: 'Buy Credits' }).click();
    await expect(page).toHaveURL(/\/pricing$/);
    await expect(packCard(page, 'Starter Pack')).toContainText('₹399');

    const verified = await buyPack(page, 'Starter Pack');
    expect(verified.status()).toBe(200);
    await expect(page.getByText('Interview credits added. New balance: 5.')).toBeVisible();

    // The widget was opened in test mode for the server's order and amount (never a client-chosen price).
    const [opened] = await checkoutsOpened(page);
    expect(opened.key).toBe('rzp_test_qaE2EFake');
    expect(opened.amount).toBe(39900);
    expect(opened.currency).toBe('INR');

    const [order] = await ordersOfUser(db, user.id);
    expect(order).toMatchObject({ purchaseType: 'credit_pack', creditPackCode: 'SMALL', amountPaise: 39900, status: 'paid', fulfillmentStatus: 'fulfilled' });
    expect(order.providerOrderId).toBe(opened.order_id);

    // Razorpay also delivers payment.captured for the same payment (twice: a provider redelivery).
    await deliverCaptured(rzp, { paymentId: order.providerPaymentId, providerOrderId: order.providerOrderId, amountPaise: 39900 });
    await deliverCaptured(rzp, { paymentId: order.providerPaymentId, providerOrderId: order.providerOrderId, amountPaise: 39900 });

    const credits = await userCredits(db, user.id);
    const grants = credits.ledger.filter((l) => l.type === 'PACK_GRANT');
    expect(grants, 'exactly one credit grant for the order').toHaveLength(1);
    expect(grants[0]).toMatchObject({ amount: 5, balanceAfter: 5, idempotencyKey: `pack-grant:${order._id}`, referenceId: String(order._id) });
    expect(credits.balance).toBe(5);
    expect((await ordersOfUser(db, user.id)).length, 'one order, never a second charge').toBe(1);
    const events = await webhookEventsFor(db, order.providerOrderId);
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events.every((e) => ['processed', 'ignored'].includes(e.processingStatus))).toBe(true);
    const settled = (await rzp.state()).payments.filter((p) => p.orderId === order.providerOrderId);
    expect(settled).toHaveLength(1);

    // The purchased credit is usable: the interview that was refused now starts and is charged once.
    await page.goto('/setup');
    await page.getByLabel(/Interview Topic/).selectOption('Banking');
    await page.getByLabel(/Difficulty Level/).selectOption('intermediate');
    await page.getByLabel(/Years of Experience/).fill('3');
    await page.getByLabel(/Number of Questions/).fill('2');
    const started = page.waitForResponse(isApi('/interview/start', 'POST'));
    await page.getByRole('button', { name: 'Start Interview' }).click();
    expect((await started).status()).toBe(201);
    await expect.poll(async () => (await userCredits(db, user.id)).balance).toBe(4);
    expect(stack.mongoUri).not.toContain(':27017');
  });

  test('[TC-E2E-BILL-001] Plan upgrade: checkout activates the plan once, history and receipt show plan NAMES, the receipt prints, and a scheduled downgrade names the plan', async ({ page, api, db, rzp }) => {
    await recordPrint(page);
    const user = await api.registerVerified('bill001', { name: 'Arjun Menon' });
    await signIn(page, user.token);
    await page.goto('/pricing');

    const verify = page.waitForResponse(isApi('/billing/payments/verify', 'POST'));
    await page.getByRole('button', { name: 'Upgrade to Basic' }).click();
    expect((await verify).status()).toBe(200);
    await expect(page.getByText('Basic activated successfully.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Current Plan' })).toHaveCount(1);
    await expect(page.locator('.card').filter({ hasText: 'Current Plan' }).getByRole('heading', { name: 'Basic' })).toBeVisible();

    const [order] = await ordersOfUser(db, user.id);
    expect(order).toMatchObject({ purchaseType: 'subscription', planCode: 'BASIC', amountPaise: 29900, status: 'paid', fulfillmentStatus: 'fulfilled' });
    // A late payment.captured webhook for the same payment changes nothing.
    await deliverCaptured(rzp, { paymentId: order.providerPaymentId, providerOrderId: order.providerOrderId, amountPaise: 29900 });
    const active = await db.collection('usersubscriptions').find({ userId: order.userId, status: 'active' }).toArray();
    expect(active.map((s) => s.planCode)).toEqual(['BASIC']);
    const credits = await userCredits(db, user.id);
    expect(credits.ledger.filter((l) => l.type === 'PLAN_GRANT' && l.amount === 4), 'Basic grants its 4 credits once').toHaveLength(1);
    expect(credits.balance).toBe(credits.ledger[credits.ledger.length - 1].balanceAfter);

    // Account shows the plan by name.
    await page.goto('/account');
    await expect(page.getByRole('heading', { name: 'Basic Plan' })).toBeVisible();

    // Billing history and the receipt: plan name, amount, real payment reference; Print / Save PDF.
    await page.goto('/billing/history');
    const row = page.getByRole('row').filter({ hasText: 'Plan: Basic' });
    await expect(row).toContainText('₹299');
    await expect(row).toContainText('Paid');
    await expect(row).toContainText(order.providerPaymentId);
    await expect(page.getByRole('region', { name: 'Purchases' })).not.toContainText('BASIC');
    await row.getByRole('button', { name: 'View' }).click();
    await expect(page).toHaveURL(new RegExp(`/billing/orders/${order._id}/receipt$`));
    await expect(page.getByText('Subscription plan: Basic')).toBeVisible();
    await expect(page.getByText('INR 299')).toBeVisible();
    await expect(page.getByText(user.email)).toBeVisible();
    await page.getByRole('button', { name: 'Print / Save PDF' }).click();
    expect(await printsOf(page)).toBe(1);

    // Scheduling a downgrade back to Free: the notice names the plan, never its internal code.
    await page.goto('/pricing');
    const scheduled = page.waitForResponse(isApi('/billing/subscription/downgrade', 'POST'));
    await page.getByRole('button', { name: 'Downgrade to Free' }).click();
    expect((await scheduled).status()).toBe(200);
    const notice = page.getByRole('status').filter({ hasText: 'Scheduled change' });
    await expect(notice).toBeVisible();
    const sub = await db.collection('usersubscriptions').findOne({ userId: order.userId, status: 'active' });
    expect(sub!.pendingPlanCode).toBe('FREE');
    await expect(notice, 'QA-BL-330: the scheduled plan is shown by name').toContainText('moving to Free on');
    await expect(notice).not.toContainText('FREE');
  });

  test('[TC-E2E-BILL-002] Webhook-only fulfilment: the browser never hears back, the captured-payment webhook grants the pack once and the screens show it', async ({ page, api, db, rzp }) => {
    const user = await api.registerVerified('bill002', { name: 'Sneha Pillai' });
    await signIn(page, user.token);
    await page.goto('/pricing');
    await expect(packCard(page, 'Value Pack')).toBeVisible();

    let verifyCalls = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/billing/payments/verify')) verifyCalls += 1;
    });
    await nextCheckout(page, 'pending');
    await packCard(page, 'Value Pack').getByRole('button', { name: 'Buy Now' }).click();
    await expect.poll(async () => (await rzp.state()).payments.filter((p) => p.status === 'captured' && p.amountPaise === 69900).length).toBeGreaterThan(0);
    await expect(packCard(page, 'Value Pack').getByRole('button', { name: 'Buy Now' })).toBeEnabled();
    expect(verifyCalls).toBe(0);

    const [order] = await ordersOfUser(db, user.id);
    expect(order.status).not.toBe('paid');
    expect((await userCredits(db, user.id)).ledger.filter((l) => l.type === 'PACK_GRANT')).toHaveLength(0);
    const payment = (await rzp.state()).payments.find((p) => p.orderId === order.providerOrderId)!;

    await deliverCaptured(rzp, { paymentId: payment.id, providerOrderId: order.providerOrderId, amountPaise: 69900 });
    const paid = (await ordersOfUser(db, user.id))[0];
    expect(paid).toMatchObject({ status: 'paid', fulfillmentStatus: 'fulfilled', providerPaymentId: payment.id });
    const credits = await userCredits(db, user.id);
    expect(credits.ledger.filter((l) => l.type === 'PACK_GRANT').map((l) => [l.amount, l.idempotencyKey])).toEqual([[10, `pack-grant:${order._id}`]]);
    expect(credits.balance).toBe(11); // 1 free + 10 purchased

    await page.goto('/account/credits');
    await expect(page.getByText('10 interview credit(s) — Value Pack')).toBeVisible();
    await page.goto('/billing/history');
    await expect(page.getByRole('row').filter({ hasText: 'Credits: Value Pack' })).toContainText('Paid');
  });

  test('[TC-E2E-BILL-003] A provider outage and a failed payment grant nothing; the retry succeeds and is fulfilled exactly once', async ({ page, api, db, rzp }) => {
    const user = await api.registerVerified('bill003', { name: 'Rahul Bose' });
    await signIn(page, user.token);
    await page.goto('/pricing');
    await expect(packCard(page, 'Single Credit')).toBeVisible();

    // 1. Razorpay cannot create the order: the user sees an error, nothing is opened or charged.
    await rzp.failNext('createOrder');
    const outage = page.waitForResponse(isApi('/billing/checkout/credit-pack', 'POST'));
    await packCard(page, 'Single Credit').getByRole('button', { name: 'Buy Now' }).click();
    expect((await outage).status()).toBeGreaterThanOrEqual(500);
    await expect(page.locator('.text-mentor-error').first()).toBeVisible();
    expect(await checkoutsOpened(page)).toHaveLength(0);

    // 2. The card is declined in the widget; Razorpay reports payment.failed.
    await nextCheckout(page, 'failed');
    const checkout = page.waitForResponse(isApi('/billing/checkout/credit-pack', 'POST'));
    await packCard(page, 'Single Credit').getByRole('button', { name: 'Buy Now' }).click();
    expect([200, 201]).toContain((await checkout).status());
    await expect.poll(async () => (await rzp.state()).payments.filter((p) => p.status === 'failed' && p.amountPaise === 9900).length).toBeGreaterThan(0);
    const failedOrderId = (await checkoutsOpened(page))[0].order_id;
    const failedPayment = (await rzp.state()).payments.find((p) => p.orderId === failedOrderId)!;
    const failedHook = await rzp.webhook(rzp.paymentEvent('payment.failed', { id: failedPayment.id, orderId: failedOrderId, amountPaise: 9900 }));
    expect(failedHook.backendStatus).toBe(200);
    const failedOrder = (await ordersOfUser(db, user.id)).find((o) => o.providerOrderId === failedOrderId)!;
    expect(failedOrder.status).toBe('failed');
    expect(failedOrder.failureCode).toBe('BAD_REQUEST_ERROR');
    expect((await userCredits(db, user.id)).balance).toBe(1);

    // 3. The user tries again and pays.
    await nextCheckout(page, 'success');
    const verified = await buyPack(page, 'Single Credit');
    expect(verified.status()).toBe(200);
    await expect(page.getByText('Interview credits added. New balance: 2.')).toBeVisible();
    const orders = await ordersOfUser(db, user.id);
    const paid = orders.filter((o) => o.status === 'paid');
    expect(paid).toHaveLength(1);
    await deliverCaptured(rzp, { paymentId: paid[0].providerPaymentId, providerOrderId: paid[0].providerOrderId, amountPaise: 9900 });
    const credits = await userCredits(db, user.id);
    expect(credits.ledger.filter((l) => l.type === 'PACK_GRANT').map((l) => l.referenceId)).toEqual([String(paid[0]._id)]);
    expect(credits.balance).toBe(2);

    await page.goto('/billing/history');
    const rows = page.getByRole('row').filter({ hasText: 'Credits: Single Credit' });
    await expect(rows.filter({ hasText: 'Failed' })).toHaveCount(1);
    await expect(rows.filter({ hasText: 'Paid' })).toHaveCount(1);
  });

  test('[TC-E2E-BILL-004] A Super Admin refunds a credit pack: the provider refunds, the purchased credits are removed once (also when refund.processed arrives), and the buyer sees Refunded', async ({ page, api, db, rzp }) => {
    const user = await api.registerVerified('bill004', { name: 'Meera Joshi' });
    const admin = await superAdmin(api);
    await signIn(page, user.token);
    await page.goto('/pricing');
    expect((await buyPack(page, 'Starter Pack')).status()).toBe(200);
    await expect(page.getByText('Interview credits added. New balance: 6.')).toBeVisible();
    const [order] = await ordersOfUser(db, user.id);

    // The Super Admin refunds the order from the Payments tab (same browser, signed in as the admin).
    await page.evaluate((t) => localStorage.setItem('authToken', t), admin.token);
    await page.goto('/admin');
    await page.getByRole('tab', { name: 'Payments' }).click();
    const row = page.getByRole('region', { name: 'Payment orders' }).getByRole('row').filter({ hasText: user.email });
    await expect(row).toContainText('Starter Pack');
    await expect(row).toContainText('399.00 INR');
    page.once('dialog', (d) => d.accept('Customer bought the pack twice by mistake (ticket QA-4471)'));
    const refunded = page.waitForResponse(isApi(`/admin/payment-orders/${order._id}/refund`, 'POST'));
    await row.getByRole('button', { name: 'Refund' }).click();
    expect((await refunded).status()).toBe(200);
    await expect(row.getByRole('button', { name: 'Refund' })).toHaveCount(0);

    const after = (await ordersOfUser(db, user.id))[0];
    expect(after.status).toBe('refunded');
    expect(after.refundedAmountPaise).toBe(39900);
    expect(after.metadata).toMatchObject({ creditRefundStatus: 'removed', creditsRemoved: 5 });
    const removal = (await userCredits(db, user.id)).ledger.filter((l) => l.idempotencyKey === `refund-credit-removal:${order._id}`);
    expect(removal.map((l) => l.amount)).toEqual([-5]);
    expect((await userCredits(db, user.id)).balance).toBe(1);
    const providerRefund = (await rzp.state()).refunds.find((r) => r.paymentId === order.providerPaymentId)!;
    expect(providerRefund.amountPaise).toBe(39900);

    // Razorpay then confirms the refund by webhook: nothing is removed twice.
    const hook = await rzp.webhook(
      rzp.refundEvent({ id: order.providerPaymentId, orderId: order.providerOrderId, amountPaise: 39900, amountRefunded: 39900, refundId: providerRefund.id })
    );
    expect(hook.backendStatus).toBe(200);
    const credits = await userCredits(db, user.id);
    expect(credits.ledger.filter((l) => l.amount < 0).map((l) => l.amount)).toEqual([-5]);
    expect(credits.balance).toBe(1);
    expect((await ordersOfUser(db, user.id))[0].refundedAmountPaise).toBe(39900);

    // The buyer sees the refund in history and on the receipt.
    await page.evaluate((t) => localStorage.setItem('authToken', t), user.token);
    await page.goto('/billing/history');
    const mine = page.getByRole('row').filter({ hasText: 'Credits: Starter Pack' });
    await expect(mine).toContainText('Refunded');
    await mine.getByRole('button', { name: 'View' }).click();
    await expect(page.getByText('Credit pack: Starter Pack')).toBeVisible();
    await expect(page.getByText('refunded', { exact: true })).toBeVisible();
  });

  test('[TC-E2E-BILL-005] Another user cannot open someone else\'s receipt by URL, and the API refuses it', async ({ page, api, db }) => {
    const buyer = await api.registerVerified('bill005a', { name: 'Ishaan Kapoor' });
    const other = await api.registerVerified('bill005b', { name: 'Tara Nair' });
    await signIn(page, buyer.token);
    await page.goto('/pricing');
    expect((await buyPack(page, 'Single Credit')).status()).toBe(200);
    const [order] = await ordersOfUser(db, buyer.id);

    const refused = await api.call('GET', `/billing/orders/${order._id}/receipt`, { token: other.token });
    expect([403, 404]).toContain(refused.status);
    await page.evaluate((t) => localStorage.setItem('authToken', t), other.token);
    const res = page.waitForResponse(isApi(`/billing/orders/${order._id}/receipt`, 'GET'));
    await page.goto(`/billing/orders/${order._id}/receipt`);
    expect([403, 404]).toContain((await res).status());
    await expect(page.getByRole('heading', { name: "Couldn't load receipt" })).toBeVisible();
    await expect(page.getByText(buyer.email)).toHaveCount(0);
  });
});
