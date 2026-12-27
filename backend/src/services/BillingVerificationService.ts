import { PaymentOrder } from '../models/PaymentOrder.model';
import { SETTLEABLE_STATUSES } from './BillingSettlementService';
import { getPaymentProvider } from '../payments';
import { billingSettlementService, SettlementResult } from './BillingSettlementService';
import { ApiError } from '../utils/ApiError';
import { BillingErrorCode } from '../constants/billing';
import { toProviderError } from './providerErrors';

export interface VerifyPaymentInput {
  paymentOrderId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}

/**
 * Frontend checkout-callback verification (PR-BILL-3). This endpoint's
 * input is NEVER trusted by itself — every field is cross-checked against
 * the server-owned PaymentOrder and, for amount/currency/capture status,
 * against a direct provider fetch. Only after all of that succeeds does it
 * hand off to BillingSettlementService — the same central path a webhook
 * delivery uses — so a duplicate call or a call racing a webhook never
 * grants entitlement twice.
 */
class BillingVerificationService {
  async verifyPayment(userId: string, input: VerifyPaymentInput): Promise<SettlementResult> {
    const order = await PaymentOrder.findOne({ _id: input.paymentOrderId, userId });
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }

    if (!order.providerOrderId || order.providerOrderId !== input.razorpayOrderId) {
      throw new ApiError(400, 'Payment order does not match', undefined, BillingErrorCode.PAYMENT_ORDER_MISMATCH);
    }

    if (order.status === 'paid') {
      // Idempotent replay of an already-settled payment — never re-verify/re-grant.
      return billingSettlementService.settleSuccessfulPayment(input.paymentOrderId, {
        providerPaymentId: order.providerPaymentId || input.razorpayPaymentId,
        source: 'verify',
      });
    }
    if (order.status === 'refunded' || order.status === 'partially_refunded') {
      throw new ApiError(400, 'This payment has already been refunded', undefined, BillingErrorCode.PAYMENT_ALREADY_SETTLED);
    }

    const provider = getPaymentProvider();
    if (!provider) {
      throw new ApiError(503, 'Payment provider is not configured', undefined, BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
    }

    const signatureValid = provider.verifyPaymentSignature({
      orderId: input.razorpayOrderId,
      paymentId: input.razorpayPaymentId,
      signature: input.razorpaySignature,
    });
    if (!signatureValid) {
      // Recorded for support; recoverable (QA-BL-048): the genuine callback or webhook can still settle it.
      await this.markAttemptFailed(order._id, 'SIGNATURE_INVALID', 'Payment signature verification failed');
      throw new ApiError(400, 'Payment verification failed', undefined, BillingErrorCode.PAYMENT_SIGNATURE_INVALID);
    }

    // Never trust the client-declared amount/currency — confirm directly
    // against the provider's own record of the payment.
    let providerPayment: Awaited<ReturnType<typeof provider.fetchPayment>>;
    try {
      providerPayment = await provider.fetchPayment(input.razorpayPaymentId);
    } catch (error) {
      throw toProviderError(error, 'fetchPayment');
    }
    if (providerPayment.orderId !== order.providerOrderId) {
      throw new ApiError(400, 'Payment order does not match', undefined, BillingErrorCode.PAYMENT_ORDER_MISMATCH);
    }
    if (providerPayment.amountPaise !== order.amountPaise || providerPayment.currency !== order.currency) {
      await this.markAttemptFailed(order._id, 'AMOUNT_MISMATCH', 'Payment amount or currency did not match the order');
      throw new ApiError(400, 'Payment verification failed', undefined, BillingErrorCode.PAYMENT_VERIFICATION_FAILED);
    }
    if (providerPayment.status === 'authorized') {
      // Authorized is not captured: the provider may still auto-refund it. Never grant entitlement on it
      // (QA-BL-048). The order stays open; the payment.captured webhook (or a later verify) settles it.
      await PaymentOrder.updateOne(
        { _id: order._id, status: { $in: ['created', 'provider_created'] } },
        { $set: { status: 'payment_pending' } }
      );
      throw new ApiError(409, 'Payment is authorized but not yet captured', undefined, BillingErrorCode.PAYMENT_PENDING_CAPTURE);
    }
    if (providerPayment.status !== 'captured') {
      await this.markAttemptFailed(order._id, String(providerPayment.status).slice(0, 100), 'Payment was not completed');
      throw new ApiError(400, 'Payment was not completed', undefined, BillingErrorCode.PAYMENT_FAILED);
    }

    return billingSettlementService.settleSuccessfulPayment(input.paymentOrderId, {
      providerPaymentId: providerPayment.id,
      source: 'verify',
    });
  }

  /** Records a failed attempt without ever touching a settled order (paid/refunded): conditional on a pre-settlement status. */
  private async markAttemptFailed(orderId: unknown, failureCode: string, failureMessage: string): Promise<void> {
    await PaymentOrder.updateOne(
      { _id: orderId as string, status: { $in: SETTLEABLE_STATUSES } },
      { $set: { status: 'failed', failureCode, failureMessage } }
    );
  }
}

export const billingVerificationService = new BillingVerificationService();
