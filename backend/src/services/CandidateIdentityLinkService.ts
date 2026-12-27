import { Types } from 'mongoose';
import EmployerCandidate, { CandidateLinkMethod } from '../models/EmployerCandidate.model';
import { User } from '../models/user.model';
import { authSecurityEventService } from './AuthSecurityEventService';
import { publicEmployerInterviewInvitationService } from './PublicEmployerInterviewInvitationService';
import { ApiError } from '../utils/ApiError';

/** One generic refusal for every failed claim: it never says whether the token, the account or another link was the reason. */
export const CANDIDATE_LINK_REFUSED_CODE = 'CANDIDATE_LINK_REFUSED';
export const CANDIDATE_LINK_REFUSED_MESSAGE =
  'This assessment could not be added to your account. Make sure you are signed in with the email address the invitation was sent to, or contact the hiring team.';

export type CandidateUnlinkReason = 'candidate_anonymized' | 'candidate_email_changed' | 'account_deleted';

export type CandidateLinkOutcome = 'linked' | 'already_linked' | 'refused';

const LINK_FIELDS_UNSET = { linkedUserId: 1, linkedAt: 1, linkMethod: 1 } as const;

/**
 * QA-BL-046/047 (QA-6B) — durable candidate-to-user identity links, docs/design/candidate-identity-linking.md
 * section 13.1. A link is created only by proof: a signed-in, active, verified account whose email equals the
 * invitation's `invitedEmail` (and the candidate record's current email) presents a valid, unexpired, unrevoked
 * invitation token. The write is one atomic `findOneAndUpdate` conditional on the record having no link, so of two
 * concurrent claims exactly one wins; the loser gets the same generic refusal as every other failure. Links are
 * removed in the same write as candidate anonymization and an employer email edit (EmployerCandidateService) and by
 * account deletion (AccountDeletionService, unlinkAllForUser). Every link and unlink writes one AuthSecurityEvent.
 */
export class CandidateIdentityLinkService {
  /** POST /candidate-portal/links/claim. Idempotent for the same user; any refusal is the generic 409. */
  async claimByInvitationToken(userId: string, rawToken: string): Promise<{ linked: true; alreadyLinked: boolean }> {
    const refused = () => new ApiError(409, CANDIDATE_LINK_REFUSED_MESSAGE, undefined, CANDIDATE_LINK_REFUSED_CODE);

    const user = await User.findById(userId).select('email isVerified isActive isDeleted');
    if (!user || user.isVerified !== true || user.isActive === false || user.isDeleted === true) {
      throw refused();
    }

    let invitation: { organizationId: Types.ObjectId; candidateId: Types.ObjectId; invitedEmail: string };
    try {
      invitation = await publicEmployerInterviewInvitationService.resolveInvitationForClaim(rawToken);
    } catch (error) {
      if (error instanceof ApiError && error.statusCode < 500) throw refused();
      throw error;
    }

    const email = String(user.email).trim().toLowerCase();
    if (invitation.invitedEmail !== email) {
      throw refused();
    }

    const outcome = await this.linkCandidate({
      candidateId: invitation.candidateId,
      organizationId: invitation.organizationId,
      userId: user._id as Types.ObjectId,
      method: 'invitation_token',
      // The record must still carry the invited address: an employer email edit after the invitation was sent moves
      // the record away from this address, so the old token can no longer claim it.
      requireEmail: email,
    });
    if (outcome === 'refused') throw refused();
    return { linked: true, alreadyLinked: outcome === 'already_linked' };
  }

  /**
   * The single atomic link write (first claim wins). Used by the token claim and by the backfill migration.
   * Never overwrites an existing link and never links an anonymized record.
   */
  async linkCandidate(params: {
    candidateId: Types.ObjectId;
    organizationId: Types.ObjectId;
    userId: Types.ObjectId;
    method: CandidateLinkMethod;
    requireEmail?: string;
  }): Promise<CandidateLinkOutcome> {
    const filter: Record<string, unknown> = {
      _id: params.candidateId,
      organizationId: params.organizationId,
      linkedUserId: { $exists: false },
      anonymizedAt: { $exists: false },
    };
    if (params.requireEmail !== undefined) filter.email = params.requireEmail;

    let linked = false;
    try {
      const updated = await EmployerCandidate.findOneAndUpdate(
        filter,
        { $set: { linkedUserId: params.userId, linkedAt: new Date(), linkMethod: params.method } },
        { new: true, projection: { _id: 1 } }
      ).lean();
      linked = Boolean(updated);
    } catch (error: any) {
      // The partial unique index: this person already holds another record in the same organization.
      if (error?.code === 11000) return 'refused';
      throw error;
    }

    if (linked) {
      await authSecurityEventService.record('candidate_record_linked', {
        userId: params.userId,
        metadata: { candidateId: params.candidateId.toString(), organizationId: params.organizationId.toString(), method: params.method },
      });
      return 'linked';
    }

    const current = await EmployerCandidate.findOne({ _id: params.candidateId, organizationId: params.organizationId })
      .select('linkedUserId')
      .lean();
    return current?.linkedUserId && current.linkedUserId.toString() === params.userId.toString() ? 'already_linked' : 'refused';
  }

  /** Audit for an unlink whose `$unset` was written by the caller in the same write as its own change. */
  async recordUnlink(
    previousUserId: Types.ObjectId | undefined,
    candidate: { candidateId: Types.ObjectId | string; organizationId: Types.ObjectId | string },
    reason: CandidateUnlinkReason,
    actorUserId?: string
  ): Promise<void> {
    if (!previousUserId) return;
    await authSecurityEventService.record('candidate_record_unlinked', {
      userId: previousUserId,
      metadata: {
        candidateId: candidate.candidateId.toString(),
        organizationId: candidate.organizationId.toString(),
        reason,
        ...(actorUserId ? { actorUserId } : {}),
      },
    });
  }

  /** Account deletion (self-service and admin): removes every link held by the user, one audit event per record. */
  async unlinkAllForUser(userId: Types.ObjectId | string, actorUserId?: string): Promise<number> {
    const linkedUserId = new Types.ObjectId(userId.toString());
    const rows = await EmployerCandidate.find({ linkedUserId }).select('_id organizationId').lean();
    if (rows.length === 0) return 0;
    const result = await EmployerCandidate.updateMany(
      { _id: { $in: rows.map((r) => r._id) }, linkedUserId },
      { $unset: LINK_FIELDS_UNSET }
    );
    for (const row of rows) {
      // eslint-disable-next-line no-await-in-loop
      await this.recordUnlink(linkedUserId, { candidateId: row._id, organizationId: row.organizationId }, 'account_deleted', actorUserId);
    }
    return result.modifiedCount;
  }
}

export const candidateIdentityLinkService = new CandidateIdentityLinkService();
