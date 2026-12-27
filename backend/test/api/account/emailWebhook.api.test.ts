/**
 * Resend delivery webhook over HTTP (QA Phase 2, group B; route /api/v1/webhooks/email/resend, module M18).
 *
 * The QA guard blanks EMAIL_WEBHOOK_SECRET; for the configured cases a labelled test-only secret is placed in the
 * loaded environment config and removed afterwards. Svix signatures are computed here exactly as Resend computes them
 * and verified by the product's own code. Bounces/complaints feed the suppression list that account deletion and
 * transactional email also use (privacy: no further mail to an address that bounced or complained).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { api } from '../helpers/app';
import { createUser, testEmail } from '../helpers/factories';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { env } from '../../../src/config/environment';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { EmailProviderEvent } from '../../../src/models/EmailProviderEvent.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { EmailTemplateCode } from '../../../src/constants/email';

const QA_SECRET_BYTES = Buffer.from('qa-phase2-resend-webhook-secret!');
const QA_SECRET = `whsec_${QA_SECRET_BYTES.toString('base64')}`;
let originalSecret: string;
let mail: EmailSink;

beforeAll(() => {
  originalSecret = env.emailWebhookSecret;
});
beforeEach(() => {
  env.emailWebhookSecret = QA_SECRET;
  mail = captureEmails();
});
afterEach(() => {
  env.emailWebhookSecret = originalSecret;
  mail.restore();
});

let n = 0;
const svixId = () => `msg_qa${Date.now().toString(36)}${++n}`;

function sign(id: string, timestamp: string, body: string): string {
  return `v1,${crypto.createHmac('sha256', QA_SECRET_BYTES).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

function send(body: string, headers: { id?: string; timestamp?: string; signature?: string }) {
  const req = api().post('/api/v1/webhooks/email/resend').set('Content-Type', 'application/json');
  if (headers.id) req.set('svix-id', headers.id);
  if (headers.timestamp) req.set('svix-timestamp', headers.timestamp);
  if (headers.signature) req.set('svix-signature', headers.signature);
  return req.send(body);
}

function sendSigned(type: string, emailId: string, id = svixId()) {
  const body = JSON.stringify({ type, created_at: new Date().toISOString(), data: { email_id: emailId } });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  return { id, res: send(body, { id, timestamp, signature: sign(id, timestamp, body) }) };
}

async function sentDelivery(recipient: string) {
  const providerMessageId = `re_qa_${crypto.randomBytes(6).toString('hex')}`;
  const delivery = await EmailDelivery.create({
    recipient,
    recipientHash: crypto.createHash('sha256').update(recipient).digest('hex'),
    templateCode: EmailTemplateCode.PASSWORD_RESET,
    status: 'sent',
    provider: 'resend',
    providerMessageId,
    subjectSnapshot: 'QA subject',
    attemptCount: 1,
    maxAttempts: 3,
    idempotencyKey: `qa-delivery-${providerMessageId}`,
    sentAt: new Date(),
  });
  return { delivery, providerMessageId };
}

describe('Resend email webhook (POST /webhooks/email/resend)', () => {
  it('[TC-PRIV-013] without a configured webhook secret the endpoint is 503 and records nothing', async () => {
    env.emailWebhookSecret = '';
    const before = await EmailProviderEvent.countDocuments();
    const res = await send('{}', { id: svixId(), timestamp: '1', signature: 'v1,abc' });
    expect(res.status).toBe(503);
    expect(await EmailProviderEvent.countDocuments()).toBe(before);
  });

  it('[TC-PRIV-014] missing or wrong Svix signatures are rejected with 400, nothing about the delivery changes and no event row is written', async () => {
    const { delivery, providerMessageId } = await sentDelivery(testEmail('wh-sig'));
    const body = JSON.stringify({ type: 'email.bounced', data: { email_id: providerMessageId } });
    const ts = Math.floor(Date.now() / 1000).toString();
    const id1 = svixId();
    const id2 = svixId();
    const wrong = await send(body, { id: id1, timestamp: ts, signature: sign(id1, ts, `${body} `) });
    const missing = await send(body, { id: id2, timestamp: ts });
    expect([wrong.status, missing.status]).toEqual([400, 400]);
    expect(wrong.body).toEqual({ success: false, message: 'Invalid signature' });
    expect((await EmailDelivery.findById(delivery._id).lean())!.status).toBe('sent');
    expect(await EmailSuppression.countDocuments({ normalizedEmail: delivery.recipient })).toBe(0);
    // QA-BL-059 (Phase 2B): an unauthenticated delivery is refused before deduplication — nothing is persisted for it.
    expect(await EmailProviderEvent.countDocuments({ providerEventId: { $in: [id1, id2] } })).toBe(0);
    const notJson = await send('nope{', { id: svixId(), timestamp: ts, signature: 'v1,abc' });
    expect(notJson.status).toBe(400);
  });

  it('[TC-PRIV-015] email.delivered marks the delivery delivered; an identical redelivery is a no-op', async () => {
    const { delivery, providerMessageId } = await sentDelivery(testEmail('wh-delivered'));
    const { id, res } = sendSigned('email.delivered', providerMessageId);
    expect((await res).status).toBe(200);
    const stored = await EmailDelivery.findById(delivery._id).lean();
    expect(stored!.status).toBe('delivered');
    expect(stored!.deliveredAt).toBeInstanceOf(Date);
    expect(await EmailProviderEvent.findOne({ providerEventId: id }).lean()).toMatchObject({ signatureVerified: true, processingStatus: 'processed', eventType: 'email.delivered' });

    const replay = await sendSigned('email.delivered', providerMessageId, id).res;
    expect(replay.status).toBe(200);
    expect(replay.body.message).toBe('Event already processed');
    expect(await EmailProviderEvent.countDocuments({ providerEventId: id })).toBe(1);
  });

  it('[TC-PRIV-016] a bounce suppresses the address: later transactional mail to it is recorded as suppressed and never sent', async () => {
    const user = await createUser({ label: 'wh-bounce' });
    const { delivery, providerMessageId } = await sentDelivery(user.email);
    expect((await sendSigned('email.bounced', providerMessageId).res).status).toBe(200);
    expect((await EmailDelivery.findById(delivery._id).lean())!.status).toBe('bounced');
    expect(await EmailSuppression.findOne({ normalizedEmail: user.email }).lean()).toMatchObject({ reason: 'hard_bounce' });

    // A late "delivered" for the bounced message never overrides the bounce.
    expect((await sendSigned('email.delivered', providerMessageId).res).status).toBe(200);
    expect((await EmailDelivery.findById(delivery._id).lean())!.status).toBe('bounced');

    const forgot = await api().post('/api/v1/auth/forgot-password').send({ email: user.email });
    expect(forgot.status).toBe(200);
    expect(mail.to(user.email)).toHaveLength(0);
    expect(await EmailDelivery.findOne({ recipient: user.email, templateCode: EmailTemplateCode.PASSWORD_RESET, status: 'suppressed' }).lean()).not.toBeNull();
  });

  it('[TC-PRIV-017] a spam complaint suppresses the address; unknown event types and unknown messages are ignored', async () => {
    const { delivery, providerMessageId } = await sentDelivery(testEmail('wh-complaint'));
    expect((await sendSigned('email.complained', providerMessageId).res).status).toBe(200);
    expect((await EmailDelivery.findById(delivery._id).lean())!.status).toBe('complained');
    expect(await EmailSuppression.findOne({ normalizedEmail: delivery.recipient }).lean()).toMatchObject({ reason: 'complaint' });

    const other = await sentDelivery(testEmail('wh-other'));
    const opened = sendSigned('email.opened', other.providerMessageId);
    const ghost = sendSigned('email.delivered', 're_qa_does_not_exist');
    expect([(await opened.res).status, (await ghost.res).status]).toEqual([200, 200]);
    expect(await EmailProviderEvent.findOne({ providerEventId: opened.id }).lean()).toMatchObject({ processingStatus: 'ignored' });
    expect(await EmailProviderEvent.findOne({ providerEventId: ghost.id }).lean()).toMatchObject({ processingStatus: 'ignored' });
    expect((await EmailDelivery.findById(other.delivery._id).lean())!.status).toBe('sent');
  });
});
