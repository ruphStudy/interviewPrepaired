import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Coins, Loader2, RefreshCw } from 'lucide-react';
import Modal from '../Modal';
import {
  ADJUSTMENT_AMOUNT_LIMIT,
  ADJUSTMENT_REASON_MAX,
  ADJUSTMENT_REASON_MIN,
  adjustOrganizationCreditsAdmin,
  adjustUserCreditsAdmin,
  adjustmentErrorMessage,
  getOrganizationCreditsAdmin,
  getUserCreditsAdmin,
  newAdjustmentKey,
  type AdminCreditActor,
  type AdminCreditAdjustmentResult,
  type AdminUserCredits,
} from '../../api/adminUserCreditsApi';

/**
 * Super Admin interview-credit adjustment for one user (QA-5, QA-BL-141) or one organization (QA-BL-297,
 * `target.kind === 'organization'`).
 *
 * Uses only the existing admin endpoints. Client validation mirrors the backend routes exactly (one rule set for
 * both, QA-BL-296): the amount is a non-zero integer within +/-1,000,000 (negative removes credits) and a removal
 * may not exceed the balance (the backend refuses it); the reason is 5-300 characters after trimming. The history
 * names the Super Admin who made each adjustment (QA-BL-295). Server refusals (for example an archived
 * organization, 409) are shown as the server's message. The adjustment is sent only from an explicit confirmation step (role="alertdialog"); while it is in
 * flight the confirm button is disabled and the dialog cannot be dismissed. Each confirmed attempt carries one
 * idempotency key, reused when the admin retries the same confirmation, so a retry is applied at most once; going
 * back to edit starts a new attempt. The success state shows the amount and resulting balance returned by the
 * server, and the user's credit ledger (date, type, amount, resulting balance, reason) is listed below the form.
 */

/** A user (default) or an organization; `detail` is the organization's secondary line (slug, type). */
export type AdjustCreditsTarget =
  | { kind?: 'user'; id: string; name: string; email: string }
  | { kind: 'organization'; id: string; name: string; detail?: string; status?: string };

interface Props {
  target: AdjustCreditsTarget;
  token: string | null;
  onClose: () => void;
}

type Phase = 'form' | 'confirm' | 'done';

const HISTORY_LIMIT = 10;

const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
const credits = (n: number) => `${n} ${Math.abs(n) === 1 ? 'credit' : 'credits'}`;
const formatType = (type: string) =>
  type
    .split('_')
    .map((word) => word[0] + word.slice(1).toLowerCase())
    .join(' ');

interface FieldErrors {
  amount?: string;
  reason?: string;
}

const LIMIT_TEXT = ADJUSTMENT_AMOUNT_LIMIT.toLocaleString('en-US');

/** Same rules as both admin adjust routes (shared express-validator chain + the credit services). */
function validateAdjustment(amountInput: string, reasonInput: string, balance: number | null, owner: string): FieldErrors {
  const errors: FieldErrors = {};
  const amountText = amountInput.trim();
  if (!/^[-+]?\d+$/.test(amountText)) {
    errors.amount = 'Enter a whole number of credits. Use a minus sign to remove credits, for example -2.';
  } else {
    const amount = Number(amountText);
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > ADJUSTMENT_AMOUNT_LIMIT)
      errors.amount = `Enter an amount between -${LIMIT_TEXT} and ${LIMIT_TEXT} credits.`;
    else if (amount === 0) errors.amount = 'Amount must not be zero.';
    else if (amount < 0 && balance !== null && -amount > balance)
      errors.amount = `The ${owner} has ${credits(balance)}; a removal cannot take the balance below zero.`;
  }
  const reason = reasonInput.trim();
  if (!reason) errors.reason = 'Enter a reason for this adjustment.';
  else if (reason.length < ADJUSTMENT_REASON_MIN) errors.reason = `Reason must be at least ${ADJUSTMENT_REASON_MIN} characters.`;
  else if (reason.length > ADJUSTMENT_REASON_MAX) errors.reason = `Reason must be at most ${ADJUSTMENT_REASON_MAX} characters.`;
  return errors;
}

/** "Name (email)" of the Super Admin who made a ledger row, or an em dash. */
const actorLabel = (actor?: AdminCreditActor | null) => {
  if (!actor) return '—';
  if (actor.name && actor.email) return `${actor.name} (${actor.email})`;
  return actor.name || actor.email || 'Administrator';
};

const AdminCreditAdjustmentDialog: React.FC<Props> = ({ target, token, onClose }) => {
  const isOrg = target.kind === 'organization';
  const owner = isOrg ? 'organization' : 'user';
  const subtitle = target.kind === 'organization' ? target.detail : target.email;
  const who = subtitle ? `${target.name} (${subtitle})` : target.name;
  // QA-BL-316 (QA-5B): a suspended organization may be adjusted, with an explicit warning that it cannot use credits yet.
  const isSuspended = target.kind === 'organization' && target.status === 'suspended';
  const suspendedWarning = isSuspended ? (
    <div id="credit-suspended-warning" className="alert alert-warning mb-4" data-testid="credit-suspended-warning">
      <AlertTriangle size={18} className="shrink-0 mt-0.5" aria-hidden />
      <span>
        <strong>This organization is suspended.</strong> It cannot use interview credits until it is reactivated. The
        adjustment is still recorded in the ledger and the audit trail.
      </span>
    </div>
  ) : null;
  const [phase, setPhase] = useState<Phase>('form');
  const [ledger, setLedger] = useState<AdminUserCredits | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [loadingLedger, setLoadingLedger] = useState(true);
  const [ledgerError, setLedgerError] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [reasonInput, setReasonInput] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [result, setResult] = useState<AdminCreditAdjustmentResult | null>(null);
  // One key per confirmed attempt: kept across retries of the same confirmation, cleared when editing or on success.
  const attemptKey = useRef<string | null>(null);
  // Synchronous guard: a second click/Enter before React re-renders the disabled button sends nothing.
  const inFlight = useRef(false);
  const loadSeq = useRef(0);
  const amountRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);

  const loadLedger = useCallback(
    async (page: number) => {
      const seq = ++loadSeq.current;
      setLoadingLedger(true);
      setLedgerError('');
      try {
        const data = await (isOrg ? getOrganizationCreditsAdmin : getUserCreditsAdmin)(token, target.id, { page, limit: HISTORY_LIMIT });
        if (seq === loadSeq.current) setLedger(data);
      } catch (err) {
        if (seq === loadSeq.current) setLedgerError(adjustmentErrorMessage(err));
      } finally {
        if (seq === loadSeq.current) setLoadingLedger(false);
      }
    },
    [token, target.id, isOrg]
  );

  useEffect(() => {
    loadLedger(historyPage);
  }, [loadLedger, historyPage]);

  // Move focus to each step's main control when the step changes (the Modal focuses the first field on open).
  const shownPhase = useRef<Phase>('form');
  useLayoutEffect(() => {
    if (shownPhase.current === phase) return;
    shownPhase.current = phase;
    if (phase === 'confirm') confirmRef.current?.focus();
    else if (phase === 'done') doneRef.current?.focus();
    else amountRef.current?.focus();
  }, [phase]);

  const balance = ledger ? ledger.balance : null;
  const amount = Number(amountInput.trim());
  const reason = reasonInput.trim();

  const review = (e: React.FormEvent) => {
    e.preventDefault();
    const found = validateAdjustment(amountInput, reasonInput, balance, owner);
    setErrors(found);
    if (found.amount) {
      amountRef.current?.focus();
      return;
    }
    if (found.reason) {
      reasonRef.current?.focus();
      return;
    }
    attemptKey.current = null;
    setSubmitError('');
    setPhase('confirm');
  };

  const confirm = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (!attemptKey.current) attemptKey.current = newAdjustmentKey();
    setSubmitting(true);
    setSubmitError('');
    try {
      const adjust = isOrg ? adjustOrganizationCreditsAdmin : adjustUserCreditsAdmin;
      const applied = await adjust(token, target.id, { amount, reason, idempotencyKey: attemptKey.current });
      attemptKey.current = null;
      setResult(applied);
      setPhase('done');
      setHistoryPage(1);
      loadLedger(1);
    } catch (err) {
      setSubmitError(adjustmentErrorMessage(err));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const backToEdit = () => {
    attemptKey.current = null;
    setSubmitError('');
    setPhase('form');
  };

  const totalPages = ledger ? Math.max(1, Math.ceil(ledger.total / HISTORY_LIMIT)) : 1;

  const history = (
    <section aria-labelledby="credit-history-title" className="mt-6">
      <div className="flex items-center justify-between gap-3 mb-2">
        <h3 id="credit-history-title" className="text-sm font-semibold text-mentor-text">
          Credit history
        </h3>
        {ledger && <span className="helper-text">{ledger.total} total</span>}
      </div>
      {loadingLedger && !ledger ? (
        <p className="text-sm text-mentor-text-muted flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" aria-hidden />
          Loading credit history...
        </p>
      ) : ledger && ledger.transactions.length > 0 ? (
        <>
          <div className="surface-muted overflow-x-auto" tabIndex={0} role="region" aria-label={`Credit history for ${target.name}`}>
            <table className="min-w-full">
              <thead>
                <tr className="table-head border-b border-mentor-border dark:border-future-border">
                  <th className="px-3 py-2 text-left whitespace-nowrap">Date</th>
                  <th className="px-3 py-2 text-left whitespace-nowrap">Type</th>
                  <th className="px-3 py-2 text-right whitespace-nowrap">Amount</th>
                  <th className="px-3 py-2 text-right whitespace-nowrap">Balance after</th>
                  <th className="px-3 py-2 text-left">Reason / description</th>
                  <th className="px-3 py-2 text-left whitespace-nowrap">By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-mentor-border dark:divide-future-border">
                {ledger.transactions.map((row, index) => (
                  <tr key={`${row.createdAt}-${index}`}>
                    <td className="px-3 py-2 text-xs text-mentor-text-secondary whitespace-nowrap">{new Date(row.createdAt).toLocaleString()}</td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap">
                      <span className={`badge ${row.type === 'ADMIN_ADJUSTMENT' ? 'badge-warning' : 'badge-neutral'}`}>{formatType(row.type)}</span>
                    </td>
                    <td
                      className={`px-3 py-2 text-xs font-semibold text-right whitespace-nowrap ${
                        row.amount > 0 ? 'text-mentor-success' : 'text-mentor-error'
                      }`}
                    >
                      {signed(row.amount)}
                    </td>
                    <td className="px-3 py-2 text-xs text-mentor-text-secondary text-right whitespace-nowrap">{row.balanceAfter}</td>
                    <td className="px-3 py-2 text-xs text-mentor-text break-words">{row.description || '—'}</td>
                    <td className="px-3 py-2 text-xs text-mentor-text-secondary break-words">{actorLabel(row.actor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="flex justify-between items-center gap-3 mt-2">
              <button
                type="button"
                onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                disabled={historyPage === 1 || loadingLedger}
                className="btn btn-secondary px-3 py-1.5 text-xs"
              >
                <ChevronLeft size={14} aria-hidden />
                Previous
              </button>
              <span className="helper-text">
                Page {historyPage} of {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setHistoryPage((p) => p + 1)}
                disabled={historyPage >= totalPages || loadingLedger}
                className="btn btn-secondary px-3 py-1.5 text-xs"
              >
                Next
                <ChevronRight size={14} aria-hidden />
              </button>
            </div>
          )}
        </>
      ) : ledger ? (
        <p className="text-sm text-mentor-text-secondary">No credit transactions yet.</p>
      ) : null}
    </section>
  );

  const expected = balance !== null ? balance + amount : null;

  let content: React.ReactNode;
  if (phase === 'confirm') {
    content = (
      <>
        <h2 id="credit-confirm-title" className="section-title mb-3">
          Confirm credit adjustment
        </h2>
        <div id="credit-confirm-summary">
          {suspendedWarning}
          <dl className="surface-muted p-4 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-mentor-text-muted">{isOrg ? 'Organization' : 'User'}</dt>
              <dd className="text-right text-mentor-text break-all">{who}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-mentor-text-muted">Change</dt>
              <dd className={`font-semibold ${amount > 0 ? 'text-mentor-success' : 'text-mentor-error'}`}>
                {amount > 0 ? 'Add' : 'Remove'} {credits(Math.abs(amount))} ({signed(amount)})
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-mentor-text-muted">Current balance</dt>
              <dd className="text-mentor-text">{balance !== null ? credits(balance) : '—'}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-mentor-text-muted">Balance after</dt>
              <dd className="font-semibold text-mentor-text">{expected !== null ? credits(expected) : '—'}</dd>
            </div>
            <div>
              <dt className="text-mentor-text-muted">Reason</dt>
              <dd className="text-mentor-text break-words mt-0.5">{reason}</dd>
            </div>
          </dl>
          <p className="helper-text mt-3">
            The change is recorded in the {owner}'s credit ledger and the financial audit trail with this reason and your name.
          </p>
        </div>
        {submitError && (
          <div className="alert alert-danger mt-4" role="alert">
            <AlertCircle size={18} className="shrink-0 mt-0.5" aria-hidden />
            <span>{submitError}</span>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 mt-5">
          <button type="button" onClick={backToEdit} disabled={submitting} className="btn btn-secondary">
            Back
          </button>
          <button ref={confirmRef} type="button" onClick={confirm} disabled={submitting} className="btn btn-primary" aria-busy={submitting}>
            {submitting ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Coins size={16} aria-hidden />}
            {submitting ? 'Applying...' : submitError ? 'Retry adjustment' : 'Confirm adjustment'}
          </button>
        </div>
      </>
    );
  } else if (phase === 'done' && result) {
    content = (
      <>
        <h2 id="credit-done-title" className="section-title mb-3">
          Credits adjusted
        </h2>
        <div className="alert alert-success" role="status">
          <CheckCircle2 size={18} className="shrink-0 mt-0.5" aria-hidden />
          <span>
            {signed(result.amount)} applied to {target.name}. New balance: <strong>{credits(result.balanceAfter)}</strong>.
          </span>
        </div>
        {history}
        <div className="flex justify-end mt-5">
          <button ref={doneRef} type="button" onClick={onClose} className="btn btn-primary">
            Done
          </button>
        </div>
      </>
    );
  } else {
    content = (
      <>
      <h2 id="credit-adjust-title" className="section-title mb-1">
        Adjust interview credits
      </h2>
      <p id="credit-adjust-desc" className="text-sm text-mentor-text-secondary mb-4">
        {isOrg ? `Organization: ${who}` : who}
      </p>

      {suspendedWarning}

      <div className="surface-muted px-4 py-3 mb-4 flex items-center justify-between gap-3">
        <span className="text-sm text-mentor-text-muted">Current balance</span>
        {loadingLedger && !ledger ? (
          <Loader2 size={16} className="animate-spin text-mentor-text-muted" aria-label="Loading balance" />
        ) : ledger ? (
          <span className="text-lg font-semibold text-mentor-text" data-testid="current-balance">
            {credits(ledger.balance)}
          </span>
        ) : (
          <span className="text-sm text-mentor-text-muted">Unavailable</span>
        )}
      </div>

      {ledgerError && (
        <div className="alert alert-danger mb-4" role="alert">
          <AlertCircle size={18} className="shrink-0 mt-0.5" aria-hidden />
          <span className="flex-1">{ledgerError}</span>
          <button type="button" onClick={() => loadLedger(historyPage)} className="btn btn-secondary px-3 py-1.5 text-xs">
            <RefreshCw size={14} aria-hidden />
            Retry
          </button>
        </div>
      )}

      <form onSubmit={review} noValidate className="space-y-4">
        <div>
          <label htmlFor="credit-amount" className="label">
            Amount
          </label>
          <input
            ref={amountRef}
            id="credit-amount"
            type="text"
            autoComplete="off"
            className={`input ${errors.amount ? 'input-error' : ''}`}
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            aria-invalid={errors.amount ? true : undefined}
            aria-describedby={errors.amount ? 'credit-amount-help credit-amount-error' : 'credit-amount-help'}
            placeholder="e.g. 5 or -2"
          />
          <p id="credit-amount-help" className="helper-text mt-1">
            A whole number of interview credits, up to {LIMIT_TEXT} either way. Positive adds credits; negative removes them.
          </p>
          {errors.amount && (
            <p id="credit-amount-error" className="field-error">
              {errors.amount}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="credit-reason" className="label">
            Reason
          </label>
          <textarea
            ref={reasonRef}
            id="credit-reason"
            rows={3}
            className={`input ${errors.reason ? 'input-error' : ''}`}
            value={reasonInput}
            onChange={(e) => setReasonInput(e.target.value)}
            aria-invalid={errors.reason ? true : undefined}
            aria-describedby={errors.reason ? 'credit-reason-count credit-reason-error' : 'credit-reason-count'}
            placeholder="Why this adjustment is needed (for example, a support ticket reference)"
          />
          <p id="credit-reason-count" className="helper-text mt-1">
            {reason.length}/{ADJUSTMENT_REASON_MAX} characters. Required, at least {ADJUSTMENT_REASON_MIN}.
          </p>
          {errors.reason && (
            <p id="credit-reason-error" className="field-error">
              {errors.reason}
            </p>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button type="submit" disabled={!ledger} className="btn btn-primary">
            Review adjustment
          </button>
        </div>
      </form>

      {history}
      </>
    );
  }

  // One Modal for all three steps, so its focus trap keeps the row's "Adjust credits" button as the opener and
  // returns focus there when the dialog closes; the step's own focus target is set by the effect above.
  return (
    <Modal
      role={phase === 'confirm' ? 'alertdialog' : 'dialog'}
      labelledBy={phase === 'confirm' ? 'credit-confirm-title' : phase === 'done' ? 'credit-done-title' : 'credit-adjust-title'}
      describedBy={
        phase === 'confirm'
          ? 'credit-confirm-summary'
          : phase === 'done'
            ? undefined
            : isSuspended
              ? 'credit-adjust-desc credit-suspended-warning'
              : 'credit-adjust-desc'
      }
      onClose={phase === 'confirm' ? backToEdit : onClose}
      dismissible={!submitting}
      className={phase === 'confirm' ? 'card max-w-md w-full' : 'card max-w-2xl w-full'}
    >
      {content}
    </Modal>
  );
};

export default AdminCreditAdjustmentDialog;
