import crypto from 'crypto';
import { EmailDelivery, IEmailDelivery } from '../models/EmailDelivery.model';
import { EMAIL_SEND_LEASE_MS } from '../constants/email';
import { transactionalEmailService } from './TransactionalEmailService';

const BATCH_SIZE = 20;

/**
 * Minimal persistent retry/outbox worker for EmailDelivery (PR-COMM-6).
 * No queue/job infrastructure exists elsewhere in this codebase to reuse,
 * so this is a small, self-contained, DB-backed poller — compatible with a
 * future migration to a real job runner (it only ever touches
 * EmailDelivery's own status/nextAttemptAt fields).
 *
 * Concurrency safety: `claimNext` is a single atomic `findOneAndUpdate`
 * transitioning `queued -> sending`, filtered by `nextAttemptAt`. Even with
 * multiple app instances/processes calling `runOnce()` concurrently, only
 * one instance ever wins the claim for a given delivery row — Mongo
 * guarantees single-document update atomicity. No in-memory/process lock
 * is used or relied upon.
 */
class EmailRetryService {
  private running = false;

  /** Call on an interval (see server.ts) — safe to call again while a previous run is still in flight (it just no-ops). */
  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let i = 0; i < BATCH_SIZE; i++) {
        const claimed = await this.claimNext();
        if (!claimed) break;

        try {
          await transactionalEmailService.attemptSend(claimed);
        } catch (error) {
          // Defensive — attemptSend already catches provider errors
          // internally, so this only fires on a genuine bug. Never leave
          // the row stuck in 'sending'.
          console.error('[EmailRetryService] Unexpected error while attempting a queued send — requeuing', {
            deliveryId: claimed._id.toString(),
            error,
          });
          await EmailDelivery.updateOne(
            { _id: claimed._id, status: 'sending' },
            { $set: { status: 'queued', nextAttemptAt: new Date(Date.now() + 60 * 1000) }, $unset: { claimToken: 1, leaseExpiresAt: 1 } }
          );
        }
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * Claims one due delivery with a lease (QA-BL-070): a due 'queued' row first, otherwise a 'sending' row whose lease
   * expired — left behind by a worker (or an inline send) that crashed mid-attempt. Rows marked 'sending' before
   * leases existed count as expired once untouched for a full lease period. The interrupted attempt is counted; when
   * that exhausts maxAttempts the delivery is failed (content discarded) instead of being sent again.
   */
  private async claimNext(): Promise<IEmailDelivery | null> {
    for (;;) {
      const now = new Date();
      const lease = { claimToken: crypto.randomUUID(), leaseExpiresAt: new Date(now.getTime() + EMAIL_SEND_LEASE_MS) };

      const queued = await EmailDelivery.findOneAndUpdate(
        {
          status: 'queued',
          $or: [{ nextAttemptAt: { $lte: now } }, { nextAttemptAt: { $exists: false } }],
        },
        { $set: { status: 'sending', ...lease } },
        { new: true, sort: { nextAttemptAt: 1 } }
      ).select('+pendingContent');
      if (queued) return queued;

      const stale = await EmailDelivery.findOneAndUpdate(
        {
          status: 'sending',
          $or: [
            { leaseExpiresAt: { $lte: now } },
            { leaseExpiresAt: { $exists: false }, updatedAt: { $lte: new Date(now.getTime() - EMAIL_SEND_LEASE_MS) } },
          ],
        },
        { $set: lease, $inc: { attemptCount: 1 } },
        { new: true, sort: { leaseExpiresAt: 1 } }
      ).select('+pendingContent');
      if (!stale) return null;

      console.warn('[EmailRetryService] Reclaimed a delivery whose send lease expired', {
        deliveryId: stale._id.toString(),
        attemptCount: stale.attemptCount,
      });
      if (stale.attemptCount < stale.maxAttempts) return stale;

      await EmailDelivery.updateOne(
        { _id: stale._id, claimToken: lease.claimToken },
        {
          $set: {
            status: 'failed',
            failedAt: now,
            failureCode: 'LEASE_EXPIRED',
            failureMessage: 'The send attempt was interrupted and no attempts remain',
          },
          $unset: { claimToken: 1, leaseExpiresAt: 1, pendingContent: 1, nextAttemptAt: 1 },
        }
      );
      // Look for the next candidate.
    }
  }
}

export const emailRetryService = new EmailRetryService();
