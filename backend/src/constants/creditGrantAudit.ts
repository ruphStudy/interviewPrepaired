/**
 * QA-BL-441 (QA-6C2 approved policy): every AUTOMATED interview-credit grant — contract activation, payment settlement,
 * subscription plan grants and automatic refunds — is audited on its own ledger row (`metadata.grantAudit`) with a
 * fixed system actor (never a user id), the grant source, the transaction reference and a reason. The ledger row is
 * written exactly once per idempotency key by the credit services' claim + unique {owner, idempotencyKey} index, so the
 * audit record is exactly-once with the grant itself and a replayed webhook, settlement or activation adds neither
 * credits nor a second audit record. Manual grants (Super Admin) are audited in FinancialAdjustmentAudit instead.
 */
export const SYSTEM_CREDIT_GRANT_ACTORS = ['contract_activation', 'payment_settlement', 'subscription_plan_grant', 'interview_refund'] as const;
export type SystemCreditGrantActor = (typeof SYSTEM_CREDIT_GRANT_ACTORS)[number];

export const SYSTEM_CREDIT_GRANT_SOURCES = [
  'organization_contract',
  'organization_credit_pack_payment',
  'credit_pack_payment',
  'subscription_plan',
  'free_starter_plan',
  'interview_start_failure',
  'institute_assignment_start_failure',
] as const;
export type SystemCreditGrantSource = (typeof SYSTEM_CREDIT_GRANT_SOURCES)[number];

export type SystemCreditGrantReferenceType = 'contract' | 'payment_order' | 'subscription' | 'interview' | 'assignment';

export interface SystemCreditGrantAudit {
  actorType: 'system';
  actor: SystemCreditGrantActor;
  grantSource: SystemCreditGrantSource;
  transactionReference: { type: SystemCreditGrantReferenceType; id: string };
  reason: string;
  /** The real user whose action started the automated grant (the Super Admin activating a contract), when there is one. */
  triggeredByUserId?: string;
}

export const SYSTEM_CREDIT_GRANT_REASON_MAX = 300;

/** Builds the ledger metadata of an automated grant; refuses an incomplete audit (fail closed, nothing is granted). */
export function systemCreditGrantMetadata(params: {
  actor: SystemCreditGrantActor;
  grantSource: SystemCreditGrantSource;
  referenceType: SystemCreditGrantReferenceType;
  referenceId: string;
  reason: string;
  triggeredByUserId?: string;
}): { grantAudit: SystemCreditGrantAudit } {
  const reason = String(params.reason ?? '').trim().slice(0, SYSTEM_CREDIT_GRANT_REASON_MAX);
  const referenceId = String(params.referenceId ?? '').trim();
  if (
    !SYSTEM_CREDIT_GRANT_ACTORS.includes(params.actor) ||
    !SYSTEM_CREDIT_GRANT_SOURCES.includes(params.grantSource) ||
    !referenceId ||
    !reason
  ) {
    throw new Error('An automated credit grant needs a system actor, grant source, transaction reference and reason');
  }
  return {
    grantAudit: {
      actorType: 'system',
      actor: params.actor,
      grantSource: params.grantSource,
      transactionReference: { type: params.referenceType, id: referenceId },
      reason,
      ...(params.triggeredByUserId ? { triggeredByUserId: String(params.triggeredByUserId) } : {}),
    },
  };
}
