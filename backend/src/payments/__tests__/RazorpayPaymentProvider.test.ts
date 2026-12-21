import crypto from 'crypto';
import { RazorpayPaymentProvider } from '../RazorpayPaymentProvider';

describe('RazorpayPaymentProvider signature verification', () => {
  const provider = new RazorpayPaymentProvider({
    keyId: 'rzp_test_key',
    keySecret: 'test-key-secret',
    webhookSecret: 'test-webhook-secret',
  });

  describe('verifyPaymentSignature', () => {
    it('accepts a correctly computed signature', () => {
      const orderId = 'order_ABC123';
      const paymentId = 'pay_XYZ789';
      const signature = crypto.createHmac('sha256', 'test-key-secret').update(`${orderId}|${paymentId}`).digest('hex');

      expect(provider.verifyPaymentSignature({ orderId, paymentId, signature })).toBe(true);
    });

    it('rejects a tampered signature', () => {
      const orderId = 'order_ABC123';
      const paymentId = 'pay_XYZ789';
      const signature = crypto.createHmac('sha256', 'test-key-secret').update(`${orderId}|${paymentId}`).digest('hex');
      const tampered = signature.slice(0, -2) + (signature.slice(-2) === '00' ? '11' : '00');

      expect(provider.verifyPaymentSignature({ orderId, paymentId, signature: tampered })).toBe(false);
    });

    it('rejects a signature computed with the wrong secret', () => {
      const orderId = 'order_ABC123';
      const paymentId = 'pay_XYZ789';
      const signature = crypto.createHmac('sha256', 'wrong-secret').update(`${orderId}|${paymentId}`).digest('hex');

      expect(provider.verifyPaymentSignature({ orderId, paymentId, signature })).toBe(false);
    });

    it('rejects a signature for a different order/payment pair (no cross-order reuse)', () => {
      const signature = crypto.createHmac('sha256', 'test-key-secret').update('order_ABC123|pay_XYZ789').digest('hex');

      expect(provider.verifyPaymentSignature({ orderId: 'order_OTHER', paymentId: 'pay_XYZ789', signature })).toBe(false);
    });
  });

  describe('verifyWebhookSignature', () => {
    it('accepts a correctly computed webhook signature over the raw body', () => {
      const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
      const signature = crypto.createHmac('sha256', 'test-webhook-secret').update(rawBody).digest('hex');

      expect(provider.verifyWebhookSignature(rawBody, signature)).toBe(true);
    });

    it('rejects a webhook body that was modified after signing', () => {
      const originalBody = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 9900 }));
      const signature = crypto.createHmac('sha256', 'test-webhook-secret').update(originalBody).digest('hex');
      const tamperedBody = Buffer.from(JSON.stringify({ event: 'payment.captured', amount: 990000 }));

      expect(provider.verifyWebhookSignature(tamperedBody, signature)).toBe(false);
    });

    it('rejects a missing signature header', () => {
      const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }));
      expect(provider.verifyWebhookSignature(rawBody, undefined)).toBe(false);
    });
  });
});
