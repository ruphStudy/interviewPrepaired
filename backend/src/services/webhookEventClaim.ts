import { Model } from 'mongoose';
import { ApiError } from '../utils/ApiError';

/**
 * Exactly-once processing of AUTHENTICATED provider webhook deliveries
 * (QA-BL-059). Only called after the signature and payload were verified,
 * so an unauthenticated request never writes anything and can never occupy
 * the de-duplication key of a genuine event.
 *
 * - First delivery: inserts the event row (unique provider + event id) and processes it.
 * - Redelivery of an event that was processed, ignored or permanently rejected: no-op.
 * - Redelivery of an event whose last attempt failed transiently, or whose
 *   attempt has been in flight longer than the lease (crash mid-processing):
 *   re-claimed atomically and processed again. Business handlers are
 *   themselves idempotent (settlement claim, keyed grants), so a re-run never
 *   grants twice.
 * - Rows written before this fix with signatureVerified=false (an
 *   unauthenticated request that got there first) are re-claimed by the
 *   genuine delivery.
 */
export const WEBHOOK_PROCESSING_LEASE_MS = 2 * 60 * 1000;

export type WebhookClaim<T> = { kind: 'claimed'; doc: T } | { kind: 'duplicate' } | { kind: 'in_flight' };

/** A permanent, non-retryable rejection of an authenticated event (e.g. amount mismatch). */
export class WebhookRejection extends Error {}

/** Client-side (4xx) and explicit rejections are permanent; anything else is a transient failure worth a redelivery. */
export function isPermanentWebhookFailure(error: unknown): boolean {
  if (error instanceof WebhookRejection) return true;
  if (error instanceof ApiError) return error.statusCode < 500;
  return false;
}

export async function claimWebhookEvent<T>(
  model: Model<T>,
  key: { provider: string; providerEventId: string },
  fields: Record<string, unknown>
): Promise<WebhookClaim<T>> {
  try {
    const doc = await model.create({
      ...key,
      ...fields,
      signatureVerified: true,
      processingStatus: 'received',
      attempts: 1,
    } as never);
    return { kind: 'claimed', doc: doc as unknown as T };
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
  }

  const staleBefore = new Date(Date.now() - WEBHOOK_PROCESSING_LEASE_MS);
  const reclaimed = await model.findOneAndUpdate(
    {
      ...key,
      $or: [
        { processingStatus: 'failed', retryable: { $ne: false } },
        { processingStatus: 'received', updatedAt: { $lt: staleBefore } },
        { signatureVerified: false },
      ],
    } as never,
    {
      $set: { ...fields, signatureVerified: true, processingStatus: 'received', retryable: true },
      $unset: { failureReason: 1 },
      $inc: { attempts: 1 },
    } as never,
    { new: true }
  );
  if (reclaimed) return { kind: 'claimed', doc: reclaimed as unknown as T };

  const existing = (await model.findOne(key as never).lean()) as { processingStatus?: string } | null;
  return existing?.processingStatus === 'received' ? { kind: 'in_flight' } : { kind: 'duplicate' };
}
