/**
 * Super Admin interview-credit client for users (QA-5, QA-BL-141) and organizations (QA-BL-297).
 *
 * Calls the existing admin endpoints exactly as the backend defines them (backend/src/routes/admin.routes.ts,
 * guarded by `protect, authorize('admin')`):
 *  - GET  /admin/users/:userId/credits?page=&limit=                          balance + paginated ledger (limit 1-100)
 *  - POST /admin/users/:userId/credits/adjust                                { amount, reason, idempotencyKey }
 *  - GET  /admin/organizations/:organizationId/interview-credits?page=&limit=
 *  - POST /admin/organizations/:organizationId/interview-credits/adjust      { amount, reason, idempotencyKey }
 * Both adjust routes share one rule set (QA-BL-296): non-zero integer within +/-1,000,000, reason 5-300 characters
 * after trimming, idempotency key 8-200 characters. Each ledger row carries `actor`, the Super Admin who made it
 * (QA-BL-295), or null. Same conventions as AdminDashboard.tsx: plain axios with the Bearer token.
 */
import axios from 'axios';
import { API_BASE_URL } from '../config/api.config';
import type { CreditTransactionType } from './subscriptionApi';

/** Backend validation for both adjust routes: `reason` is trimmed and 5-300 characters. */
export const ADJUSTMENT_REASON_MIN = 5;
export const ADJUSTMENT_REASON_MAX = 300;
/** Backend validation for both adjust routes: the amount is within -1,000,000..1,000,000 (and not zero). */
export const ADJUSTMENT_AMOUNT_LIMIT = 1_000_000;

/** The Super Admin who recorded a ledger row (QA-BL-295); null for rows no administrator made. */
export interface AdminCreditActor {
  id: string;
  name?: string;
  email?: string;
}

export interface AdminCreditTransaction {
  type: CreditTransactionType;
  amount: number;
  balanceAfter: number;
  description?: string;
  referenceType?: string;
  createdAt: string;
  actor?: AdminCreditActor | null;
}

export interface AdminUserCredits {
  balance: number;
  page: number;
  limit: number;
  total: number;
  transactions: AdminCreditTransaction[];
}

export interface AdminCreditAdjustmentResult {
  type: CreditTransactionType;
  amount: number;
  balanceAfter: number;
  description?: string;
  createdAt: string;
}

const auth = (token: string | null) => ({ headers: { Authorization: `Bearer ${token}` } });

export async function getUserCreditsAdmin(
  token: string | null,
  userId: string,
  params: { page?: number; limit?: number } = {}
): Promise<AdminUserCredits> {
  const response = await axios.get<{ data: AdminUserCredits }>(
    `${API_BASE_URL}/admin/users/${encodeURIComponent(userId)}/credits`,
    { ...auth(token), params }
  );
  return response.data.data;
}

export async function adjustUserCreditsAdmin(
  token: string | null,
  userId: string,
  body: { amount: number; reason: string; idempotencyKey: string }
): Promise<AdminCreditAdjustmentResult> {
  const response = await axios.post<{ data: AdminCreditAdjustmentResult }>(
    `${API_BASE_URL}/admin/users/${encodeURIComponent(userId)}/credits/adjust`,
    body,
    auth(token)
  );
  return response.data.data;
}

export async function getOrganizationCreditsAdmin(
  token: string | null,
  organizationId: string,
  params: { page?: number; limit?: number } = {}
): Promise<AdminUserCredits> {
  const response = await axios.get<{ data: AdminUserCredits }>(
    `${API_BASE_URL}/admin/organizations/${encodeURIComponent(organizationId)}/interview-credits`,
    { ...auth(token), params }
  );
  return response.data.data;
}

export async function adjustOrganizationCreditsAdmin(
  token: string | null,
  organizationId: string,
  body: { amount: number; reason: string; idempotencyKey: string }
): Promise<AdminCreditAdjustmentResult> {
  const response = await axios.post<{ data: AdminCreditAdjustmentResult }>(
    `${API_BASE_URL}/admin/organizations/${encodeURIComponent(organizationId)}/interview-credits/adjust`,
    body,
    auth(token)
  );
  return response.data.data;
}

/** A fresh idempotency key (the backend requires 8-200 characters). */
export function newAdjustmentKey(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return `admin-ui-credit-${random}`;
}

/** Validation errors the backend returns as `{ message: 'Validation Error', errors: [{ field, message }] }`. */
export function adjustmentErrorMessage(err: unknown): string {
  const response = (err as { response?: { status?: number; data?: { message?: string; errors?: Array<{ message?: unknown }> } } } | null)
    ?.response;
  if (!response) {
    return 'The request did not complete. Check your connection and confirm again: a retry is applied at most once.';
  }
  const fieldMessages = (response.data?.errors || [])
    .map((e) => (typeof e?.message === 'string' ? e.message : ''))
    .filter(Boolean);
  if (fieldMessages.length > 0) return fieldMessages.join(' ');
  return response.data?.message || `The adjustment was refused (HTTP ${response.status ?? 'error'}).`;
}
