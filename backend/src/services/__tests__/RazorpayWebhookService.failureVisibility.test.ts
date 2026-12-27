/**
 * PR-OPS-AI-1 — operational visibility for payment webhook processing
 * failures (section 9/6: "payment webhook failure" must be an alert-ready
 * signal). A processing failure is always durably recorded on the
 * PaymentWebhookEvent row (pre-existing behavior, unchanged) — this test
 * covers the ADDITIVE structured-log + Sentry capture alongside it.
 */

jest.mock('../../models/PaymentOrder.model', () => ({
  __esModule: true,
  PaymentOrder: { findOne: jest.fn(), updateOne: jest.fn() },
}));

jest.mock('../../models/PaymentWebhookEvent.model', () => ({
  __esModule: true,
  PaymentWebhookEvent: { create: jest.fn() },
}));

jest.mock('../../payments', () => ({
  __esModule: true,
  getPaymentProvider: jest.fn(),
}));

jest.mock('../BillingSettlementService', () => ({
  __esModule: true,
  billingSettlementService: { settleSuccessfulPayment: jest.fn() },
}));

jest.mock('../../middleware/logger', () => ({
  __esModule: true,
  logError: jest.fn(),
}));

jest.mock('../../config/monitoring', () => ({
  __esModule: true,
  captureException: jest.fn(),
}));

import { PaymentOrder } from '../../models/PaymentOrder.model';
import { PaymentWebhookEvent } from '../../models/PaymentWebhookEvent.model';
import { getPaymentProvider } from '../../payments';
import { billingSettlementService } from '../BillingSettlementService';
import { logError } from '../../middleware/logger';
import { captureException } from '../../config/monitoring';
import { razorpayWebhookService } from '../RazorpayWebhookService';

const mockFindOne = PaymentOrder.findOne as jest.Mock;
const mockCreate = PaymentWebhookEvent.create as jest.Mock;
const mockGetProvider = getPaymentProvider as jest.Mock;
const mockSettle = billingSettlementService.settleSuccessfulPayment as jest.Mock;
const mockLogError = logError as jest.Mock;
const mockCaptureException = captureException as jest.Mock;

describe('RazorpayWebhookService — processing-failure visibility', () => {
  beforeEach(() => jest.clearAllMocks());

  it('a settlement failure during payment.captured processing is logged AND captured (never just a console line), while the delivery itself is durably recorded as failed', async () => {
    mockGetProvider.mockReturnValue({ verifyWebhookSignature: jest.fn().mockReturnValue(true) });
    const eventDoc: any = { _id: { toString: () => 'evt1' }, save: jest.fn().mockResolvedValue(undefined) };
    mockCreate.mockResolvedValue(eventDoc);
    // A realistic order: QA-BL-048 settles only a captured payment matching the order's amount and currency.
    mockFindOne.mockResolvedValue({ _id: 'order1', amountPaise: 49900, currency: 'INR' });
    mockSettle.mockRejectedValue(new Error('Settlement ledger write failed'));

    const payload = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 49900, currency: 'INR', status: 'captured' } } },
    };
    const rawBody = Buffer.from(JSON.stringify(payload));

    const result = await razorpayWebhookService.handleWebhook(rawBody, 'valid-signature');

    // QA-BL-059: a transient processing failure is answered 500 so Razorpay redelivers the event (the
    // redelivery re-claims it); it is still durably recorded, logged and captured as before.
    expect(result.httpStatus).toBe(500);
    expect(eventDoc.retryable).toBe(true);
    expect(eventDoc.processingStatus).toBe('failed');
    expect(eventDoc.failureReason).toMatch(/Settlement ledger write failed/);

    expect(mockLogError).toHaveBeenCalledWith(
      expect.stringContaining('Event processing failed'),
      expect.objectContaining({ eventType: 'payment.captured' })
    );
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ eventType: 'payment.captured', webhookEventId: 'evt1' })
    );
  });

  it('never logs the raw webhook payload/signature — only the eventType and the error message', async () => {
    mockGetProvider.mockReturnValue({ verifyWebhookSignature: jest.fn().mockReturnValue(true) });
    const eventDoc: any = { _id: { toString: () => 'evt2' }, save: jest.fn().mockResolvedValue(undefined) };
    mockCreate.mockResolvedValue(eventDoc);
    mockFindOne.mockResolvedValue({ _id: 'order1' });
    mockSettle.mockRejectedValue(new Error('boom'));

    const payload = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_super_secret_id', order_id: 'order_1' } } },
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    await razorpayWebhookService.handleWebhook(rawBody, 'valid-signature');

    const loggedMeta = mockLogError.mock.calls[0][1];
    expect(JSON.stringify(loggedMeta)).not.toMatch(/pay_super_secret_id/);
  });
});
