/**
 * Group E (QA Phase 2) fixtures for organization, billing and credit tests.
 *
 * Payments: the product resolves its provider through `getPaymentProvider()`
 * (src/payments/index.ts), which returns null under the QA guard because the
 * Razorpay keys are blanked. `installFakePaymentGateway()` makes that factory
 * return a real `RazorpayPaymentProvider` built with throwaway, test-only
 * strings, and replaces only its NETWORK methods (createOrder / fetchPayment /
 * fetchOrder / refundPayment) with in-memory fakes. Signature verification is
 * the real HMAC code, so tests sign callbacks and webhooks exactly as Razorpay
 * would. No request ever leaves the process and no real payment is possible.
 */
import crypto from 'crypto';
import * as payments from '../../../src/payments';
import { RazorpayPaymentProvider } from '../../../src/payments/RazorpayPaymentProvider';
import type { ProviderOrder, ProviderPayment, CreateOrderParams } from '../../../src/payments';
import { api } from '../helpers/app';
import { authHeader, createUser, createOrganization, addMember, tokenFor, OrganizationOptions } from '../helpers/factories';
import type { IUser } from '../../../src/models/user.model';
import type { IOrganization } from '../../../src/models/Organization.model';
import type { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

// Throwaway values that only ever exist inside this test process. Not credentials.
const FAKE_KEY_ID = 'rzp_test_qa_fake_gateway';
const FAKE_KEY_SECRET = 'qa-fake-key-secret-not-a-credential';
const FAKE_WEBHOOK_SECRET = 'qa-fake-webhook-secret-not-a-credential';

export interface FakePaymentGateway {
  provider: RazorpayPaymentProvider;
  createOrder: jest.SpyInstance<Promise<ProviderOrder>, [CreateOrderParams]>;
  fetchPayment: jest.SpyInstance<Promise<ProviderPayment>, [string]>;
  /** Provider orders created so far, by provider order id. */
  orders: Map<string, ProviderOrder>;
  /** Simulates the customer paying a provider order; returns the checkout callback fields. */
  pay(
    providerOrderId: string,
    overrides?: Partial<Pick<ProviderPayment, 'amountPaise' | 'currency' | 'status'>>
  ): { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
  /** Signs a raw webhook body as Razorpay would. */
  signWebhook(rawBody: string): string;
  restore(): void;
}

export function installFakePaymentGateway(): FakePaymentGateway {
  const provider = new RazorpayPaymentProvider({ keyId: FAKE_KEY_ID, keySecret: FAKE_KEY_SECRET, webhookSecret: FAKE_WEBHOOK_SECRET });
  const orders = new Map<string, ProviderOrder>();
  const paymentsById = new Map<string, ProviderPayment>();
  let n = 0;

  const createOrder = jest.spyOn(provider, 'createOrder').mockImplementation(async (params: CreateOrderParams) => {
    n += 1;
    const order: ProviderOrder = { id: `order_qa${Date.now().toString(36)}${n}`, amountPaise: params.amountPaise, currency: params.currency, status: 'created' };
    orders.set(order.id, order);
    return order;
  });
  const fetchPayment = jest.spyOn(provider, 'fetchPayment').mockImplementation(async (paymentId: string) => {
    const payment = paymentsById.get(paymentId);
    if (!payment) throw new Error('QA fake gateway: unknown payment');
    return payment;
  });
  jest.spyOn(provider, 'fetchOrder').mockImplementation(async (orderId: string) => {
    const order = orders.get(orderId);
    if (!order) throw new Error('QA fake gateway: unknown order');
    return order;
  });
  jest.spyOn(provider, 'refundPayment').mockRejectedValue(new Error('QA fake gateway: refunds are not simulated'));
  const factory = jest.spyOn(payments, 'getPaymentProvider').mockReturnValue(provider);

  return {
    provider,
    createOrder,
    fetchPayment,
    orders,
    pay(providerOrderId, overrides = {}) {
      const order = orders.get(providerOrderId);
      if (!order) throw new Error(`QA fake gateway: no provider order ${providerOrderId}`);
      n += 1;
      const paymentId = `pay_qa${Date.now().toString(36)}${n}`;
      paymentsById.set(paymentId, {
        id: paymentId,
        orderId: providerOrderId,
        amountPaise: overrides.amountPaise ?? order.amountPaise,
        currency: overrides.currency ?? order.currency,
        status: overrides.status ?? 'captured',
      });
      const signature = crypto.createHmac('sha256', FAKE_KEY_SECRET).update(`${providerOrderId}|${paymentId}`).digest('hex');
      return { razorpay_order_id: providerOrderId, razorpay_payment_id: paymentId, razorpay_signature: signature };
    },
    signWebhook(rawBody: string) {
      return crypto.createHmac('sha256', FAKE_WEBHOOK_SECRET).update(rawBody).digest('hex');
    },
    restore() {
      factory.mockRestore();
      createOrder.mockRestore();
      fetchPayment.mockRestore();
    },
  };
}

export interface Staff {
  user: IUser;
  token: string;
  member: IOrganizationMember;
}

export interface OrgWithStaff {
  organization: IOrganization;
  owner: IUser;
  ownerToken: string;
  ownerMember: IOrganizationMember;
  staff(role: OrganizationMemberRole, label?: string): Promise<Staff>;
}

/** An organization plus a helper that adds a staff member with a real session. */
export async function orgWithStaff(options: OrganizationOptions = {}): Promise<OrgWithStaff> {
  const { organization, owner, ownerMember } = await createOrganization(options);
  const ownerToken = await tokenFor(owner);
  return {
    organization,
    owner,
    ownerToken,
    ownerMember,
    async staff(role: OrganizationMemberRole, label = role) {
      const user = await createUser({ label: `${label}-staff` });
      const member = await addMember(organization, user, role);
      return { user, token: await tokenFor(user), member };
    },
  };
}

export const orgUrl = (organization: IOrganization, path = ''): string => `/api/v1/organizations/${organization._id}${path}`;

/** Shorthand for an authenticated request against the real app. */
export const as = (token: string) => ({
  get: (url: string) => api().get(url).set(authHeader(token)),
  post: (url: string, body: object = {}) => api().post(url).set(authHeader(token)).send(body),
  put: (url: string, body: object = {}) => api().put(url).set(authHeader(token)).send(body),
  patch: (url: string, body: object = {}) => api().patch(url).set(authHeader(token)).send(body),
  delete: (url: string) => api().delete(url).set(authHeader(token)),
});

/** A unique, valid billing idempotency key (8-200 chars). */
let keyCounter = 0;
export const idemKey = (label = 'qa'): string => `${label}-idem-${Date.now().toString(36)}-${(keyCounter += 1)}`;

/** Field names reported by the validation middleware (`errors[].field`). */
export const errorFields = (res: { body: { errors?: Array<{ field: string }> } }): string[] => (res.body.errors ?? []).map((e) => e.field);
