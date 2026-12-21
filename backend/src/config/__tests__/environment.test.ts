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
