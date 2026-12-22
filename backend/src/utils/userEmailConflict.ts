import { Types } from 'mongoose';
import { User, IUser } from '../models/user.model';
import { ApiError } from './ApiError';
import { isDuplicateKeyError } from '../middleware/errorHandler';

/**
 * QA-BL-004: an email change to an address another account already uses is a 409 conflict, never a 500.
 * Shared by PUT /auth/profile and PUT /users/:id so both answer identically.
 */
export const EMAIL_IN_USE_MESSAGE = 'This email is already in use by another account';

export async function assertEmailAvailable(email: string, ownUserId: Types.ObjectId | string): Promise<void> {
  const taken = await User.exists({ email, _id: { $ne: ownUserId } });
  if (taken) {
    throw new ApiError(409, EMAIL_IN_USE_MESSAGE, undefined, 'EMAIL_IN_USE');
  }
}

/** Saves the user; a unique-index race on email (two requests claiming one address at once) gets the same 409. */
export async function saveUserMappingDuplicateEmail(user: IUser): Promise<void> {
  try {
    await user.save();
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(409, EMAIL_IN_USE_MESSAGE, undefined, 'EMAIL_IN_USE');
    }
    throw error;
  }
}
