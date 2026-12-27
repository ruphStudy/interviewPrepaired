import { Types } from 'mongoose';
import {
  InterviewCreditLedger,
  IInterviewCreditLedger,
  CreditLedgerType,
  CreditLedgerReferenceType,
} from '../models/InterviewCreditLedger.model';
import { InterviewCreditBalance } from '../models/InterviewCreditBalance.model';
import { SubscriptionPlan } from '../models/SubscriptionPlan.model';
import { IUserSubscription } from '../models/UserSubscription.model';
import { ApiError, insufficientPersonalCreditsError } from '../utils/ApiError';
import { InterviewCreditOperation, IInterviewCreditOperation } from '../models/InterviewCreditOperation.model';
import { CREDIT_CLAIM_STALE_MS } from '../constants/billing';
import { systemCreditGrantMetadata } from '../constants/creditGrantAudit';

const CLAIM_POLL_MAX_ATTEMPTS = 40;
const CLAIM_POLL_DELAY_MS = 50;
const COMPENSATE_MAX_ATTEMPTS = 5;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ApplyMutationParams {
  userId: string;
  type: CreditLedgerType;
  /** Signed — positive to add, negative to consume. */
  amount: number;
  subscriptionId?: string;
  interviewId?: string;
  referenceType?: CreditLedgerReferenceType;
  referenceId?: string;
  idempotencyKey?: string;
  description?: string;
  metadata?: Record<string, unknown>;
  /** true for CONSUME — rejects the mutation if it would take balance below 0. */
  requireSufficientBalance: boolean;
}

type ClaimResult = { kind: 'claimed'; opId: string } | { kind: 'done'; transaction: IInterviewCreditLedger };

interface LedgerPage {
  transactions: IInterviewCreditLedger[];
  page: number;
  limit: number;
  total: number;
}

function assertPositiveInteger(amount: number, label = 'amount'): void {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new ApiError(400, `${label} must be a positive integer`);
  }
}

class InterviewCreditService {
  /**
   * Core mutation primitive — every credit-changing method funnels through
   * this. Concurrency-safe via a single-document atomic $inc (with a
   * balance>=required filter for debits) on InterviewCreditBalance, which
   * works even on a non-replica-set MongoDB deployment (unlike multi-doc
   * transactions). The ledger row is appended second and carries the
   * resulting balanceAfter for audit history.
   *
   * Idempotency is scoped to the owning user (QA-BL-051): a key matches only
   * this user's own operation of the same type; a key another user used never
   * matches, and a key this user used for a different operation type is a
   * 409. Concurrent same-key callers are serialized by claiming the key
   * BEFORE the balance is touched (InterviewCreditOperation, Phase 2B): only
   * the claim owner mutates the balance; the others wait for and return its
   * ledger row. So a duplicate can never temporarily add credits that a
   * concurrent consume could spend, and every ledger row's balanceAfter is a
   * balance that really existed.
   */
  private async applyLedgerMutation(params: ApplyMutationParams): Promise<IInterviewCreditLedger> {
    const { userId, type, idempotencyKey } = params;
    if (!idempotencyKey) {
      return this.mutateAndAppendLedger(params);
    }

    // A ledger row for this key (including one written before operation
    // claims existed) means the operation already happened.
    const existing = await this.findIdempotentRow(userId, idempotencyKey, type);
    if (existing) {
      return existing;
    }

    const claim = await this.claimOperation(params, idempotencyKey);
    if (claim.kind === 'done') {
      return claim.transaction;
    }

    try {
      const transaction = await this.mutateAndAppendLedger(params, claim.opId);
      await InterviewCreditOperation.updateOne(
        { _id: claim.opId, status: 'PENDING' },
        { $set: { status: 'COMPLETED', ledgerTransactionId: transaction._id } }
      );
      return transaction;
    } catch (error) {
      // mutateAndAppendLedger already reversed any balance change it made;
      // release the claim so a legitimate retry with the same key can run.
      await InterviewCreditOperation.updateOne({ _id: claim.opId, status: 'PENDING' }, { $set: { status: 'FAILED' } });
      throw error;
    }
  }

  /**
   * Balance first, then the ledger row; a failed ledger insert reverses exactly
   * this mutation (floored at 0). A keyed mutation (opId) marks the balance
   * document with its operation id in the same atomic update as the balance
   * change and clears the mark once the ledger row exists (QA-BL-120), so an
   * interruption between the two writes is recoverable without guessing.
   */
  private async mutateAndAppendLedger(params: ApplyMutationParams, opId?: string): Promise<IInterviewCreditLedger> {
    const { userId, type, amount, idempotencyKey, requireSufficientBalance } = params;

    let resultingBalance: number;
    if (opId) {
      resultingBalance = await this.applyMarkedBalanceChange(userId, amount, requireSufficientBalance, opId);
    } else if (requireSufficientBalance) {
      const updated = await InterviewCreditBalance.findOneAndUpdate(
        { userId, balance: { $gte: -amount } },
        { $inc: { balance: amount } },
        { new: true }
      );
      if (!updated) {
        throw insufficientPersonalCreditsError(); // QA-BL-317: 402 + INSUFFICIENT_INTERVIEW_CREDITS
      }
      resultingBalance = updated.balance;
    } else {
      const updated = await InterviewCreditBalance.findOneAndUpdate(
        { userId },
        { $inc: { balance: amount } },
        { new: true, upsert: true }
      );
      resultingBalance = updated.balance;
    }

    let transaction: IInterviewCreditLedger;
    try {
      transaction = await InterviewCreditLedger.create({
        userId,
        subscriptionId: params.subscriptionId,
        interviewId: params.interviewId,
        type,
        amount,
        balanceAfter: resultingBalance,
        referenceType: params.referenceType,
        referenceId: params.referenceId,
        idempotencyKey,
        description: params.description,
        metadata: params.metadata,
      });
    } catch (error) {
      await this.compensateBalance(userId, amount, opId);
      throw error;
    }
    if (opId) {
      await InterviewCreditBalance.updateOne({ userId }, { $pull: { pendingOps: opId } });
    }
    return transaction;
  }

  /**
   * One atomic update: the balance change plus the operation's in-flight mark.
   * The `pendingOps: {$ne: opId}` filter means the same operation can never
   * change the balance twice while its mark is present.
   */
  private async applyMarkedBalanceChange(userId: string, amount: number, requireSufficientBalance: boolean, opId: string): Promise<number> {
    if (!requireSufficientBalance) {
      try {
        await InterviewCreditBalance.updateOne({ userId }, { $setOnInsert: { balance: 0 } }, { upsert: true });
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
      }
    }
    const filter: Record<string, unknown> = { userId, pendingOps: { $ne: opId } };
    if (requireSufficientBalance) filter.balance = { $gte: -amount };
    const updated = await InterviewCreditBalance.findOneAndUpdate(filter, { $inc: { balance: amount }, $push: { pendingOps: opId } }, { new: true });
    if (!updated) {
      if (await InterviewCreditBalance.exists({ userId, pendingOps: opId })) {
        throw new ApiError(409, 'This credit operation is already in progress — please retry shortly');
      }
      throw insufficientPersonalCreditsError(); // QA-BL-317: 402 + INSUFFICIENT_INTERVIEW_CREDITS
    }
    return updated.balance;
  }

  private claimPayload(params: ApplyMutationParams): Record<string, unknown> {
    return {
      type: params.type,
      amount: params.amount,
      subscriptionId: params.subscriptionId,
      interviewId: params.interviewId,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      description: params.description,
      metadata: params.metadata,
    };
  }

  /**
   * Claims {userId, idempotencyKey} before any balance change. Returns the
   * claim's operation id when this call owns it, or the completed operation's
   * ledger row. A FAILED claim is revived by exactly one caller; a PENDING
   * claim is waited on briefly, then answered 409 (retry shortly) — unless it
   * is older than CREDIT_CLAIM_STALE_MS, in which case its process died and
   * the claim is recovered (QA-BL-120).
   */
  private async claimOperation(params: ApplyMutationParams, idempotencyKey: string): Promise<ClaimResult> {
    const { userId, type } = params;
    const payload = this.claimPayload(params);
    for (let attempt = 0; attempt < CLAIM_POLL_MAX_ATTEMPTS; attempt++) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const created = await InterviewCreditOperation.create({ userId, idempotencyKey, type, status: 'PENDING', payload });
        return { kind: 'claimed', opId: String(created._id) };
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
      }

      // eslint-disable-next-line no-await-in-loop
      const operation = await InterviewCreditOperation.findOne({ userId, idempotencyKey });
      if (!operation) continue;
      if (operation.type !== type) {
        throw new ApiError(409, 'This idempotency key was already used for a different credit operation');
      }
      if (operation.status === 'COMPLETED') {
        // eslint-disable-next-line no-await-in-loop
        const transaction = operation.ledgerTransactionId ? await InterviewCreditLedger.findOne({ _id: operation.ledgerTransactionId, userId }) : null;
        if (transaction) return { kind: 'done', transaction };
        throw new ApiError(500, 'Credit operation record is inconsistent');
      }
      if (operation.status === 'FAILED') {
        // eslint-disable-next-line no-await-in-loop
        const revived = await InterviewCreditOperation.findOneAndUpdate(
          { userId, idempotencyKey, status: 'FAILED' },
          { $set: { status: 'PENDING', payload } },
          { new: true }
        );
        if (revived) return { kind: 'claimed', opId: String(revived._id) };
      }
      if (operation.status === 'PENDING' && Date.now() - new Date(operation.updatedAt).getTime() > CREDIT_CLAIM_STALE_MS) {
        // eslint-disable-next-line no-await-in-loop
        const recovered = await this.recoverStaleClaim(operation, payload, idempotencyKey);
        if (recovered) return recovered;
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      await sleep(CLAIM_POLL_DELAY_MS);
    }
    throw new ApiError(409, 'This credit operation is already in progress — please retry shortly');
  }

  /**
   * QA-BL-120. Takes over a claim abandoned by a crashed process (one caller
   * wins the compare-and-swap on its updatedAt) and decides from durable state
   * alone whether its balance change happened:
   *  - its ledger row exists → it completed; mark it so;
   *  - the balance carries its in-flight mark → the balance changed but the
   *    ledger row was never written; write that row (from the stored payload);
   *  - neither → the balance was never changed; the caller runs it now.
   * In no case is the balance changed a second time. Returns null when another
   * caller took the claim over first.
   */
  private async recoverStaleClaim(
    operation: IInterviewCreditOperation,
    payload: Record<string, unknown>,
    idempotencyKey: string
  ): Promise<ClaimResult | null> {
    const userId = String(operation.userId);
    const taken = await InterviewCreditOperation.findOneAndUpdate(
      { _id: operation._id, status: 'PENDING', updatedAt: operation.updatedAt },
      { $set: { recoveredAt: new Date(), payload: operation.payload ?? payload } },
      { new: true }
    );
    if (!taken) return null;
    const opId = String(taken._id);

    const complete = async (transaction: IInterviewCreditLedger): Promise<ClaimResult> => {
      await InterviewCreditBalance.updateOne({ userId }, { $pull: { pendingOps: opId } });
      await InterviewCreditOperation.updateOne({ _id: taken._id }, { $set: { status: 'COMPLETED', ledgerTransactionId: transaction._id } });
      return { kind: 'done', transaction };
    };

    const written = await InterviewCreditLedger.findOne({ userId, idempotencyKey });
    if (written) return complete(written);

    const marked = await InterviewCreditBalance.findOne({ userId, pendingOps: opId });
    if (!marked) return { kind: 'claimed', opId };

    const stored = (operation.payload ?? {}) as Record<string, any>;
    if (typeof stored.amount !== 'number' || typeof stored.type !== 'string') {
      throw new ApiError(500, 'Interrupted credit operation cannot be recovered automatically — reconcile it manually');
    }
    try {
      const transaction = await InterviewCreditLedger.create({
        userId,
        subscriptionId: stored.subscriptionId,
        interviewId: stored.interviewId,
        type: stored.type as CreditLedgerType,
        amount: stored.amount,
        balanceAfter: marked.balance,
        referenceType: stored.referenceType,
        referenceId: stored.referenceId,
        idempotencyKey,
        description: stored.description,
        metadata: { ...(stored.metadata || {}), recoveredFromInterruptedOperation: true },
      });
      return complete(transaction);
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const raced = await InterviewCreditLedger.findOne({ userId, idempotencyKey });
      if (!raced) throw error;
      return complete(raced);
    }
  }

  /** Reverses exactly one mutation's own delta (and clears its in-flight mark), floored at 0 (compare-and-swap, never a blind $inc). */
  private async compensateBalance(userId: string, amount: number, opId?: string): Promise<void> {
    for (let attempt = 0; attempt < COMPENSATE_MAX_ATTEMPTS; attempt++) {
      // eslint-disable-next-line no-await-in-loop
      const current = await InterviewCreditBalance.findOne({ userId });
      if (!current) return;
      const target = Math.max(0, current.balance - amount);
      const update: Record<string, unknown> = { $set: { balance: target } };
      if (opId) update.$pull = { pendingOps: opId };
      // eslint-disable-next-line no-await-in-loop
      const updated = await InterviewCreditBalance.findOneAndUpdate({ userId, balance: current.balance }, update, { new: true });
      if (updated) return;
    }
    console.error('[InterviewCreditService] Could not compensate a failed credit mutation', { userId, amount });
  }

  /**
   * The user's own ledger row for this idempotency key, or null. A row of the
   * same user under a different operation type is a client error (the key was
   * reused for a different operation): 409, without echoing the other row.
   */
  private async findIdempotentRow(
    userId: string,
    idempotencyKey: string,
    type: CreditLedgerType
  ): Promise<IInterviewCreditLedger | null> {
    const existing = await InterviewCreditLedger.findOne({ userId, idempotencyKey });
    if (existing && existing.type !== type) {
      throw new ApiError(409, 'This idempotency key was already used for a different credit operation');
    }
    return existing;
  }

  /** Current balance from the atomic projection — O(1), never a full-ledger scan. */
  async getBalance(userId: string): Promise<number> {
    const doc = await InterviewCreditBalance.findOne({ userId });
    return doc?.balance ?? 0;
  }

  async getLedger(userId: string, options: { page?: number; limit?: number } = {}): Promise<LedgerPage> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const page = Math.max(options.page ?? 1, 1);

    const [transactions, total] = await Promise.all([
      InterviewCreditLedger.find({ userId })
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      InterviewCreditLedger.countDocuments({ userId }),
    ]);

    return { transactions, page, limit, total };
  }

  /** Generic credit addition — used by grants, refunds, and admin adjustments. */
  async addCredits(params: {
    userId: string;
    amount: number;
    type: Extract<CreditLedgerType, 'PLAN_GRANT' | 'PACK_GRANT' | 'REFUND' | 'ADMIN_ADJUSTMENT'>;
    subscriptionId?: string;
    interviewId?: string;
    referenceType?: CreditLedgerReferenceType;
    referenceId?: string;
    idempotencyKey?: string;
    description?: string;
    metadata?: Record<string, unknown>;
  }): Promise<IInterviewCreditLedger> {
    assertPositiveInteger(params.amount);

    return this.applyLedgerMutation({
      ...params,
      requireSufficientBalance: false,
    });
  }

  async consumeCredits(params: {
    userId: string;
    amount: number;
    interviewId?: string;
    idempotencyKey?: string;
    description?: string;
    metadata?: Record<string, unknown>;
  }): Promise<IInterviewCreditLedger> {
    assertPositiveInteger(params.amount);

    return this.applyLedgerMutation({
      userId: params.userId,
      type: 'CONSUME',
      amount: -params.amount,
      interviewId: params.interviewId,
      referenceType: params.interviewId ? 'interview' : undefined,
      referenceId: params.interviewId,
      idempotencyKey: params.idempotencyKey,
      description: params.description,
      metadata: params.metadata,
      requireSufficientBalance: true,
    });
  }

  async refundCredits(params: {
    userId: string;
    amount: number;
    interviewId?: string;
    idempotencyKey?: string;
    description?: string;
    metadata?: Record<string, unknown>;
  }): Promise<IInterviewCreditLedger> {
    assertPositiveInteger(params.amount);

    return this.applyLedgerMutation({
      userId: params.userId,
      type: 'REFUND',
      amount: params.amount,
      interviewId: params.interviewId,
      referenceType: params.interviewId ? 'interview' : undefined,
      referenceId: params.interviewId,
      idempotencyKey: params.idempotencyKey,
      description: params.description,
      metadata: params.metadata,
      requireSufficientBalance: false,
    });
  }

  /**
   * Grants a subscription's plan credits exactly once per billing period —
   * idempotency key is derived from subscriptionId + currentPeriodStart, so
   * retries (or re-calls from ensureFreeSubscription/changePlan) never
   * double-grant. includedInterviews is always read from SubscriptionPlan,
   * never hardcoded here.
   *
   * The FREE/default plan is the one exception: because a user can end up
   * with MULTIPLE FREE subscription documents over their lifetime (e.g. a
   * paid plan expires and they fall back to a fresh FREE subscription), a
   * per-subscription key would grant the FREE starter credit again each
   * time. The FREE plan therefore uses a stable, userId-only idempotency
   * key so the starter credit is granted at most once per user, ever.
   */
  async grantPlanCredits(userId: string, subscription: IUserSubscription): Promise<IInterviewCreditLedger | null> {
    const plan = await SubscriptionPlan.findById(subscription.planId);
    if (!plan) {
      throw new ApiError(500, 'Subscription plan not found for credit grant');
    }

    if (!plan.includedInterviews || plan.includedInterviews <= 0) {
      return null;
    }

    const subscriptionId = (subscription._id as Types.ObjectId).toString();
    const idempotencyKey = plan.isDefault
      ? `free-starter-credit:${userId}`
      : `plan-grant:${subscriptionId}:${subscription.currentPeriodStart.toISOString()}`;

    return this.addCredits({
      userId,
      amount: plan.includedInterviews,
      type: 'PLAN_GRANT',
      subscriptionId,
      referenceType: 'subscription',
      referenceId: subscriptionId,
      idempotencyKey,
      description: `${plan.includedInterviews} interview credit(s) for ${plan.name} plan`,
      // QA-BL-441: system actor, source, transaction reference and reason.
      metadata: systemCreditGrantMetadata({
        actor: 'subscription_plan_grant',
        grantSource: plan.isDefault ? 'free_starter_plan' : 'subscription_plan',
        referenceType: 'subscription',
        referenceId: subscriptionId,
        reason: plan.isDefault
          ? `Free starter credit: ${plan.includedInterviews} interview credit(s) for ${plan.name} plan`
          : `Plan grant: ${plan.includedInterviews} interview credit(s) for ${plan.name} plan, period starting ${subscription.currentPeriodStart.toISOString()}`,
      }),
    });
  }

  /** Thin alias — grants the given subscription's plan credits. Safe to call whenever a subscription is (re)activated. */
  async initializeSubscriptionCredits(userId: string, subscription: IUserSubscription): Promise<void> {
    await this.grantPlanCredits(userId, subscription);
  }

  /**
   * Admin-only manual credit adjustment — signed amount, positive to add or
   * negative to remove. Goes through the same atomic applyLedgerMutation
   * primitive as every other mutation (no separate balance-mutation code),
   * so a negative adjustment can never take balance below 0.
   */
  async adjustCredits(params: {
    userId: string;
    amount: number;
    reason: string;
    adminUserId?: string;
    idempotencyKey?: string;
  }): Promise<IInterviewCreditLedger> {
    if (!Number.isInteger(params.amount) || params.amount === 0) {
      throw new ApiError(400, 'amount must be a non-zero integer');
    }

    return this.applyLedgerMutation({
      userId: params.userId,
      type: 'ADMIN_ADJUSTMENT',
      amount: params.amount,
      referenceType: 'admin',
      referenceId: params.adminUserId,
      idempotencyKey: params.idempotencyKey,
      description: params.reason,
      metadata: params.adminUserId ? { adminUserId: params.adminUserId } : undefined,
      requireSufficientBalance: params.amount < 0,
    });
  }
}

export const interviewCreditService = new InterviewCreditService();
