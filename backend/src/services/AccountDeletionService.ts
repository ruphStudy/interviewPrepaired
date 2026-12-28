import crypto from 'crypto';
import { User, IUser } from '../models/user.model';
import { Interview } from '../models/interview.model';
import { EmailSuppression } from '../models/EmailSuppression.model';
import { EmailSuppressionReason } from '../constants/email';
import { PrivacyActionAudit } from '../models/PrivacyActionAudit.model';
import { authSessionService } from './AuthSessionService';
import { ApiError } from '../utils/ApiError';
import { TransientOperationalError } from '../utils/operationalError';
import { PrivacyErrorCode } from '../constants/privacy';
import { platformAdminGuardService } from './PlatformAdminGuardService';
import { deletionPlaceholderEmail } from '../utils/deletionPlaceholder';
import Organization from '../models/Organization.model';
import { OrganizationStatus } from '../constants/organization';
import { candidateIdentityLinkService } from './CandidateIdentityLinkService';
import { interviewAudioService } from './InterviewAudioService';

/**
 * Privacy-safe account deletion. The synchronous phase immediately revokes
 * access and anonymizes the User row; slower content/email cleanup is queued
 * through the existing operational-job path. Financial/audit records are
 * deliberately preserved according to the privacy retention foundation.
 */
const DELETION_CLAIM_TTL_MS = 10 * 60 * 1000;

class AccountDeletionService {
  async requestDeletion(userId: string, currentPassword: string): Promise<{ status: 'processing' }> {
    const user = await User.findById(userId).select('+password');
    if (!user) throw new ApiError(404, 'User not found');
    if (user.isDeleted) return { status: 'processing' };

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      throw new ApiError(401, 'Current password is incorrect', undefined, PrivacyErrorCode.PRIVACY_REAUTH_REQUIRED);
    }

    // QA-BL-055: the last active Super Admin cannot delete their own account.
    return platformAdminGuardService.runAdminRemoval(user._id.toString(), () => this.beginDeletion(user, user._id.toString(), 'self_service'));
  }

  /**
   * Global-admin deletion uses exactly the same privacy lifecycle as
   * self-service deletion, but authorization is enforced by the admin route
   * rather than by asking the target user's password. This avoids the old
   * destructive findByIdAndDelete path that bypassed session revocation,
   * anonymization, email suppression and financial/audit retention.
   */
  async requestDeletionByAdmin(userId: string, actorUserId: string): Promise<{ status: 'processing' }> {
    const user = await User.findById(userId).select('+password');
    if (!user) throw new ApiError(404, 'User not found');
    if (user.isDeleted) return { status: 'processing' };

    if (user._id.toString() === actorUserId) {
      throw new ApiError(400, 'Administrators cannot delete their own account from the admin user-management endpoint');
    }

    // QA-BL-055: serialized with every other admin removal, so two administrators
    // deleting each other concurrently can never leave zero active administrators.
    return platformAdminGuardService.runAdminRemoval(user._id.toString(), () => this.beginDeletion(user, actorUserId, 'admin'));
  }

  private async beginDeletion(
    user: IUser,
    actorUserId: string,
    source: 'self_service' | 'admin'
  ): Promise<{ status: 'processing' }> {
    const originalEmail = user.email;

    // QA-BL-301: checked before the claim too, so a concurrent duplicate request is refused with the same 409 instead
    // of reporting "processing" for a deletion the first request is about to refuse. QA-BL-370 (QA-5C, approved): the
    // same rule applies to Super Admin deletion — the Super Admin transfers ownership first (owner-change route).
    const ownedBeforeClaim = await this.findSoleOwnedOrganizations(user._id.toString());
    if (ownedBeforeClaim.length > 0) throw this.soleOwnerError(ownedBeforeClaim, source);

    // QA-BL-104: exactly one request runs the deletion lifecycle. Concurrent
    // requests (double submit, two admins) see the claim and simply report
    // the deletion as in progress, so there is one audit entry and one job.
    // A claim left by a crashed request can be re-taken after the TTL.
    const now = new Date();
    const claim = await User.updateOne(
      {
        _id: user._id,
        isDeleted: { $ne: true },
        $or: [{ deletionClaimedAt: { $exists: false } }, { deletionClaimedAt: { $lt: new Date(now.getTime() - DELETION_CLAIM_TTL_MS) } }],
      },
      { $set: { deletionClaimedAt: now } }
    );
    if (claim.modifiedCount === 0) {
      return { status: 'processing' };
    }

    // QA-BL-301: the only owner of an organization that is not archived (closed) cannot delete their own account —
    // nobody could administer or close the organization afterwards. Checked after the claim (so it is evaluated once,
    // right before the account is anonymised) and re-checked by the deletion job. QA-BL-370: Super Admin deletion too.
    {
      const owned = await this.findSoleOwnedOrganizations(user._id.toString());
      if (owned.length > 0) {
        await User.updateOne({ _id: user._id, deletionClaimedAt: now }, { $unset: { deletionClaimedAt: 1 } });
        throw this.soleOwnerError(owned, source);
      }
    }

    await PrivacyActionAudit.create({
      action: 'deletion_requested',
      actorUserId: user._id.toString() === actorUserId ? user._id : actorUserId,
      subjectUserId: user._id,
      status: 'processing',
      requestedAt: new Date(),
      metadata: { source },
    });

    await authSessionService.revokeAllSessions(user._id.toString(), 'account_deletion');

    user.isDeleted = true;
    user.isActive = false;
    user.deletedAt = new Date();
    user.name = 'Deleted User';
    user.email = this.buildAnonymizedEmail(user._id.toString());
    user.resetPasswordToken = undefined;
    user.resetPasswordExpire = undefined;
    user.resetPasswordEmailHash = undefined;
    user.emailVerificationTokenHash = undefined;
    user.emailVerificationExpire = undefined;
    user.password = crypto.randomBytes(32).toString('hex');
    await user.save({ validateBeforeSave: false });

    // QA-BL-046/047 (QA-6B): every durable candidate-record link is removed in the synchronous phase, together with
    // the access revocation above (one audit event per record). The deletion job repeats it idempotently.
    await candidateIdentityLinkService.unlinkAllForUser(user._id, actorUserId);

    try {
      const { operationalJobService } = await import('./OperationalJobService');
      const { OperationalJobType } = await import('../constants/operationalJob');
      await operationalJobService.enqueue({
        jobType: OperationalJobType.ACCOUNT_DELETION,
        // QA-BL-301/370: the source tells the job to re-check sole ownership (self-service and Super Admin deletion).
        payload: { userId: user._id.toString(), originalEmail, source },
        idempotencyKey: `account-deletion:${user._id.toString()}`,
      });
    } catch (error) {
      console.error('[AccountDeletionService] Failed to enqueue ACCOUNT_DELETION job', {
        userId: user._id.toString(),
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return { status: 'processing' };
  }

  /**
   * QA-BL-129: the shared deletion placeholder on the reserved `.invalid` TLD (rows deleted earlier keep the legacy
   * `@deleted.inv` form, still recognised). Embeds the user id, so the unique email index is never violated.
   */
  private buildAnonymizedEmail(userId: string): string {
    return deletionPlaceholderEmail(userId);
  }

  /**
   * QA-BL-301: organizations whose owner of record is this user and that are not archived. Ownership is single-owner
   * (Organization.ownerUserId; owner memberships only mirror it), so every such organization is owned by this user alone.
   */
  async findSoleOwnedOrganizations(userId: string): Promise<Array<{ id: string; name: string; type: string; status: string }>> {
    const organizations = await Organization.find({ ownerUserId: userId, status: { $ne: OrganizationStatus.ARCHIVED } })
      .select('name type status')
      .sort({ createdAt: 1 })
      .lean();
    return organizations.map((organization) => ({
      id: String(organization._id),
      name: organization.name,
      type: String(organization.type),
      status: String(organization.status),
    }));
  }

  private soleOwnerError(
    owned: Array<{ id: string; name: string; type: string; status: string }>,
    source: 'self_service' | 'admin' = 'self_service'
  ): ApiError {
    const names = owned.map((organization) => organization.name).join(', ');
    const noun = owned.length === 1 ? 'organization' : 'organizations';
    const message =
      source === 'admin'
        ? `This user is the only owner of ${owned.length} ${noun} (${names}). Transfer ownership (Organizations > Change owner) or archive the ${noun} before deleting this account.`
        : `You are the only owner of ${owned.length} ${noun} (${names}). Transfer ownership or archive the ${noun} before deleting your account.`;
    return new ApiError(
      409,
      message,
      { organizations: owned },
      PrivacyErrorCode.SOLE_OWNER_ORGANIZATIONS
    );
  }

  /** OperationalJob handler. Idempotent after partial failure. */
  async processAccountDeletion(userId: string, originalEmail?: string, source?: string): Promise<void> {
    const user = await User.findById(userId);
    if (!user) return;
    if (!user.isDeleted) throw new ApiError(409, 'Account is not marked for deletion');

    // QA-BL-301: re-checked when the job runs — an ownership change that landed after the request (e.g. an organization
    // transferred to this account while it was being deleted) stops the cleanup with a permanent failure (job
    // dead-lettered with code SOLE_OWNER_ORGANIZATIONS) instead of completing it, so operations can transfer or archive
    // the organization and then retry the job.
    if (source === 'self_service' || source === 'admin') {
      const owned = await this.findSoleOwnedOrganizations(userId);
      if (owned.length > 0) {
        throw this.soleOwnerError(owned, source);
      }
    }

    // QA-BL-046/047 (QA-6B): idempotent repeat of the synchronous unlink (covers a link written in between).
    await candidateIdentityLinkService.unlinkAllForUser(user._id);

    try {
      // IX2 privacy (QA-BL-500): TTS usage rows lose the link to this user's interviews before those are removed.
      await interviewAudioService.unlinkUsageForUser(user._id);
      await Interview.deleteMany({ userId: user._id });
    } catch (error) {
      throw new TransientOperationalError(error instanceof Error ? error.message : 'Failed to remove interview history');
    }

    if (originalEmail) {
      try {
        const normalizedEmail = originalEmail.trim().toLowerCase();
        await EmailSuppression.updateOne(
          { normalizedEmail },
          // QA-BL-058: tagged so it is recognisable as a deletion suppression (lifted while a new account owns the address).
          { $setOnInsert: { normalizedEmail, reason: EmailSuppressionReason.MANUAL, source: 'account_deletion' } },
          { upsert: true }
        );
      } catch (error) {
        throw new TransientOperationalError(error instanceof Error ? error.message : 'Failed to suppress future email delivery');
      }
    }

    await PrivacyActionAudit.updateOne(
      { subjectUserId: user._id, action: 'deletion_requested', status: { $ne: 'completed' } },
      { $set: { status: 'completed', completedAt: new Date() } }
    );
  }
}

export const accountDeletionService = new AccountDeletionService();