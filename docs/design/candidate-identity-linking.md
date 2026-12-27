# Candidate-to-user identity linking (design for QA-BL-046 and QA-BL-047)

Status: **proposal, awaiting product and security approval. Not implemented.**
Audience: product owner, security owner and backend engineers deciding how candidate records are tied to user accounts before production.

## 1. Problem

Today the candidate portal decides which hiring records a signed-in user may see by matching the user's **current verified email** against `EmployerCandidate.email` every time the portal is read (`CandidatePortalService.getActiveLinkedCandidates`). Since the S1 fix (QA-BL-001) the address must be verified, which closes the reported attack. What remains is that access follows the *address*, not the *person*:

| # | Risk (QA-BL-046) | Why the current model allows it |
|---|---|---|
| R1 | **Recycled address.** A mail provider or employer reassigns an address; the new holder verifies it and sees the previous holder's candidate history. | Access is re-derived from today's address on every read. |
| R2 | **Squatting.** Someone registers an unverified account with a candidate's address first. They see nothing, but the real owner gets 409 on registration and must use password reset. | One account per address; unverified accounts never expire. |
| R3 | **Employer typo.** Records created for a mistyped address become visible to whoever owns that address once they verify. | Same as R1. |
| R4 | **Shared mailbox** (`team@`, family address). Every person with access to the mailbox can verify an account and see the same records. | Any verified holder of the address matches. |
| R5 | **Email change on either side.** A user who changes their email loses access to their own history; an employer who edits a candidate's email silently moves the records to another person. | Nothing records *who* the records were linked to. |

Institute students already use the durable model this document proposes (`InstituteStudent.userId`, unique per organization), so the pattern exists in the codebase.

## 2. Proposal in one paragraph

Store a durable, audited link from each `EmployerCandidate` record to at most one `User`, created only by an explicit **claim** that proves possession of the address *at claim time* and is bound to an invitation token or a fresh one-time code. Authorize the candidate portal by that link, not by the current email. Email-derived matches become **suggestions** the user must claim, and only for records created after the user's address was verified. Links survive user email changes, are removed on account deletion and candidate anonymization, and are revoked when the employer changes the candidate's email.

## 3. Data model

### 3.1 New fields on `EmployerCandidate`

| Field | Type | Notes |
|---|---|---|
| `linkedUserId` | ObjectId → User, optional | The only field the portal authorizes by. |
| `linkedAt` | Date | |
| `linkMethod` | enum `invitation_token`, `email_code`, `backfill`, `support` | How the link was proven. |
| `linkedEmailSnapshot` | string (lowercase) | Candidate email at link time; used to detect later employer-side edits. |

Indexes:
- `{ linkedUserId: 1, status: 1 }` — portal reads.
- `{ organizationId: 1, linkedUserId: 1 }` **unique, partial** on `linkedUserId: { $exists: true }` — one person cannot hold two candidate records in the same organization (mirrors `InstituteStudent`). Existing `{ organizationId, email }` uniqueness stays.

### 3.2 New collection `CandidateLinkEvent` (append-only audit)

`{ candidateId, organizationId, userId, action: linked|unlinked|claim_refused|suggestion_shown, method, actor: { type: user|org_member|super_admin|system, id }, reason, ipHash, createdAt }`. Retained with the same rules as other audit records; `userId` anonymized with the user on deletion.

### 3.3 Short-lived claim codes

Reuse the existing verification-code machinery: `CandidateLinkClaim { userId, candidateIds[], codeHash, attempts, expiresAt (15 min) }`, TTL index on `expiresAt`, maximum 5 attempts, existing rate limiters.

## 4. How a link is created

1. **Invitation-token claim (primary).** The candidate opens the emailed assessment link (proves the mailbox received it) while signed in, and confirms "Add this assessment to my account". Server checks:
   - the token is valid, unexpired and not revoked;
   - the account is active, not deleted and `isVerified`;
   - the account's verified email equals `invitation.invitedEmail` (a forwarded link cannot be claimed by a different account);
   - the candidate record has no link, or is already linked to this same user.

   It then sets the link atomically with `findOneAndUpdate({ _id, linkedUserId: { $exists: false } })` and writes an event. Taking the assessment without signing in keeps working exactly as today; linking is optional.
2. **Email-code claim (for records whose link the user no longer has).** The portal lists *suggestions*: active candidate records whose email equals the user's verified email, which have no link, **and whose first invitation `sentAt` (or record `createdAt`) is later than the user's `emailVerifiedAt`**. Before verification the address may have belonged to someone else (R1, R3). The suggestion shows only "N assessments were sent to this address" (no employer names or job titles). Claiming sends a fresh 6-digit code to the address; entering it creates the links.
3. **Support link.** A super admin can link after an out-of-band identity check, with a mandatory reason; audited.

Never automatic: no link is ever created just because a verified address matches.

## 5. Authorization rule after the change

The portal shows candidate record `C` to user `U` only if **all** hold: `C.linkedUserId == U._id`; `C.status == ACTIVE`; `U.isActive && !U.isDeleted && U.isVerified`. The current email plays no part in authorization. It is used only to produce suggestions (section 4.2), which reveal nothing until claimed.

## 6. Lifecycle rules

| Event | Effect on links |
|---|---|
| User changes their email | Links kept (fixes R5, user side). Suggestions recomputed for the new address. |
| Employer edits a candidate's email | If it differs from `linkedEmailSnapshot`: link revoked, event `unlinked/email_changed`, invitations to the old address revoked; the new address must claim again (fixes R5, employer side). |
| User deletes account (`AccountDeletionService`) | All links unset, events written (PR-PRIVACY-3). |
| Candidate anonymized (`EmployerCandidateService`) | Link unset. |
| Candidate archived or rejected | Link kept, portal hides the record (as today with ACTIVE). |
| User self-unlinks a record | Link unset; record can be re-claimed only by token or code. |
| Org member with `members:manage` unlinks | Link unset with reason; candidate sees nothing more from that record. |
| Second account tries to claim a linked record (R4) | Refused with a generic "This assessment is already linked to an account"; no detail about the other account; event `claim_refused`. |

## 7. Related mitigations (QA-BL-046 items not solved by links alone)

- **R2 squatting:** a background job (`operationalJobs`) deletes accounts that remain unverified and never logged in after 7 days. Registration with an address held by such an account sends "someone tried to register with this address" to the address instead of revealing it with 409 (also removes a registration enumeration signal). Needs product sign-off because it changes the QA-BL-004 409 contract for that one case.
- **R3 typo:** links make typos survivable (the wrong person must hold the token or a fresh code), but cannot prevent a typo'd invitation from reaching a stranger. Recommend showing the employer a confirmation step for new candidate emails on bulk import, and a "wrong person?" link in the invitation email that revokes the invitation.
- **Inherent limit:** if a recycled address also has an existing *user account*, the new holder can reset that account's password. That is account takeover through email recovery and applies to every email-based product; it needs separate controls (e.g. MFA, recovery cool-off with notification to old sessions) and is out of scope here.

## 8. Migration strategy

Feature flag `CANDIDATE_LINK_MODE = email | shadow | link` (default `email`), per environment. Every step is reversible by switching the flag back. No step deletes data.

| Step | Change | Behaviour seen by users |
|---|---|---|
| M0 | Add fields, indexes (build the partial unique index in the background), event collection, claim endpoints behind the flag. | None. |
| M1 `shadow` | Portal still authorizes by verified email, but also computes the link-based set and logs differences (counts only, no emails in logs). | None. |
| M2 backfill | Idempotent script, **dry-run by default**, run separately per environment by an operator (never from CI). For each ACTIVE candidate record without a link: link to the user only if exactly one active verified user has that address **and** the user's `emailVerifiedAt` precedes the candidate's first invitation. Writes `linkMethod: backfill` and an event per record. Everything ambiguous stays unlinked. Report: linked / ambiguous / no-account counts. | None yet. |
| M3 `link` | Portal authorizes by link only; suggestions and claim UI on. | Users with backfilled links see no change. Users whose records were ambiguous see suggestions and claim with a code. |
| M4 cleanup | After one release cycle at `link` with acceptable claim rates, remove the email-derived authorization code path. | None. |

Rollback: from M3, set the flag back to `email`; links stay in the database and are ignored.

## 9. Backward compatibility

- **Portal API:** response shapes for dashboard, assessments, detail and history are unchanged. New endpoints: `GET /candidate-portal/link-suggestions`, `POST /candidate-portal/links/claim` (token or code), `POST /candidate-portal/links/claim/verify`, `DELETE /candidate-portal/links/:candidateId`; one org endpoint to unlink; one admin endpoint for support links.
- **Public assessment flow:** unchanged. Tokens, consent and taking the assessment need no account. The accept page gains an optional "add to my account" step when signed in.
- **Employers:** editing a candidate's email now revokes that candidate's portal link and outstanding invitations. This is a visible behaviour change and needs a note in the employer UI.
- **Data:** additive fields only; no existing field changes meaning; old app versions ignore the new fields.
- **Tests:** the S1 regressions (`s1CandidateLinking.defect.test.ts`, `candidatePortal.api.test.ts`) stay valid and are joined by the tests in section 11.

## 10. Security requirements (acceptance criteria)

1. No link is created from an email match alone; every link records a proof method.
2. A link is created only for an active, verified, non-deleted account, and atomically (no two users can win a race).
3. Portal authorization uses `linkedUserId` only; a user email change neither grants nor removes access.
4. Suggestions never reveal organization names, job titles or counts per organization before a claim.
5. Claim codes: hashed, 15-minute expiry, 5 attempts, rate-limited per user and per IP, single use.
6. Claim refusals are generic and do not disclose the existence or identity of another linked account.
7. Every link and unlink is audited with actor and reason; audit records follow the privacy retention policy.
8. Account deletion and candidate anonymization remove links in the same operation that removes access.
9. The backfill never links ambiguous records and never runs against production without an approved, dry-run-reviewed report.
10. The flag defaults to the current behaviour; production cannot start with an unknown flag value.

## 11. Tests required before enabling `link` mode

- Token claim: success; wrong account email; unverified account; expired or revoked token; already linked to another user (generic refusal); concurrent claims by two users (exactly one wins).
- Code claim: suggestion time rule (records created before `emailVerifiedAt` are not suggested); code expiry, attempts, rate limit; suggestions reveal nothing identifying.
- Lifecycle: user email change keeps access; employer email edit revokes; account deletion and candidate anonymization unlink; self-unlink and org unlink.
- Isolation: a linked user still sees only ACTIVE records; another tenant's records never appear.
- Migration: backfill dry run changes nothing; real run is idempotent; ambiguous cases stay unlinked; `shadow` mode serves the old result.

## 12. Effort and decision needed

Roughly 4–6 engineering days including tests, plus UI copy for the claim flow and the employer email-edit warning. Decisions requested:

1. Adopt durable links (this design), or accept the residual risks R1–R5 with documentation.
2. Approve the R2 squatting mitigation (changes one case of the registration 409 contract).
3. Approve the employer-side behaviour change on candidate email edits.

## 13. QA-5C minimal safe proposal before unrestricted public launch

Status: **proposal only (QA-5C review of QA-BL-046/047). Nothing in this section is implemented.** Reviewed against the current code: `CandidatePortalService.getActiveLinkedCandidates` still matches `EmployerCandidate.email` against the user's current verified email on every read; `register` refuses an existing address with 409 `EMAIL_ALREADY_REGISTERED`; `POST /public/employer-interview-invitations/:token/accept` needs no account. Every email-change path (`PUT /auth/profile`, `PUT /users/:id` and, since QA-5C QA-BL-371, `PUT /admin/users/:id`) resets `isVerified` and clears `emailVerifiedAt`.

### 13.1 Smallest change set (closes R1 recycled address; narrows R3 typo)

1. **Fields:** add `EmployerCandidate.linkedUserId` (optional), `linkedAt` and `linkMethod` (`invitation_token` only, for now). Add one partial unique index `{ organizationId: 1, linkedUserId: 1 }` where `linkedUserId` exists. No new collection.
2. **Token claim:** a user who is signed in, active and verified, and whose email equals `invitation.invitedEmail`, opens or accepts an invitation. The server sets the link with `findOneAndUpdate({ _id, linkedUserId: { $exists: false } })`. That is one atomic write: one person wins and the others are silently not linked. Taking an assessment without an account stays unchanged.
3. **Portal rule** (one query change in `getActiveLinkedCandidates`). An ACTIVE record is shown if either:
   - (a) `linkedUserId == user._id`; or
   - (b) the record is unlinked, its email equals the user's verified email, **and** the record's first invitation `sentAt` (or `createdAt` if none) is later than `user.emailVerifiedAt`.

   A record linked to someone else is never shown. Effect on R1: history written for the previous holder predates the new holder's verification, so it is hidden unless they hold that invitation's token. A candidate who registers only after being invited still has a path: they open the emailed link while signed in, which creates the link.
4. **Unlink in the same write:**
   - candidate anonymization (`EmployerCandidateService` privacy delete) unsets the link;
   - account deletion (`AccountDeletionService`, both the self and admin paths) unsets every link for the user;
   - an employer edit of the candidate's email (`updateCandidate`) unsets the link.
5. **Typo (R3):** links cannot stop a mistyped invitation from reaching a stranger. The email itself already shows the organization and job. At launch, show the employer the candidate email back for confirmation before sending (frontend only; this was the Phase 2D condition). Accept and document the remaining risk.

### 13.2 What can wait until after launch

- the email-code claim and link suggestions (section 4.2);
- support links;
- the `CandidateLinkEvent` collection: use one existing audit event per link and unlink until then;
- self-unlink and organization-unlink endpoints;
- the `email | shadow | link` flag and shadow comparison;
- R2 squatting expiry and the 409 contract change;
- M4 removal of the email path.

R4 (shared mailbox) needs nothing more: one address maps to one account, and a record links to at most one user.

### 13.3 Migration impact

- The fields are additive. Old versions ignore them.
- Build the one partial unique index in the background before deploy. No existing index changes.
- **No backfill is needed for rule (a).** Rule (b) keeps today's visibility for every record created after the holder verified.
- **One known regression to handle:** `EmailVerificationService.backfillLegacyUsersAsVerified` stamped `emailVerifiedAt` at backfill time. Legacy users' older records would therefore be hidden by rule (b) until claimed. Two remedies:
  - a one-off, dry-run-first operator script that links a record only when exactly one active verified user has the address and that user existed before the record's first invitation (`linkMethod: backfill`); ambiguous records stay unlinked;
  - or accept that these users re-open an invitation link.
- Rollback: revert the query. The links stay in the database unused.

### 13.4 Tests required

- **Token claim:**
  - success;
  - account email differs from `invitedEmail`;
  - unverified, inactive or deleted account;
  - expired or revoked token;
  - already linked to another user (generic refusal, nothing revealed);
  - two concurrent claims (exactly one link).
- **Portal rule:**
  - a recycled-address user does not see records whose first invitation predates their `emailVerifiedAt`;
  - an invite-then-register candidate sees nothing until the claim, then sees the record;
  - a register-then-invite candidate sees the record without a claim;
  - a linked user who changes their email keeps their linked records and loses unlinked email matches;
  - another tenant's records and non-ACTIVE records never appear.
- **Unlink:** on candidate anonymization, on account deletion (self and admin) and on an employer email edit.
- **Migration:** the backfill dry run changes nothing; the real run is idempotent; ambiguous records stay unlinked.
- **Regressions:** the existing S1 regressions (`s1CandidateLinking.defect.test.ts`, `candidatePortal.api.test.ts`) still pass.

### 13.5 Recommended decision

Approve 13.1 as a launch prerequisite for **unrestricted public** candidate self-signup. It is about 2 engineering days with tests, and it is the only change that closes R1. A **controlled launch** (invited employers only) may go ahead without it only if R1–R4 are accepted in writing, as recorded for Phase 2D. Defer everything in 13.2 to the first post-launch release. QA-BL-046 and QA-BL-047 stay `review-required-before-production` until the product and security owners record this decision.
