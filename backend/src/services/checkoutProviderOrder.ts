import crypto from 'crypto';
import { Types } from 'mongoose';
import { PaymentOrder, IPaymentOrder, PaymentOrderStatus } from '../models/PaymentOrder.model';
import { getPaymentProvider } from '../payments';
import { ApiError } from '../utils/ApiError';
import { BillingErrorCode } from '../constants/billing';
import { toProviderError } from './providerErrors';

/**
 * Shared provider-order handling for user and organization checkout
 * (QA-BL-060 and audit findings 11/12).
 *
 * Exactly one request creates the provider order for a PaymentOrder: it
 * claims the order atomically, calls the provider and stores the id under
 * its claim. A concurrent request with the same idempotency key (double
 * click, second tab, client retry) waits for that id instead of creating a
 * second provider order whose payment could never be matched.
 */

export const USABLE_STATUSES: PaymentOrderStatus[] = ['created', 'provider_created', 'payment_pending'];
export const RETRYABLE_STATUSES: PaymentOrderStatus[] = ['failed', 'cancelled', 'expired'];
/** Statuses that end a checkout for its idempotency key: never reopened with a new provider order. */
export const SETTLED_STATUSES: PaymentOrderStatus[] = ['paid', 'refunded', 'partially_refunded'];

/** A claim older than this belongs to a request that crashed or hung; another request may take over. */
export const PROVIDER_ORDER_CLAIM_TTL_MS = 30_000;
/** How long a concurrent request waits for the claiming request's provider order before answering 409. */
export const PROVIDER_ORDER_WAIT_MS = 8_000;
const WAIT_STEP_MS = 50;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function assertNotSettled(order: IPaymentOrder): void {
  if (SETTLED_STATUSES.includes(order.status)) {
    throw new ApiError(400, 'This purchase has already been completed', undefined, BillingErrorCode.PAYMENT_ALREADY_SETTLED);
  }
}

/**
 * A failed/cancelled/expired order retried with the same key gets a fresh
 * provider order. The reset is conditional on the status this call read, so
 * it can never overwrite a payment that settled meanwhile, and the old
 * provider order id is kept so a late capture on it still finds this order.
 * Returns the current order (re-read when the reset lost a race).
 */
export async function resetForRetryIfNeeded(existing: IPaymentOrder, receiptPrefix: string): Promise<IPaymentOrder> {
  if (!RETRYABLE_STATUSES.includes(existing.status)) return existing;
  const update: Record<string, unknown> = {
    $set: { status: 'created', receiptReference: `${receiptPrefix}_${crypto.randomBytes(10).toString('hex')}` },
    $unset: { providerOrderId: 1, providerPaymentId: 1, failureCode: 1, failureMessage: 1, providerOrderClaim: 1 },
  };
  if (existing.providerOrderId) {
    update.$addToSet = { previousProviderOrderIds: existing.providerOrderId };
  }
  const reset = await PaymentOrder.findOneAndUpdate({ _id: existing._id, status: existing.status }, update, { new: true });
  if (reset) return reset;
  const current = await PaymentOrder.findById(existing._id);
  if (!current) throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
  assertNotSettled(current);
  return current;
}

/**
 * Returns the order with its provider order id, creating the provider order
 * at most once per attempt. `notes` are sent to the provider.
 */
export async function ensureProviderOrderOnce(order: IPaymentOrder, notes: Record<string, string>): Promise<IPaymentOrder> {
  if (order.providerOrderId && USABLE_STATUSES.includes(order.status)) return order;

  const provider = getPaymentProvider();
  if (!provider) {
    throw new ApiError(503, 'Payment provider is not configured', undefined, BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
  }

  const deadline = Date.now() + PROVIDER_ORDER_WAIT_MS;
  for (;;) {
    const token = crypto.randomBytes(12).toString('hex');
    const now = new Date();
    const claimed = await PaymentOrder.findOneAndUpdate(
      {
        _id: order._id,
        status: 'created',
        providerOrderId: { $exists: false },
        $or: [{ providerOrderClaim: { $exists: false } }, { 'providerOrderClaim.at': { $lt: new Date(now.getTime() - PROVIDER_ORDER_CLAIM_TTL_MS) } }],
      },
      { $set: { providerOrderClaim: { token, at: now } } },
      { new: true }
    );

    if (claimed) {
      let providerOrderId: string;
      try {
        const providerOrder = await provider.createOrder({
          amountPaise: claimed.amountPaise,
          currency: claimed.currency,
          receipt: claimed.receiptReference,
          notes: { paymentOrderId: (claimed._id as Types.ObjectId).toString(), ...notes },
        });
        providerOrderId = providerOrder.id;
      } catch (error) {
        // Provider error or timeout: release the claim so the next attempt can
        // create the order. Nothing was stored, so no payment can reference it
        // through this order (the client never received its id).
        await PaymentOrder.updateOne({ _id: claimed._id, 'providerOrderClaim.token': token }, { $unset: { providerOrderClaim: 1 } });
        throw toProviderError(error, 'createOrder');
      }
      const stored = await PaymentOrder.findOneAndUpdate(
        { _id: claimed._id, 'providerOrderClaim.token': token, status: 'created' },
        { $set: { providerOrderId, status: 'provider_created' }, $unset: { providerOrderClaim: 1 } },
        { new: true }
      );
      if (stored) return stored;
      // Our claim was taken over (we exceeded the claim TTL): use whatever the order holds now.
    }

    const current = await PaymentOrder.findById(order._id);
    if (!current) throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    if (current.providerOrderId && USABLE_STATUSES.includes(current.status)) return current;
    assertNotSettled(current);
    if (current.status !== 'created') {
      throw new ApiError(409, `This checkout can no longer be used (status "${current.status}")`, undefined, BillingErrorCode.CHECKOUT_IN_PROGRESS);
    }
    if (Date.now() >= deadline) {
      throw new ApiError(409, 'This checkout is still being prepared. Please retry in a moment.', undefined, BillingErrorCode.CHECKOUT_IN_PROGRESS);
    }
    // Another request holds the claim: wait for its provider order id.
    // eslint-disable-next-line no-await-in-loop
    await sleep(WAIT_STEP_MS);
  }
}
