/**
 * Group A (Super Admin, operations) fixtures for QA Phase 2.
 *
 * Seeds records through the real Mongoose models (validators and indexes
 * apply). Only used inside the per-file in-memory database.
 */
import { Types } from 'mongoose';
import { Interview, IInterview } from '../../../src/models/interview.model';
import { IUser } from '../../../src/models/user.model';
import { PaymentOrder, IPaymentOrder } from '../../../src/models/PaymentOrder.model';
import { createUserWithToken } from '../helpers/factories';
import * as payments from '../../../src/payments';
import type { PaymentProvider, ProviderRefund, RefundPaymentParams } from '../../../src/payments';

export const ADMIN_BASE = '/api/v1/admin';

/** A Super Admin (User.role 'admin') with a real session token. */
export async function createSuperAdmin(label = 'super-admin'): Promise<{ user: IUser; token: string }> {
  return createUserWithToken({ label, role: 'admin' });
}

export interface SeedInterviewOptions {
  topic?: string;
  difficulty?: 'beginner' | 'intermediate' | 'advanced' | 'expert';
  status?: 'created' | 'in-progress' | 'paused' | 'completed' | 'evaluated';
  averageOverallScore?: number;
  createdAt?: Date;
  totalQuestions?: number;
}

/** A B2C interview row owned by `user`; with `averageOverallScore` it carries a valid final report. */
export async function seedInterview(user: IUser, options: SeedInterviewOptions = {}): Promise<IInterview> {
  const doc: Record<string, unknown> = {
    userId: user._id,
    topic: options.topic ?? 'QA Node.js fundamentals',
    difficulty: options.difficulty ?? 'intermediate',
    experienceYears: 2,
    totalQuestions: options.totalQuestions ?? 3,
    currentQuestion: 1,
    status: options.status ?? 'in-progress',
  };
  if (options.averageOverallScore !== undefined) {
    doc.finalReport = {
      overallScore: options.averageOverallScore,
      averageOverallScore: options.averageOverallScore,
      summary: 'Deterministic QA final report summary used only by the Phase 2 admin analytics tests.',
      recommendations: ['Practise more system design questions.'],
    };
  }
  const interview = await Interview.create(doc);
  if (options.createdAt) {
    await Interview.collection.updateOne({ _id: interview._id }, { $set: { createdAt: options.createdAt } });
  }
  return interview;
}

export interface SeedOrderOptions {
  status?: IPaymentOrder['status'];
  purchaseType?: IPaymentOrder['purchaseType'];
  creditPackCode?: string;
  planCode?: string;
  amountPaise?: number;
  providerPaymentId?: string | null;
  providerOrderId?: string | null;
  refundedAmountPaise?: number;
}

let orderCounter = 0;

/** A B2C payment order as checkout + verification would leave it (no real provider call). */
export async function seedPaymentOrder(user: IUser, options: SeedOrderOptions = {}): Promise<IPaymentOrder> {
  orderCounter += 1;
  const n = `${Date.now().toString(36)}${orderCounter}`;
  return PaymentOrder.create({
    userId: user._id,
    buyerType: 'user',
    purchaseType: options.purchaseType ?? 'credit_pack',
    creditPackCode: options.purchaseType === 'subscription' ? undefined : options.creditPackCode,
    planCode: options.planCode,
    amountPaise: options.amountPaise ?? 49900,
    currency: 'INR',
    provider: 'razorpay',
    providerOrderId: options.providerOrderId === null ? undefined : options.providerOrderId ?? `order_qa_${n}`,
    providerPaymentId: options.providerPaymentId === null ? undefined : options.providerPaymentId ?? `pay_qa_${n}`,
    status: options.status ?? 'paid',
    paidAt: (options.status ?? 'paid') === 'paid' ? new Date() : undefined,
    refundedAmountPaise: options.refundedAmountPaise,
    idempotencyKey: `qa-order-${n}`,
    receiptReference: `qa-receipt-${n}`,
  });
}

export interface FakeProviderState {
  refunds: RefundPaymentParams[];
  orderStatus: string;
  paymentStatus: string;
  failRefund: boolean;
  refundDelayMs: number;
}

/**
 * Replaces ONLY the payment provider factory (the provider boundary) with an
 * in-memory fake. Business services (BillingAdminService etc.) stay real.
 */
export function installFakePaymentProvider(initial: Partial<FakeProviderState> = {}): { state: FakeProviderState; restore: () => void } {
  const state: FakeProviderState = {
    refunds: [],
    orderStatus: 'paid',
    paymentStatus: 'captured',
    failRefund: false,
    refundDelayMs: 0,
    ...initial,
  };
  let refundN = 0;
  const provider: PaymentProvider = {
    name: 'razorpay',
    publicKeyId: 'rzp_test_qa_fake',
    createOrder: async (params) => ({ id: 'order_qa_fake', amountPaise: params.amountPaise, currency: params.currency, status: 'created' }),
    verifyPaymentSignature: () => false,
    verifyWebhookSignature: () => false,
    fetchPayment: async (paymentId) => ({ id: paymentId, orderId: 'order_qa_fake', amountPaise: 49900, currency: 'INR', status: state.paymentStatus }),
    fetchOrder: async (orderId) => ({ id: orderId, amountPaise: 49900, currency: 'INR', status: state.orderStatus }),
    refundPayment: async (params): Promise<ProviderRefund> => {
      if (state.refundDelayMs) await new Promise((r) => setTimeout(r, state.refundDelayMs));
      if (state.failRefund) throw new Error('QA provider refund failure');
      state.refunds.push(params);
      refundN += 1;
      return { id: `rfnd_qa_${refundN}`, paymentId: params.paymentId, amountPaise: params.amountPaise ?? 49900, status: 'processed' };
    },
  };
  const spy = jest.spyOn(payments, 'getPaymentProvider').mockReturnValue(provider);
  return { state, restore: () => spy.mockRestore() };
}

export const oid = (): string => new Types.ObjectId().toString();
