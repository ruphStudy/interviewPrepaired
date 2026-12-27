import crypto from 'crypto';
import mongoose, { Schema } from 'mongoose';
import { User } from '../models/user.model';
import { ApiError } from '../utils/ApiError';

/**
 * QA-BL-055 — the platform must never be left without an active global
 * administrator (User.role 'admin', active, not deleted).
 *
 * Every operation that can take administrator access away from an account
 * (demotion, deactivation, admin deletion, self-service deletion) runs
 * through `runAdminRemoval`. While the target is currently an active
 * administrator, the check ("is another active administrator left?") and
 * the change itself run under one platform-wide lease, so two concurrent
 * removals (two admins demoting or deleting each other) are serialized and
 * the second one sees the first one's result. Works without multi-document
 * transactions (single-document atomic lease).
 */

const GUARD_ID = 'platform-admin-removal';
const LEASE_MS = 15_000;
const ACQUIRE_POLL_MS = 50;
const ACQUIRE_MAX_ATTEMPTS = 100;

interface IPlatformAdminGuard {
  _id: string;
  token?: string;
  lockedUntil?: Date;
}

const platformAdminGuardSchema = new Schema<IPlatformAdminGuard>(
  {
    _id: { type: String, required: true },
    token: { type: String },
    lockedUntil: { type: Date },
  },
  { collection: 'platform_admin_guard', versionKey: false }
);

export const PlatformAdminGuard =
  (mongoose.models.PlatformAdminGuard as mongoose.Model<IPlatformAdminGuard>) ||
  mongoose.model<IPlatformAdminGuard>('PlatformAdminGuard', platformAdminGuardSchema);

export const LAST_ADMIN_MESSAGE =
  'This change would leave the platform without an active Super Admin. Promote another administrator first.';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ACTIVE_ADMIN_FILTER = { role: 'admin', isActive: true, isDeleted: { $ne: true } } as const;

class PlatformAdminGuardService {
  /** True when the account currently holds active global administrator access. */
  async isActiveAdmin(userId: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(userId)) return false;
    return (await User.countDocuments({ _id: userId, ...ACTIVE_ADMIN_FILTER })) > 0;
  }

  /**
   * Runs `operation`, which may remove administrator access from `targetUserId`.
   * When the target is an active administrator, the operation is refused
   * (400) if no other active administrator would remain; the check and the
   * operation are serialized with every other admin removal.
   */
  async runAdminRemoval<T>(targetUserId: string, operation: () => Promise<T>): Promise<T> {
    if (!(await this.isActiveAdmin(targetUserId))) {
      return operation();
    }

    const token = await this.acquire();
    try {
      // Re-read under the lease: the target may have changed meanwhile.
      if (await this.isActiveAdmin(targetUserId)) {
        const others = await User.countDocuments({ ...ACTIVE_ADMIN_FILTER, _id: { $ne: targetUserId } });
        if (others === 0) {
          throw new ApiError(400, LAST_ADMIN_MESSAGE);
        }
      }
      return await operation();
    } finally {
      await PlatformAdminGuard.updateOne({ _id: GUARD_ID, token }, { $unset: { token: 1, lockedUntil: 1 } });
    }
  }

  private async acquire(): Promise<string> {
    const token = crypto.randomUUID();
    for (let attempt = 0; attempt < ACQUIRE_MAX_ATTEMPTS; attempt++) {
      const now = new Date();
      try {
        // eslint-disable-next-line no-await-in-loop
        const acquired = await PlatformAdminGuard.findOneAndUpdate(
          { _id: GUARD_ID, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }] },
          { $set: { token, lockedUntil: new Date(now.getTime() + LEASE_MS) } },
          { new: true, upsert: true }
        );
        if (acquired?.token === token) return token;
      } catch (error) {
        // Upsert against a held lease collides on _id: that is contention, not failure.
        if ((error as { code?: number })?.code !== 11000) throw error;
      }
      // eslint-disable-next-line no-await-in-loop
      await sleep(ACQUIRE_POLL_MS);
    }
    throw new ApiError(409, 'Another administrator change is in progress — please retry shortly');
  }
}

export const platformAdminGuardService = new PlatformAdminGuardService();
export default platformAdminGuardService;
