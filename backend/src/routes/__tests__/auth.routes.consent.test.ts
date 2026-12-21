/**
 * Unit tests for the registration consent-flag validators (PR-PRIVACY-4/5)
 * — run directly against express-validator's ValidationChain, no HTTP
 * server needed (this codebase has no supertest/HTTP-integration test
 * infra).
 */

import { validationResult } from 'express-validator';
import { registerValidation } from '../auth.routes';

async function runValidators(body: Record<string, unknown>) {
  const req: any = { body };
  for (const validator of registerValidation as any[]) {
    // eslint-disable-next-line no-await-in-loop
    await validator.run(req);
  }
  return validationResult(req);
}

const VALID_BASE = { name: 'Jane Doe', email: 'jane@example.com', password: 'longenoughpassword1' };

describe('registerValidation — consent flags', () => {
  it('rejects registration missing both acceptedTerms and acceptedPrivacyPolicy', async () => {
    const result = await runValidators({ ...VALID_BASE });
    expect(result.isEmpty()).toBe(false);
    const fields = result.array().map((e: any) => e.path ?? e.param);
    expect(fields).toEqual(expect.arrayContaining(['acceptedTerms', 'acceptedPrivacyPolicy']));
  });

  it('rejects a truthy-but-not-boolean-true acceptedTerms (e.g. the string "true")', async () => {
    const result = await runValidators({ ...VALID_BASE, acceptedTerms: 'true', acceptedPrivacyPolicy: true });
    expect(result.isEmpty()).toBe(false);
  });

  it('rejects acceptedTerms/acceptedPrivacyPolicy explicitly set to false', async () => {
    const result = await runValidators({ ...VALID_BASE, acceptedTerms: false, acceptedPrivacyPolicy: false });
    expect(result.isEmpty()).toBe(false);
  });

  it('passes with both flags set to literal boolean true', async () => {
    const result = await runValidators({ ...VALID_BASE, acceptedTerms: true, acceptedPrivacyPolicy: true });
    expect(result.isEmpty()).toBe(true);
  });
});
