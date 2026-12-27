import { ApiError } from '../utils/ApiError';
import { BillingErrorCode } from '../constants/billing';
import { logError } from '../middleware/logger';

/**
 * QA-BL-083: a failure of a payment-provider call (network error, timeout,
 * gateway 5xx, rejected request) is reported as a provider error with a
 * stable code — never an unhandled 500 — and never echoes the provider's own
 * error text (it can carry internal details). The original error is logged.
 * An ApiError raised by our own code is passed through unchanged.
 */
export function toProviderError(error: unknown, operation: 'createOrder' | 'fetchPayment' | 'refundPayment'): ApiError {
  if (error instanceof ApiError) return error;
  const detail = error instanceof Error ? error.message : JSON.stringify(error)?.slice(0, 300);
  logError('[PaymentProvider] Provider call failed', { operation, error: String(detail).slice(0, 300) });
  if (operation === 'refundPayment') {
    return new ApiError(502, 'The payment provider could not process the refund. Nothing was refunded; try again later.', undefined, BillingErrorCode.PAYMENT_PROVIDER_ERROR);
  }
  return new ApiError(503, 'The payment provider is temporarily unavailable. Please try again shortly.', undefined, BillingErrorCode.PAYMENT_PROVIDER_UNAVAILABLE);
}
