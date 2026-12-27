/**
 * HTTP flows shared by the group-B billing tests (QA Phase 2): checkout, the
 * checkout.js callback (verify) and Razorpay webhook deliveries, all through the
 * real Express app. The provider boundary is faked by ./fakeRazorpay.
 */
import crypto from 'crypto';
import type { Response } from 'supertest';
import { api } from '../helpers/app';
import { authHeader } from '../helpers/factories';
import type { FakeRazorpay } from './fakeRazorpay';
import type { ProviderPayment } from '../../../src/payments';

export interface CheckoutData {
  paymentOrderId: string;
  providerOrderId: string;
  amountPaise: number;
  currency: string;
  purchaseType: string;
  planCode?: string;
  creditPackCode?: string;
  keyId: string;
}

export const newIdempotencyKey = (): string => `qa-idem-${crypto.randomBytes(8).toString('hex')}`;

export function checkoutPack(token: string, creditPackCode: string, idempotencyKey = newIdempotencyKey()) {
  return api().post('/api/v1/billing/checkout/credit-pack').set(authHeader(token)).send({ creditPackCode, idempotencyKey });
}

export function checkoutPlan(token: string, planCode: string, idempotencyKey = newIdempotencyKey()) {
  return api().post('/api/v1/billing/checkout/subscription').set(authHeader(token)).send({ planCode, idempotencyKey });
}

export function verify(token: string, order: CheckoutData, paymentId: string, signature: string) {
  return api().post('/api/v1/billing/payments/verify').set(authHeader(token)).send({
    paymentOrderId: order.paymentOrderId,
    razorpay_order_id: order.providerOrderId,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  });
}

export function sendRazorpayWebhook(rawBody: string, signature?: string) {
  const req = api().post('/api/v1/billing/webhooks/razorpay').set('Content-Type', 'application/json');
  if (signature !== undefined) req.set('x-razorpay-signature', signature);
  return req.send(rawBody);
}

function expectOk(res: Response, label: string): void {
  if (res.status !== 200) throw new Error(`${label} failed: ${res.status} ${JSON.stringify(res.body)}`);
}

/** Checkout, pay in the (fake) widget and verify: the happy path a shopper takes. */
export async function purchase(
  rz: FakeRazorpay,
  token: string,
  product: { pack?: string; plan?: string }
): Promise<{ order: CheckoutData; payment: ProviderPayment; verified: Response }> {
  const checkout = product.pack ? await checkoutPack(token, product.pack) : await checkoutPlan(token, product.plan as string);
  expectOk(checkout, 'checkout');
  const order = checkout.body.data as CheckoutData;
  const payment = rz.pay(order.providerOrderId);
  const verified = await verify(token, order, payment.id, rz.signPayment(order.providerOrderId, payment.id));
  expectOk(verified, 'verify');
  return { order, payment, verified };
}
