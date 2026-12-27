/**
 * QA Phase 2, group A: the transactional-email retry worker (EmailRetryService.runOnce, scheduled by worker.ts and
 * server.ts). The dev-console email provider is replaced at its sendEmail boundary only; TransactionalEmailService,
 * EmailRetryService and the EmailDelivery model run for real. Nothing is ever delivered.
 */
import { api } from '../helpers/app';
import { authHeader, testEmail } from '../helpers/factories';
import { DevConsoleEmailProvider } from '../../../src/emails/DevConsoleEmailProvider';
import type { SendEmailParams, SendEmailResult } from '../../../src/emails/EmailProvider';
import { transactionalEmailService } from '../../../src/services/TransactionalEmailService';
import { emailRetryService } from '../../../src/services/EmailRetryService';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { EmailSuppression } from '../../../src/models/EmailSuppression.model';
import { EmailTemplateCode, EmailSuppressionReason } from '../../../src/constants/email';
import { ADMIN_BASE, createSuperAdmin } from '../admin/fixtures';
import { Types } from 'mongoose';

type Outcome = 'accept' | 'transient' | 'permanent' | 'throw';
let script: Outcome[] = [];
let sent: SendEmailParams[] = [];

beforeEach(() => {
  script = [];
  sent = [];
  jest.spyOn(DevConsoleEmailProvider.prototype, 'sendEmail').mockImplementation(async (params: SendEmailParams): Promise<SendEmailResult> => {
    const outcome = script.shift() ?? 'accept';
    if (outcome === 'throw') throw new Error('QA provider socket hang up');
    if (outcome === 'accept') {
      sent.push(params);
      return { provider: 'dev-console', providerMessageId: `qa-${sent.length}`, accepted: true, status: 'accepted' };
    }
    return {
      provider: 'dev-console',
      accepted: false,
      status: 'rejected',
      failureCode: outcome === 'transient' ? 'QA_RATE_LIMITED' : 'QA_INVALID_RECIPIENT',
      failureMessage: `QA ${outcome} failure`,
      transient: outcome === 'transient',
    };
  });
});
afterEach(() => jest.restoreAllMocks());

let n = 0;
async function send(to: string) {
  n += 1;
  return transactionalEmailService.sendTransactionalEmail({
    to,
    templateCode: EmailTemplateCode.PASSWORD_RESET,
    subject: `QA retry ${n}`,
    html: `<p>QA body ${n}</p>`,
    text: `QA body ${n}`,
    idempotencyKey: `qa-ops-email:${n}:${to}`,
  });
}

async function makeDue(id: unknown): Promise<void> {
  await EmailDelivery.updateOne({ _id: id as Types.ObjectId }, { $set: { nextAttemptAt: new Date(Date.now() - 1000) } });
}

describe('Transactional email retry worker', () => {
  it('[TC-OPS-EML-001] a transient provider rejection queues a retry with backoff; the worker sends it once due and clears the stored content', async () => {
    const to = testEmail('retry-ok');
    script = ['transient'];
    const delivery = await send(to);
    expect(delivery).toMatchObject({ status: 'queued', attemptCount: 1, failureCode: 'QA_RATE_LIMITED' });
    expect(delivery.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 50_000);

    await emailRetryService.runOnce();
    expect(sent).toHaveLength(0);
    expect((await EmailDelivery.findById(delivery._id))!.status).toBe('queued');

    await makeDue(delivery._id);
    await emailRetryService.runOnce();
    const stored = await EmailDelivery.findById(delivery._id).select('+pendingContent');
    expect(stored).toMatchObject({ status: 'sent', attemptCount: 2, providerMessageId: 'qa-1' });
    expect(stored!.failureCode).toBeUndefined();
    expect(stored!.pendingContent).toBeUndefined();
    expect(sent.map((m) => m.to)).toEqual([to]);
    expect(sent[0].text).toContain('QA body');
  });

  it('[TC-OPS-EML-002] a permanent rejection fails at once without retry; a thrown provider error is treated as transient', async () => {
    script = ['permanent'];
    const bad = await send(testEmail('retry-permanent'));
    expect(bad).toMatchObject({ status: 'failed', attemptCount: 1, failureCode: 'QA_INVALID_RECIPIENT' });
    expect(bad.failedAt).toBeInstanceOf(Date);
    expect((await EmailDelivery.findById(bad._id).select('+pendingContent'))!.pendingContent).toBeUndefined();

    script = ['throw'];
    const flaky = await send(testEmail('retry-throw'));
    expect(flaky).toMatchObject({ status: 'queued', attemptCount: 1, failureCode: 'PROVIDER_EXCEPTION' });
  });

  it('[TC-OPS-EML-003] after five transient failures the delivery is failed for good and the worker never picks it up again', async () => {
    const to = testEmail('retry-exhaust');
    script = ['transient', 'transient', 'transient', 'transient', 'transient'];
    const delivery = await send(to);
    for (let i = 0; i < 4; i++) {
      await makeDue(delivery._id);
      await emailRetryService.runOnce();
    }
    const stored = await EmailDelivery.findById(delivery._id);
    expect(stored).toMatchObject({ status: 'failed', attemptCount: 5 });
    expect(stored!.nextAttemptAt).toBeUndefined();
    await EmailDelivery.updateOne({ _id: delivery._id }, { $set: { nextAttemptAt: new Date(0) } });
    await emailRetryService.runOnce();
    expect((await EmailDelivery.findById(delivery._id))!.attemptCount).toBe(5);
    expect(sent).toHaveLength(0);
  });

  it('[TC-OPS-EML-004] a suppressed address is recorded as suppressed and never sent', async () => {
    const to = testEmail('retry-suppressed');
    await EmailSuppression.create({ normalizedEmail: to, reason: EmailSuppressionReason.HARD_BOUNCE });
    const delivery = await send(to.toUpperCase());
    expect(delivery).toMatchObject({ status: 'suppressed', attemptCount: 0, recipient: to });
    await emailRetryService.runOnce();
    expect(sent).toHaveLength(0);
  });

  it('[TC-OPS-EML-005] overlapping worker ticks send a due delivery exactly once', async () => {
    script = ['transient'];
    const delivery = await send(testEmail('retry-overlap'));
    await makeDue(delivery._id);
    await Promise.all([emailRetryService.runOnce(), emailRetryService.runOnce()]);
    expect(sent).toHaveLength(1);
    expect((await EmailDelivery.findById(delivery._id))!.attemptCount).toBe(2);
  });

  it('[TC-OPS-EML-006] the admin delivery console reflects retry state: failure code while queued, then sent', async () => {
    const { token } = await createSuperAdmin();
    script = ['transient'];
    const delivery = await send(testEmail('retry-console'));
    const queued = await api().get(`${ADMIN_BASE}/email-deliveries/${delivery._id}`).set(authHeader(token));
    expect(queued.body.data).toMatchObject({ status: 'queued', attemptCount: 1, failureCode: 'QA_RATE_LIMITED', failureMessage: 'QA transient failure' });
    await makeDue(delivery._id);
    await emailRetryService.runOnce();
    const done = await api().get(`${ADMIN_BASE}/email-deliveries/${delivery._id}`).set(authHeader(token));
    expect(done.body.data).toMatchObject({ status: 'sent', attemptCount: 2 });
    expect(done.body.data.failureCode).toBeUndefined();
  });
});
