/**
 * utils/razorpayCheckout.ts — the Razorpay widget wrapper. The real
 * checkout.js is never loaded: either a fake window.Razorpay is installed, or
 * the injected <script> tag's load/error events are fired by the test (jsdom
 * does not fetch external scripts and qa-guard refuses every socket).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRazorpay } from './helpers';

type Module = typeof import('../../utils/razorpayCheckout');
const freshModule = async (): Promise<Module> => {
  vi.resetModules();
  return import('../../utils/razorpayCheckout');
};

const baseOptions = {
  keyId: 'rzp_test_qa',
  providerOrderId: 'order_QA1',
  amountPaise: 49900,
  currency: 'INR',
  description: 'Upgrade to Pro',
  prefill: { name: 'Indu Individual', email: 'individual@qa.example.com' },
};

const checkoutScripts = () =>
  Array.from(document.querySelectorAll('script')).filter((s) => s.src === 'https://checkout.razorpay.com/v1/checkout.js');

describe('openRazorpayCheckout', () => {
  beforeEach(() => {
    delete (window as { Razorpay?: unknown }).Razorpay;
    checkoutScripts().forEach((s) => s.remove());
  });
  afterEach(() => {
    delete (window as { Razorpay?: unknown }).Razorpay;
    checkoutScripts().forEach((s) => s.remove());
  });

  it('[TC-FE-BILL-001] passes key, order, amount, currency, brand name and prefill to the widget and resolves success with the payment ids', async () => {
    const { openRazorpayCheckout } = await freshModule();
    const fake = installFakeRazorpay({
      kind: 'success',
      payment: { razorpay_order_id: 'order_QA1', razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' },
    });
    const outcome = await openRazorpayCheckout(baseOptions);
    expect(outcome).toEqual({
      status: 'success',
      payment: { razorpay_order_id: 'order_QA1', razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' },
    });
    expect(fake.open).toHaveBeenCalledTimes(1);
    expect(fake.instances[0]).toMatchObject({
      key: 'rzp_test_qa',
      order_id: 'order_QA1',
      amount: 49900,
      currency: 'INR',
      name: 'EnterSkill',
      description: 'Upgrade to Pro',
      prefill: { name: 'Indu Individual', email: 'individual@qa.example.com' },
    });
    // A widget already on the page is reused: no script tag is injected.
    expect(checkoutScripts()).toHaveLength(0);
  });

  it('[TC-FE-BILL-002] resolves "dismissed" (not a failure) when the user closes the popup', async () => {
    const { openRazorpayCheckout } = await freshModule();
    installFakeRazorpay({ kind: 'dismiss' });
    await expect(openRazorpayCheckout({ ...baseOptions, name: 'Custom Brand' })).resolves.toEqual({ status: 'dismissed' });
  });

  it('[TC-FE-BILL-003] injects the checkout script once for concurrent calls and opens the widget after it loads', async () => {
    const { openRazorpayCheckout } = await freshModule();
    const first = openRazorpayCheckout(baseOptions);
    const second = openRazorpayCheckout(baseOptions);
    const scripts = checkoutScripts();
    expect(scripts).toHaveLength(1);
    expect(scripts[0].async).toBe(true);
    const fake = installFakeRazorpay({ kind: 'dismiss' });
    scripts[0].dispatchEvent(new Event('load'));
    await expect(first).resolves.toEqual({ status: 'dismissed' });
    await expect(second).resolves.toEqual({ status: 'dismissed' });
    expect(fake.open).toHaveBeenCalledTimes(2);
  });

  it('[TC-FE-BILL-004] rejects with a connection message when the script fails to load, and a later attempt injects a fresh script', async () => {
    const { openRazorpayCheckout } = await freshModule();
    const attempt = openRazorpayCheckout(baseOptions);
    checkoutScripts()[0].dispatchEvent(new Event('error'));
    await expect(attempt).rejects.toThrow('Failed to load the payment checkout script. Please check your connection and try again.');

    const retry = openRazorpayCheckout(baseOptions);
    expect(checkoutScripts()).toHaveLength(2);
    installFakeRazorpay({ kind: 'dismiss' });
    checkoutScripts()[1].dispatchEvent(new Event('load'));
    await expect(retry).resolves.toEqual({ status: 'dismissed' });
  });

  it('[TC-FE-BILL-005] rejects as "unavailable" when the script loads but no Razorpay constructor appears', async () => {
    const { openRazorpayCheckout } = await freshModule();
    const attempt = openRazorpayCheckout(baseOptions);
    checkoutScripts()[0].dispatchEvent(new Event('load'));
    await expect(attempt).rejects.toThrow('Payment checkout is unavailable right now. Please try again shortly.');
  });
});
