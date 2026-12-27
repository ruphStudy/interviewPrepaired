/**
 * QA-BL-005 — focused limit against invitation-token guessing on the public candidate-assessment routes, exercised
 * through the real app and the real express-rate-limit (no passthrough). The AI interview and per-token action limits
 * are pinned in src/middleware/__tests__/abuseRateLimits.test.ts.
 */
import crypto from 'crypto';
import { api } from '../helpers/app';

const PUBLIC = '/api/v1/public/employer-interview-invitations';
const randomToken = () => crypto.randomBytes(32).toString('base64url');

describe('Public invitation token-guess limit (QA-BL-005)', () => {
  it('[TC-PLAT-RL-004] 30 unknown-token lookups from one client are answered 404; the 31st is 429 RATE_LIMITED; malformed tokens (400) are not counted', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await api().get(`${PUBLIC}/short`)).status).toBe(400);
    }
    for (let i = 0; i < 30; i++) {
      const res = await api().get(`${PUBLIC}/${randomToken()}`);
      expect(res.status).toBe(404);
    }
    const blocked = await api().get(`${PUBLIC}/${randomToken()}/consent`);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ success: false, code: 'RATE_LIMITED' });
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});
