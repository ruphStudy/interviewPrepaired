/**
 * QA-BL-176: validation errors echo the submitted value, so a rejected password is
 * returned in plaintext in the 400 response (backend/src/middleware/validation.ts copies
 * err.value into errors[]). Found by the QA Phase 3 frontend suite (WS1) and confirmed here.
 * Each test asserts the correct behaviour and FAILS until fixed. Do not weaken them.
 */
jest.mock('express-rate-limit', () => require('../api/helpers/rateLimitPassthrough'));

import { api } from '../api/helpers/app';
import { createUserWithToken, authHeader, TEST_PASSWORD } from '../api/helpers/factories';

const REJECTED_PASSWORD = 'qaweak';

describe('Validation errors never echo secrets', () => {
  it('[TC-SEC-LEAK-004] a password rejected on register is not returned in the 400 response', async () => {
    const res = await api().post('/api/v1/auth/register').send({
      name: 'Echo Check',
      email: 'echo-register@qa.example.com',
      password: REJECTED_PASSWORD,
      acceptedTerms: true,
      acceptedPrivacyPolicy: true,
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain(REJECTED_PASSWORD);
  });

  it('[TC-SEC-LEAK-005] a new password rejected on password change is not returned in the 400 response', async () => {
    const { token } = await createUserWithToken({ label: 'echo-change' });
    const res = await api().put('/api/v1/auth/password').set(authHeader(token)).send({ currentPassword: TEST_PASSWORD, newPassword: REJECTED_PASSWORD });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain(REJECTED_PASSWORD);
  });
});
