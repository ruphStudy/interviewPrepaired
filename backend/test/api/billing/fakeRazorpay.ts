/**
 * Test double for the Razorpay payment provider (QA Phase 2, group B).
 *
 * Only the provider BOUNDARY is replaced: `getPaymentProvider()` returns a real
 * `RazorpayPaymentProvider` built with labelled test-only secrets, so payment and
 * webhook signature verification run the product's own HMAC code. The four calls
 * that would reach Razorpay over the network (createOrder, fetchPayment, fetchOrder,
 * refundPayment) are jest spies backed by an in-memory "provider ledger". No request
 * ever leaves the process and no real payment is possible (the QA guard also blanks
 * every Razorpay key and blocks non-loopback network).
 */
import crypto from 'crypto';
import * as payments from '../../../src/payments';
import { RazorpayPaymentProvider } from '../../../src/payments/RazorpayPaymentProvider';
import type { ProviderOrder, ProviderPayment } from '../../../src/payments';

export const QA_RAZORPAY_KEY_ID = 'rzp_test_qaPhase2Fake';
const QA_KEY_SECRET = 'qa-phase2-key-secret-not-real';
const QA_WEBHOOK_SECRET = 'qa-phase2-webhook-secret-not-real';

export interface FakeRazorpay {
  provider: RazorpayPaymentProvider;
  createOrder: jest.SpyInstance;
  fetchPayment: jest.SpyInstance;
  fetchOrder: jest.SpyInstance;
  refundPayment: jest.SpyInstance;
  orders: Map<string, ProviderOrder>;
  payments: Map<string, ProviderPayment>;
  /** Simulates the shopper paying in the checkout widget: records a provider payment for the order. */
  pay(providerOrderId: string, overrides?: Partial<ProviderPayment>): ProviderPayment;
  /** The signature checkout.js would hand back for this order/payment pair. */
  signPayment(providerOrderId: string, providerPaymentId: string): string;
  /** The x-razorpay-signature Razorpay would send for this exact raw body. */
  signWebhook(rawBody: string): string;
  restore(): void;
}

let seq = 0;
const nextRef = (prefix: string) => `${prefix}_QA${Date.now().toString(36)}${(++seq).toString(36)}${crypto.randomBytes(3).toString('hex')}`;

export function installFakeRazorpay(): FakeRazorpay {
  const provider = new RazorpayPaymentProvider({ keyId: QA_RAZORPAY_KEY_ID, keySecret: QA_KEY_SECRET, webhookSecret: QA_WEBHOOK_SECRET });
  const orders = new Map<string, ProviderOrder>();
  const paymentsById = new Map<string, ProviderPayment>();

  const factorySpy = jest.spyOn(payments, 'getPaymentProvider').mockReturnValue(provider);
  const createOrder = jest.spyOn(provider, 'createOrder').mockImplementation(async (params) => {
    const order: ProviderOrder = { id: nextRef('order'), amountPaise: params.amountPaise, currency: params.currency, status: 'created' };
    orders.set(order.id, order);
    return order;
  });
  const fetchPayment = jest.spyOn(provider, 'fetchPayment').mockImplementation(async (paymentId: string) => {
    const payment = paymentsById.get(paymentId);
    if (!payment) throw new Error(`QA fake Razorpay: unknown payment ${paymentId}`);
    return payment;
  });
  const fetchOrder = jest.spyOn(provider, 'fetchOrder').mockImplementation(async (orderId: string) => {
    const order = orders.get(orderId);
    if (!order) throw new Error(`QA fake Razorpay: unknown order ${orderId}`);
    return order;
  });
  const refundPayment = jest.spyOn(provider, 'refundPayment').mockImplementation(async (params) => ({
    id: nextRef('rfnd'),
    paymentId: params.paymentId,
    amountPaise: params.amountPaise ?? paymentsById.get(params.paymentId)?.amountPaise ?? 0,
    status: 'processed',
  }));

  return {
    provider,
    createOrder,
    fetchPayment,
    fetchOrder,
    refundPayment,
    orders,
    payments: paymentsById,
    pay(providerOrderId, overrides = {}) {
      const order = orders.get(providerOrderId);
      if (!order) throw new Error(`QA fake Razorpay: unknown order ${providerOrderId}`);
      const payment: ProviderPayment = {
        id: nextRef('pay'),
        orderId: providerOrderId,
        amountPaise: order.amountPaise,
        currency: order.currency,
        status: 'captured',
        ...overrides,
      };
      paymentsById.set(payment.id, payment);
      if (payment.status === 'captured') order.status = 'paid';
      return payment;
    },
    signPayment: (providerOrderId, providerPaymentId) =>
      crypto.createHmac('sha256', QA_KEY_SECRET).update(`${providerOrderId}|${providerPaymentId}`).digest('hex'),
    signWebhook: (rawBody) => crypto.createHmac('sha256', QA_WEBHOOK_SECRET).update(Buffer.from(rawBody)).digest('hex'),
    restore() {
      factorySpy.mockRestore();
      createOrder.mockRestore();
      fetchPayment.mockRestore();
      fetchOrder.mockRestore();
      refundPayment.mockRestore();
    },
  };
}

/** Razorpay-shaped webhook bodies (only the fields the product reads, plus realistic envelope fields). */
export function paymentEvent(
  event: 'payment.captured' | 'payment.failed' | 'payment.authorized',
  payment: { id: string; orderId: string; amountPaise: number; errorCode?: string; errorDescription?: string },
  createdAt = Math.floor(Date.now() / 1000)
): string {
  return JSON.stringify({
    entity: 'event',
    account_id: 'acc_QAFAKE',
    event,
    contains: ['payment'],
    payload: {
      payment: {
        entity: {
          id: payment.id,
          entity: 'payment',
          amount: payment.amountPaise,
          currency: 'INR',
          status: event === 'payment.captured' ? 'captured' : event === 'payment.failed' ? 'failed' : 'authorized',
          order_id: payment.orderId,
          error_code: payment.errorCode ?? null,
          error_description: payment.errorDescription ?? null,
        },
      },
    },
    created_at: createdAt,
  });
}

/**
 * A refund event as Razorpay sends it: the refund entity carries THIS refund's
 * own amount (`refundAmount`, default: the whole `amountRefunded`) and the
 * payment entity the cumulative `amount_refunded`.
 */
export function refundEvent(payment: {
  id: string;
  amountPaise: number;
  amountRefunded: number;
  refundAmount?: number;
  refundId?: string;
  event?: 'refund.processed' | 'refund.created' | 'refund.failed';
  status?: string;
}): string {
  return JSON.stringify({
    entity: 'event',
    event: payment.event ?? 'refund.processed',
    contains: ['refund', 'payment'],
    payload: {
      refund: {
        entity: {
          id: payment.refundId ?? `rfnd_QA${crypto.randomBytes(4).toString('hex')}`,
          amount: payment.refundAmount ?? payment.amountRefunded,
          payment_id: payment.id,
          status: payment.status ?? (payment.event === 'refund.failed' ? 'failed' : payment.event === 'refund.created' ? 'pending' : 'processed'),
        },
      },
      payment: { entity: { id: payment.id, amount: payment.amountPaise, amount_refunded: payment.amountRefunded } },
    },
    created_at: Math.floor(Date.now() / 1000),
  });
}
