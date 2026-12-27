# QA-6C migration and index validation (isolated in-memory QA databases only)

Validated on fresh mongodb-memory-server 7.0.21 databases (never 27017). Tests: `backend/test/api/ops/qa6cMigrationValidation.api.test.ts`
(TC-QA6C-OPS-031..033, all 127 registered models), `migrationReadiness.api.test.ts` (TC-MIG-P2D-*, per-script dry run / apply /
re-run / failure injection) and `qa6bCandidateLinkBackfill.api.test.ts` (TC-QA6B-LNK-030..032, TC-QA6C-OPS-030).

## Index builds that fail on legacy data
On a database holding pre-QA rows, building every declared index fails for exactly two unique indexes (start-up autoIndex fails
silently, without a crash, and the uniqueness is then NOT enforced until fixed):
- `usersubscriptions.userId_current_subscription_unique`: a user with two active/trial/past_due subscriptions. Script 2 aborts; the operator must end the extra subscription by hand.
- `organization_invitations.organization_email_pending_unique`: duplicate pending invitations. Script 4 with `--revoke-duplicates`.
Builds that succeed but do not protect legacy rows until a script runs: `paymentorders.userId_1_idempotencyKey_1_personal` (rows without `buyerType`, script 3).
New indexes that cannot fail on legacy data (field absent on old rows): `employer_candidates.organizationId_1_linkedUserId_1_partial`,
`employer_integration_events.organizationId_1_dedupeKey_1_unique`, `interviews.organization_evaluation_hold`, new collections.

## Required order
0. Backup. 1. `creditLedgerIdempotencyIndex` 2. `userSubscriptionCurrentIndex` (resolve duplicates first) 3. `paymentOrderIdempotencyScope`
4. `organizationInvitationPendingUniqueIndex --revoke-duplicates` 5. `candidateAnonymizationStateBackfill`; dry run each first, stop at any `abort`.
6. Restart the API (autoIndex builds the rest; `diffIndexes()` is then empty for every model). 7. Report-only scripts:
`financialReconciliationReport`, `organizationRoleTypeMismatchReport`, `candidateIdentityLinkBackfill` (no driver write, verified).
Production with `RATE_LIMIT_STORE=mongo` (default): `rate_limit_counters` and its TTL index are created at API start-up.

## Dry run and rollback limitations
- Dry run is the default for scripts 1-5 and issues no write command; the three report scripts never write.
- 1: once two users reuse a key, the legacy global `idempotencyKey_1` cannot be rebuilt; full rollback = restore backup.
- 2: indexes reversible (drop the two new, recreate `userId_1`); the manual subscription change must be recorded to undo it.
- 3: `buyerType` backfill is indistinguishable from rows written with it; legacy index cannot be rebuilt after a personal/organization key reuse; backup only.
- 4: revoked duplicates are kept (status `revoked`), reversible only while the unique index is dropped.
- 5: unset `anonymizedAt` on the reported ids; the report lists at most 500, so a larger run is reversible only from backup.
- `candidateIdentityLinkBackfill` is report-only since QA-6C (never links on an email match; `--apply` refused): nothing to roll back.
  Links are created only by the invitation-token claim. Legacy records invited before `emailVerifiedAt` stay hidden until claimed.
- `rate_limit_counters` may be dropped at any time (only resets current windows).
