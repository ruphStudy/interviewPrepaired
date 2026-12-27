/**
 * QA-6C (default credentials, QA-BL-003 follow-up): the unused dev mock-auth middleware has no fixed password and
 * refuses to run outside NODE_ENV=development/test.
 */
import fs from 'fs';
import path from 'path';

const mockFindOne = jest.fn();
const mockCreate = jest.fn();
jest.mock('../../models/user.model', () => ({
  User: { findOne: (...args: unknown[]) => mockFindOne(...args), create: (...args: unknown[]) => mockCreate(...args) },
}));

import { isMockAuthAllowed, mockAuthForDev } from '../mockAuth';

async function run(nodeEnv: string | undefined, user?: unknown) {
  const saved = process.env.NODE_ENV;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  const req: any = user ? { user } : {};
  const next = jest.fn();
  try {
    await mockAuthForDev(req, {} as any, next);
  } finally {
    process.env.NODE_ENV = saved;
  }
  return { req, next };
}

beforeEach(() => {
  mockFindOne.mockReset();
  mockCreate.mockReset();
});

describe('mockAuthForDev hardening', () => {
  it('[TC-QA6C-OPS-015] refuses to run (403, no database access) unless NODE_ENV is exactly development or test', async () => {
    for (const nodeEnv of ['production', 'staging', '', undefined]) {
      const { req, next } = await run(nodeEnv);
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0]).toMatchObject({ statusCode: 403 });
      expect(req.user).toBeUndefined();
    }
    expect(mockFindOne).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(isMockAuthAllowed('development')).toBe(true);
    expect(isMockAuthAllowed('test')).toBe(true);
    expect(isMockAuthAllowed('production')).toBe(false);
  });

  it('[TC-QA6C-OPS-016] in development the created test user gets a random per-process password (never a fixed one), and the source holds no default password', async () => {
    mockFindOne.mockResolvedValue(null);
    mockCreate.mockImplementation(async (doc: Record<string, unknown>) => ({ _id: 'u1', ...doc }));
    const first = await run('development');
    await run('test');
    expect(first.next).toHaveBeenCalledWith();
    expect(first.req.user).toMatchObject({ email: 'test@example.com' });
    const passwords = mockCreate.mock.calls.map((call) => call[0].password as string);
    expect(passwords[0]).not.toBe('password123');
    expect(passwords[0].length).toBeGreaterThanOrEqual(32);
    expect(passwords[1]).toBe(passwords[0]); // stable within the process, random across processes

    // Already authenticated: untouched.
    const authed = await run('development', { id: 'real' });
    expect(authed.req.user).toEqual({ id: 'real' });

    const source = fs.readFileSync(path.join(__dirname, '..', 'mockAuth.ts'), 'utf8');
    expect(source).not.toMatch(/password123/);
    expect(source).not.toMatch(/password:\s*['"`]/);
  });
});
