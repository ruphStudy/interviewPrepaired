/**
 * PR-LEGAL-1 — `env.termsUrl`/`env.privacyPolicyUrl` now default to this
 * product's OWN real /terms and /privacy pages (never blank, never a
 * fabricated external placeholder) when TERMS_URL/PRIVACY_POLICY_URL are
 * not explicitly configured, and still honor an explicit override.
 * `env` reads `process.env` once at module-load time, so each scenario
 * needs a fresh module registry — same `jest.isolateModules` pattern as
 * storageFactory.test.ts.
 */

function loadEnv(envOverrides: Record<string, string | undefined>) {
  const keys = ['FRONTEND_URL', 'CORS_ORIGIN', 'TERMS_URL', 'PRIVACY_POLICY_URL'];
  const previous: Record<string, string | undefined> = {};
  for (const key of keys) previous[key] = process.env[key];

  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  let env: typeof import('../environment').env;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    env = require('../environment').env;
  });

  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }

  return env!;
}

describe('env.termsUrl / env.privacyPolicyUrl', () => {
  it('default to this product\'s own real /terms and /privacy pages, derived from FRONTEND_URL, when unset', () => {
    const env = loadEnv({ FRONTEND_URL: 'https://app.example.com', CORS_ORIGIN: undefined, TERMS_URL: undefined, PRIVACY_POLICY_URL: undefined });
    expect(env.termsUrl).toBe('https://app.example.com/terms');
    expect(env.privacyPolicyUrl).toBe('https://app.example.com/privacy');
  });

  it('never end up blank/falsy even with no FRONTEND_URL/CORS_ORIGIN configured at all (falls back to the same localhost default frontendUrl itself uses)', () => {
    const env = loadEnv({ FRONTEND_URL: undefined, CORS_ORIGIN: undefined, TERMS_URL: undefined, PRIVACY_POLICY_URL: undefined });
    expect(env.termsUrl).toBeTruthy();
    expect(env.privacyPolicyUrl).toBeTruthy();
    expect(env.termsUrl).toMatch(/\/terms$/);
    expect(env.privacyPolicyUrl).toMatch(/\/privacy$/);
  });

  it('strips a trailing slash from FRONTEND_URL before appending the path, never producing a double slash', () => {
    const env = loadEnv({ FRONTEND_URL: 'https://app.example.com/', CORS_ORIGIN: undefined, TERMS_URL: undefined, PRIVACY_POLICY_URL: undefined });
    expect(env.termsUrl).toBe('https://app.example.com/terms');
    expect(env.privacyPolicyUrl).toBe('https://app.example.com/privacy');
  });

  it('an explicit TERMS_URL/PRIVACY_POLICY_URL always wins over the derived default', () => {
    const env = loadEnv({
      FRONTEND_URL: 'https://app.example.com',
      TERMS_URL: 'https://legal.example.com/terms-of-service',
      PRIVACY_POLICY_URL: 'https://legal.example.com/privacy-policy',
    });
    expect(env.termsUrl).toBe('https://legal.example.com/terms-of-service');
    expect(env.privacyPolicyUrl).toBe('https://legal.example.com/privacy-policy');
  });
});
