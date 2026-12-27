/**
 * PR-OPS-AI-1 — operational visibility for email delivery webhook
 * processing failures (section 9/6: "email queue failure" must be an
 * alert-ready signal). Mirrors RazorpayWebhookService.failureVisibility
 * .test.ts's structure exactly.
 */

jest.mock('../../models/EmailDelivery.model', () => ({
  __esModule: true,
  EmailDelivery: { findOne: jest.fn() },
}));

jest.mock('../../models/EmailProviderEvent.model', () => ({
  __esModule: true,
  EmailProviderEvent: { create: jest.fn() },
}));

jest.mock('../../models/EmailSuppression.model', () => ({
  __esModule: true,
  EmailSuppression: { updateOne: jest.fn() },
}));

jest.mock('../../middleware/logger', () => ({
  __esModule: true,
  logError: jest.fn(),
}));

jest.mock('../../config/monitoring', () => ({
  __esModule: true,
  captureException: jest.fn(),
}));

import crypto from 'crypto';
import { EmailDelivery } from '../../models/EmailDelivery.model';
import { EmailProviderEvent } from '../../models/EmailProviderEvent.model';
import { logError } from '../../middleware/logger';
import { captureException } from '../../config/monitoring';

const mockFindOne = EmailDelivery.findOne as jest.Mock;
const mockCreate = EmailProviderEvent.create as jest.Mock;
const mockLogError = logError as jest.Mock;
const mockCaptureException = captureException as jest.Mock;

function signSvix(id: string, timestamp: string, rawBody: string, secret: string): string {
  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signedContent = `${id}.${timestamp}.${rawBody}`;
  const sig = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
  return `v1,${sig}`;
}

describe('EmailWebhookService — processing-failure visibility', () => {
  const secret = 'whsec_dGVzdC1zZWNyZXQta2V5LWZvci1zaWduaW5n';

  function loadServiceWithSecret(secretValue: string) {
    process.env.EMAIL_WEBHOOK_SECRET = secretValue;
    let service: typeof import('../EmailWebhookService').emailWebhookService;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      service = require('../EmailWebhookService').emailWebhookService;
    });
    return service!;
  }

  beforeEach(() => jest.clearAllMocks());

  it('a delivery-record save failure during email.delivered processing is logged AND captured, while the event itself is durably recorded as failed', async () => {
    const service = loadServiceWithSecret(secret);
    const id = 'msg_test1';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = { type: 'email.delivered', data: { email_id: 'em_1' } };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = signSvix(id, timestamp, rawBody.toString('utf8'), secret);

    const eventDoc: any = { _id: { toString: () => 'evt1' }, save: jest.fn().mockResolvedValue(undefined) };
    mockCreate.mockResolvedValue(eventDoc);
    mockFindOne.mockResolvedValue({
      status: 'sent',
      recipient: 'candidate@example.com',
      save: jest.fn().mockRejectedValue(new Error('DB write failed')),
    });

    const result = await service.handleWebhook(rawBody, { id, timestamp, signature });

    // QA-BL-059: a transient failure is answered 500 so the provider redelivers (and the redelivery re-claims it).
    expect(result.httpStatus).toBe(500);
    expect(eventDoc.retryable).toBe(true);
    expect(eventDoc.processingStatus).toBe('failed');
    expect(eventDoc.failureReason).toMatch(/DB write failed/);

    expect(mockLogError).toHaveBeenCalledWith(
      expect.stringContaining('Event processing failed'),
      expect.objectContaining({ eventType: 'email.delivered' })
    );
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ eventType: 'email.delivered', webhookEventId: 'evt1' })
    );
  });

  it('never logs the recipient email address — only the eventType and the error message', async () => {
    const service = loadServiceWithSecret(secret);
    const id = 'msg_test2';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = { type: 'email.delivered', data: { email_id: 'em_2' } };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = signSvix(id, timestamp, rawBody.toString('utf8'), secret);

    const eventDoc: any = { _id: { toString: () => 'evt2' }, save: jest.fn().mockResolvedValue(undefined) };
    mockCreate.mockResolvedValue(eventDoc);
    mockFindOne.mockResolvedValue({
      status: 'sent',
      recipient: 'super-secret-candidate@example.com',
      save: jest.fn().mockRejectedValue(new Error('boom')),
    });

    await service.handleWebhook(rawBody, { id, timestamp, signature });

    const loggedMeta = mockLogError.mock.calls[0][1];
    expect(JSON.stringify(loggedMeta)).not.toMatch(/super-secret-candidate@example\.com/);
  });
});
