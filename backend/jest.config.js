/**
 * Backend Jest configuration (QA Phases 0 and 1).
 *
 * Projects:
 *   unit     existing unit/service tests under src/ plus the QA safety self-test (unchanged behaviour)
 *   api      real HTTP tests (Supertest against the real Express app) on an isolated in-memory MongoDB
 *   defects  regression tests for OPEN application defects. They assert the correct behaviour, so they
 *            fail until the defect is fixed. Run with `npm run test:defects`; reported separately and
 *            never folded into a green total. See qa/catalog/backlog.json.
 *
 * Every project runs under the QA safety guard (test/setup/qaSafety.setup.js): no backend/.env,
 * inert provider keys, loopback-only network.
 */
// MongoDB driver 7 loads `os` with a dynamic import(), which Jest's CommonJS VM rejects unless Node runs with
// --experimental-vm-modules; without it every connection fails the handshake ("Missing required sub-document 'driver'")
// after the server-selection timeout. Fail fast with the fix instead.
if (!`${process.env.NODE_OPTIONS || ''} ${process.execArgv.join(' ')}`.includes('--experimental-vm-modules')) {
  throw new Error('Run Jest with NODE_OPTIONS=--experimental-vm-modules (required by the MongoDB driver 7 in tests); the npm test scripts set it.');
}

const shared = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  // QA safety guard (QA Phase 0): QA-only environment, no backend/.env, loopback-only network.
  setupFiles: ['<rootDir>/test/setup/qaSafety.setup.js'],
  moduleNameMapper: {
    '^dotenv$': '<rootDir>/test/setup/dotenvDisabled.js',
    // puppeteer >= 25 is ESM-only; Jest's CommonJS runtime cannot load it (see the shim).
    '^puppeteer$': '<rootDir>/test/setup/puppeteerShim.js',
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
};

const database = {
  globalSetup: '<rootDir>/test/setup/apiGlobalSetup.js',
  globalTeardown: '<rootDir>/test/setup/apiGlobalTeardown.js',
  // routeHits.setup.ts is inert unless QA_ROUTE_HITS_DIR is set (QA Phase 2 route coverage).
  setupFilesAfterEnv: ['<rootDir>/test/setup/apiDatabase.setup.ts', '<rootDir>/test/setup/routeHits.setup.ts'],
};

module.exports = {
  projects: [
    {
      ...shared,
      displayName: 'unit',
      roots: ['<rootDir>/src', '<rootDir>/test/safety'],
      testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
    },
    {
      ...shared,
      ...database,
      displayName: 'api',
      roots: ['<rootDir>/test/api'],
      testMatch: ['**/*.api.test.ts'],
    },
    {
      ...shared,
      ...database,
      displayName: 'defects',
      roots: ['<rootDir>/test/defects'],
      testMatch: ['**/*.defect.test.ts'],
    },
  ],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/*.test.ts',
    '!src/**/*.spec.ts',
    '!src/**/__tests__/**',
  ],
  // QA-5B (stability): recycle a worker once its heap exceeds this after a test file. Coverage instrumentation and
  // the per-suite in-memory MongoDB made one long-lived worker grow to the 4 GB V8 limit after ~16 minutes and die
  // (two suites SIGTERM'd in the QA-5 run). Recycling changes no test, assertion or timeout. Not applied in band.
  workerIdleMemoryLimit: '1536MB',
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html', 'json-summary'],
  verbose: true,
};
