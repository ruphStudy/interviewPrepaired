import { Types } from 'mongoose';
import { PaymentOrder, IPaymentOrder, PaymentPurchaseType } from '../models/PaymentOrder.model';
import { User } from '../models/user.model';
import { ApiError } from '../utils/ApiError';
import { BillingErrorCode } from '../constants/billing';
import { resolvePlanDisplayNames, PlanDisplayNames } from './planDisplayName';
import { BILLING_MERCHANT_DISPLAY_NAME, BILLING_RECEIPT_DOCUMENT_LABEL, BILLING_GST_CONFIGURED } from '../constants/billingReceipt';

export interface SafePaymentOrder {
  id: string;
  // Widened to the full PaymentOrder purchaseType union for type
  // compatibility with the shared model — B2C rows (this service only ever
  // queries by userId) are always 'subscription' | 'credit_pack' at runtime.
  purchaseType: PaymentPurchaseType;
  planCode?: string;
  creditPackCode?: string;
  /** QA-BL-238: catalog display name of planCode / creditPackCode, when the catalog has one. */
  planName?: string;
  creditPackName?: string;
  amountPaise: number;
  currency: string;
  status: string;
  receiptReference: string;
  providerPaymentId?: string;
  failureCode?: string;
  failureMessage?: string;
  paidAt?: Date;
  cancelledAt?: Date;
  refundedAt?: Date;
  createdAt: Date;
}

export interface PaginatedOrders {
  orders: SafePaymentOrder[];
  page: number;
  limit: number;
  total: number;
}

/**
 * Read-only order history/detail/receipt (PR-BILL-7). Every mapper here is
 * an explicit allow-list — provider secrets, raw signatures, raw webhook
 * payloads, and internal `metadata` are never included, by construction
 * (they are simply never read off the document).
 */
class BillingOrderService {
  toSafeOrder(order: IPaymentOrder, names?: PlanDisplayNames): SafePaymentOrder {
    return {
      id: (order._id as Types.ObjectId).toString(),
      purchaseType: order.purchaseType,
      planCode: order.planCode,
      creditPackCode: order.creditPackCode,
      planName: order.planCode ? names?.planNames.get(order.planCode) : undefined,
      creditPackName: order.creditPackCode ? names?.creditPackNames.get(order.creditPackCode) : undefined,
      amountPaise: order.amountPaise,
      currency: order.currency,
      status: order.status,
      receiptReference: order.receiptReference,
      providerPaymentId: order.providerPaymentId,
      failureCode: order.failureCode,
      failureMessage: order.failureMessage,
      paidAt: order.paidAt,
      cancelledAt: order.cancelledAt,
      refundedAt: order.refundedAt,
      createdAt: order.createdAt,
    };
  }

  async listOrders(userId: string, options: { page?: number; limit?: number } = {}): Promise<PaginatedOrders> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const page = Math.max(options.page ?? 1, 1);

    const [orders, total] = await Promise.all([
      PaymentOrder.find(personalOrders(userId))
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      PaymentOrder.countDocuments(personalOrders(userId)),
    ]);

    const names = await resolvePlanDisplayNames({
      planCodes: orders.map((o) => o.planCode),
      creditPackCodes: orders.map((o) => o.creditPackCode),
    });
    return { orders: orders.map((o) => this.toSafeOrder(o, names)), page, limit, total };
  }

  /** QA-BL-238: one order with its plan / credit-pack display names resolved. */
  async toSafeOrderWithNames(order: IPaymentOrder): Promise<SafePaymentOrder> {
    const names = await resolvePlanDisplayNames({ planCodes: [order.planCode], creditPackCodes: [order.creditPackCode] });
    return this.toSafeOrder(order, names);
  }

  /**
   * Exact owner only — a mismatch is a 404, never leaking whether the order
   * exists for a different user. Personal orders only (QA-BL-093): an
   * organization purchase belongs to the organization's billing, not to the
   * personal history of the member who placed it (who may since have left).
   */
  async getOwnedOrder(userId: string, orderId: string): Promise<IPaymentOrder> {
    const order = await PaymentOrder.findOne({ _id: orderId, ...personalOrders(userId) });
    if (!order) {
      throw new ApiError(404, 'Payment order not found', undefined, BillingErrorCode.PAYMENT_ORDER_NOT_FOUND);
    }
    return order;
  }

  async getReceipt(userId: string, orderId: string): Promise<Record<string, unknown>> {
    const order = await this.getOwnedOrder(userId, orderId);
    if (order.status !== 'paid' && order.status !== 'refunded' && order.status !== 'partially_refunded') {
      throw new ApiError(400, 'A receipt is only available for a completed payment');
    }

    const [user, names] = await Promise.all([
      User.findById(userId).select('name email'),
      resolvePlanDisplayNames({ planCodes: [order.planCode], creditPackCodes: [order.creditPackCode] }),
    ]);

    return {
      documentLabel: BILLING_RECEIPT_DOCUMENT_LABEL,
      gstConfigured: BILLING_GST_CONFIGURED,
      merchant: { name: BILLING_MERCHANT_DISPLAY_NAME },
      receiptNumber: order.receiptReference,
      paymentDate: order.paidAt,
      customer: { name: user?.name, email: user?.email },
      purchase: {
        type: order.purchaseType,
        planCode: order.planCode,
        creditPackCode: order.creditPackCode,
        planName: order.planCode ? names.planNames.get(order.planCode) : undefined,
        creditPackName: order.creditPackCode ? names.creditPackNames.get(order.creditPackCode) : undefined,
      },
      amountPaise: order.amountPaise,
      currency: order.currency,
      paymentReference: order.providerPaymentId,
      paymentStatus: order.status,
    };
  }
}

export const billingOrderService = new BillingOrderService();

/** A user's PERSONAL orders (legacy rows without buyerType are personal). */
function personalOrders(userId: string) {
  return { userId, buyerType: { $ne: 'organization' as const } };
}
