import crypto from 'crypto';
import { Response, NextFunction } from 'express';
import { User } from '../models/user.model';
import { AuthRequest } from './auth';
import { ApiError } from '../utils/ApiError';

/**
 * Mock authentication middleware for development/testing
 * Automatically creates and uses a test user if no authentication is provided
 * 
 * ⚠️ WARNING: DO NOT USE IN PRODUCTION!
 *
 * QA-6C (default credentials): not mounted on any route. It now refuses to run unless NODE_ENV is exactly
 * 'development' or 'test' (an unset NODE_ENV is refused too), and the test user it creates gets a random
 * per-process password that is never logged or returned — there is no fixed, guessable credential.
 */
const MOCK_AUTH_ENVIRONMENTS = new Set(['development', 'test']);

/** Random for every process; only used so the created account has a password hash at all. */
const MOCK_USER_PASSWORD = crypto.randomBytes(24).toString('base64url');

export const isMockAuthAllowed = (nodeEnv: string | undefined = process.env.NODE_ENV): boolean =>
  !!nodeEnv && MOCK_AUTH_ENVIRONMENTS.has(nodeEnv);

export const mockAuthForDev = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
) => {
  if (!isMockAuthAllowed()) {
    return next(new ApiError(403, 'Mock authentication is disabled outside development and test environments'));
  }
  try {
    // If already authenticated (via real token), skip mock auth
    if (req.user) {
      return next();
    }

    // Find or create test user
    let testUser = await User.findOne({ email: 'test@example.com' });
    
    if (!testUser) {
      testUser = await User.create({
        name: 'Test User',
        email: 'test@example.com',
        password: MOCK_USER_PASSWORD, // random per process; hashed by the model
        role: 'user',
        isActive: true,
        isVerified: true,
      });
    }

    req.user = testUser;
    next();
  } catch (error) {
    console.error('❌ [MockAuth] Error in mockAuthForDev:', error);
    next(error);
  }
};
