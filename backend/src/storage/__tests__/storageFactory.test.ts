/**
 * `getObjectStorageProvider()` reads `env` (and therefore `process.env`)
 * once at module-load time, so each scenario needs a fresh module registry
 * — `jest.isolateModules` + `require` (not a static `import`) guarantees
 * that ordering regardless of how imports get compiled/hoisted.
 */
function loadProvider(envOverrides: Record<string, string | undefined>) {
  const keys = ['NODE_ENV', 'STORAGE_PROVIDER', 'STORAGE_BUCKET', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];
  const previous: Record<string, string | undefined> = {};
  for (const key of keys) previous[key] = process.env[key];

  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  let getObjectStorageProvider: typeof import('../index').getObjectStorageProvider;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    getObjectStorageProvider = require('../index').getObjectStorageProvider;
  });

  const result = getObjectStorageProvider!();

  for (const key of keys) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }

  return result;
}

describe('getObjectStorageProvider — production safety', () => {
  it('refuses the local provider in production even when STORAGE_PROVIDER=local', () => {
    const provider = loadProvider({
      NODE_ENV: 'production',
      STORAGE_PROVIDER: 'local',
      STORAGE_BUCKET: undefined,
      AWS_REGION: undefined,
      AWS_ACCESS_KEY_ID: undefined,
      AWS_SECRET_ACCESS_KEY: undefined,
    });
    expect(provider).toBeNull();
  });

  it('selects the local provider in development when STORAGE_PROVIDER=local', () => {
    const provider = loadProvider({
      NODE_ENV: 'development',
      STORAGE_PROVIDER: 'local',
      STORAGE_BUCKET: undefined,
      AWS_REGION: undefined,
      AWS_ACCESS_KEY_ID: undefined,
      AWS_SECRET_ACCESS_KEY: undefined,
    });
    expect(provider).not.toBeNull();
    expect(provider?.name).toBe('local');
  });

  it('returns null when STORAGE_PROVIDER=s3 but credentials are incomplete (never a silent local fallback)', () => {
    const provider = loadProvider({
      NODE_ENV: 'production',
      STORAGE_PROVIDER: 's3',
      STORAGE_BUCKET: 'my-bucket',
      AWS_REGION: undefined,
      AWS_ACCESS_KEY_ID: undefined,
      AWS_SECRET_ACCESS_KEY: undefined,
    });
    expect(provider).toBeNull();
  });

  it('selects the S3 provider when fully configured', () => {
    const provider = loadProvider({
      NODE_ENV: 'production',
      STORAGE_PROVIDER: 's3',
      STORAGE_BUCKET: 'my-bucket',
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'secret',
    });
    expect(provider).not.toBeNull();
    expect(provider?.name).toBe('s3');
  });
});
