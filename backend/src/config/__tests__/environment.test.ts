import { getProductionConfigProblems, ProductionSafetyCheckInput } from '../environment';

function baseValidProdConfig(): ProductionSafetyCheckInput {
  return {
    nodeEnv: 'production',
    jwtSecret: 'a'.repeat(40),
    storageProvider: 's3',
    emailDevMode: false,
    corsOrigin: 'https://app.example.com',
  };
}

describe('getProductionConfigProblems', () => {
  it('accepts a fully-valid production config', () => {
    expect(getProductionConfigProblems(baseValidProdConfig())).toEqual([]);
  });

  it('never blocks a non-production environment, even with every unsafe value set', () => {
    const problems = getProductionConfigProblems({
      nodeEnv: 'development',
      jwtSecret: 'your-secret-key',
      storageProvider: 'local',
      emailDevMode: true,
      corsOrigin: '*',
    });
    expect(problems).toEqual([]);
  });

  it('rejects a missing JWT secret', () => {
    const problems = getProductionConfigProblems({ ...baseValidProdConfig(), jwtSecret: '' });
    expect(problems.some((p) => /JWT_SECRET/.test(p))).toBe(true);
  });

  it('rejects the known-weak default JWT secret', () => {
    const problems = getProductionConfigProblems({ ...baseValidProdConfig(), jwtSecret: 'your-secret-key' });
    expect(problems.some((p) => /JWT_SECRET/.test(p))).toBe(true);
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    const problems = getProductionConfigProblems({ ...baseValidProdConfig(), jwtSecret: 'short' });
    expect(problems.some((p) => /JWT_SECRET/.test(p))).toBe(true);
  });

  it('rejects STORAGE_PROVIDER=local in production', () => {
    const problems = getProductionConfigProblems({ ...baseValidProdConfig(), storageProvider: 'local' });
    expect(problems.some((p) => /STORAGE_PROVIDER/.test(p))).toBe(true);
  });

  it('rejects EMAIL_DEV_MODE=true in production', () => {
    const problems = getProductionConfigProblems({ ...baseValidProdConfig(), emailDevMode: true });
    expect(problems.some((p) => /EMAIL_DEV_MODE/.test(p))).toBe(true);
  });

  it('rejects wildcard CORS origin (invalid combined with credentials:true)', () => {
    const problems = getProductionConfigProblems({ ...baseValidProdConfig(), corsOrigin: '*' });
    expect(problems.some((p) => /CORS_ORIGIN/.test(p))).toBe(true);
  });

  it('rejects a wildcard hidden inside a comma-separated CORS origin list', () => {
    const problems = getProductionConfigProblems({
      ...baseValidProdConfig(),
      corsOrigin: 'https://app.example.com,*',
    });
    expect(problems.some((p) => /CORS_ORIGIN/.test(p))).toBe(true);
  });

  it('reports every problem at once rather than stopping at the first', () => {
    const problems = getProductionConfigProblems({
      nodeEnv: 'production',
      jwtSecret: '',
      storageProvider: 'local',
      emailDevMode: true,
      corsOrigin: '*',
    });
    expect(problems.length).toBe(4);
  });
});

/** Loads a fresh copy of the environment module with the given variables (others removed), then restores process.env. */
function loadEnvWith(vars: Record<string, string | undefined>): typeof import('../environment') {
  const saved = { ...process.env };
  for (const key of ['NODE_ENV', 'JWT_SECRET', 'RATE_LIMIT_STORE', 'RATE_LIMIT_SINGLE_INSTANCE']) delete process.env[key];
  Object.assign(process.env, vars);
  let mod: typeof import('../environment');
  try {
    jest.isolateModules(() => {
      mod = require('../environment');
    });
  } finally {
    process.env = saved;
  }
  return mod!;
}

describe('QA-6C production configuration gate (QA-BL-132, default credentials)', () => {
  it('[TC-QA6C-OPS-010] the rate-limit store defaults to the shared mongo store in production and to memory in development/test', () => {
    expect(loadEnvWith({ NODE_ENV: 'production' }).env.rateLimitStore).toBe('mongo');
    expect(loadEnvWith({ NODE_ENV: 'development' }).env.rateLimitStore).toBe('memory');
    expect(loadEnvWith({ NODE_ENV: 'test' }).env.rateLimitStore).toBe('memory');
    expect(loadEnvWith({ NODE_ENV: 'development', RATE_LIMIT_STORE: 'Mongo ' }).env.rateLimitStore).toBe('mongo');
  });

  it('[TC-QA6C-OPS-011] production refuses RATE_LIMIT_STORE=memory unless RATE_LIMIT_SINGLE_INSTANCE=true, refuses an unknown store, accepts mongo; development is never blocked', () => {
    const memory = getProductionConfigProblems({ ...baseValidProdConfig(), rateLimitStore: 'memory', rateLimitSingleInstance: false });
    expect(memory).toHaveLength(1);
    expect(memory[0]).toMatch(/RATE_LIMIT_STORE=memory.*RATE_LIMIT_SINGLE_INSTANCE=true/);
    expect(getProductionConfigProblems({ ...baseValidProdConfig(), rateLimitStore: 'memory', rateLimitSingleInstance: true })).toEqual([]);
    expect(getProductionConfigProblems({ ...baseValidProdConfig(), rateLimitStore: 'redis' }).join(' ')).toMatch(/RATE_LIMIT_STORE must be "mongo" or "memory"/);
    expect(getProductionConfigProblems({ ...baseValidProdConfig(), rateLimitStore: 'mongo' })).toEqual([]);
    expect(getProductionConfigProblems({ ...baseValidProdConfig(), nodeEnv: 'development', rateLimitStore: 'memory' })).toEqual([]);

    // End to end through the real env object: explicit memory in production is refused, the override admits it.
    const explicitMemory = loadEnvWith({ NODE_ENV: 'production', JWT_SECRET: 'b'.repeat(40), RATE_LIMIT_STORE: 'memory' });
    expect(explicitMemory.getProductionConfigProblems(explicitMemory.env).join(' ')).toMatch(/RATE_LIMIT_STORE=memory/);
    const singleInstance = loadEnvWith({ NODE_ENV: 'production', JWT_SECRET: 'b'.repeat(40), RATE_LIMIT_STORE: 'memory', RATE_LIMIT_SINGLE_INSTANCE: 'true' });
    expect(singleInstance.getProductionConfigProblems(singleInstance.env).join(' ')).not.toMatch(/RATE_LIMIT_STORE/);
  });

  it('[TC-QA6C-OPS-012] the hardcoded JWT fallback (no JWT_SECRET) is refused by the production gate, and local development keeps working with it', () => {
    const prod = loadEnvWith({ NODE_ENV: 'production' });
    expect(prod.env.jwtSecret).toBe('your-secret-key');
    expect(prod.getProductionConfigProblems(prod.env).join(' ')).toMatch(/JWT_SECRET is missing, a known-weak default/);
    const dev = loadEnvWith({ NODE_ENV: 'development' });
    expect(dev.env.jwtSecret).toBe('your-secret-key');
    expect(dev.getProductionConfigProblems(dev.env)).toEqual([]);
  });
});

describe('QA-BL-450 shipped JWT placeholders are refused in production', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require('fs') as typeof import('fs');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const path = require('path') as typeof import('path');
  const backendRoot = path.join(__dirname, '..', '..', '..');
  const shippedJwtSecrets = (): string[] => {
    const example = fs.readFileSync(path.join(backendRoot, '.env.example'), 'utf8');
    return [...example.matchAll(/^JWT_SECRET=(.+)$/gm)].map((m) => m[1].trim());
  };

  it('[TC-QA6C-OPS-014] the JWT_SECRET placeholder shipped in .env.example (>= 32 characters) is refused by the production gate, docker-compose.yml ships no JWT_SECRET literal (QA-BL-452: required interpolation only), and a random secret is accepted', () => {
    const compose = fs.readFileSync(path.join(backendRoot, 'docker-compose.yml'), 'utf8');
    const composeValues = [...compose.matchAll(/JWT_SECRET:\s*(\S+)/g)].map((m) => m[1].trim());
    expect(composeValues.length).toBeGreaterThanOrEqual(2);
    for (const value of composeValues) expect(value).toBe('${JWT_SECRET:?set');
    const shipped = shippedJwtSecrets();
    expect(shipped.length).toBeGreaterThanOrEqual(1);
    for (const jwtSecret of shipped) {
      expect(jwtSecret.length).toBeGreaterThanOrEqual(32);
      expect(getProductionConfigProblems({ ...baseValidProdConfig(), jwtSecret }).join(' ')).toMatch(/JWT_SECRET/);
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const random = (require('crypto') as typeof import('crypto')).randomBytes(32).toString('hex');
    expect(getProductionConfigProblems({ ...baseValidProdConfig(), jwtSecret: random })).toEqual([]);
  });
});
