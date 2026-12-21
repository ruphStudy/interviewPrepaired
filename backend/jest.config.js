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
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
};

const database = {
  globalSetup: '<rootDir>/test/setup/apiGlobalSetup.js',
  globalTeardown: '<rootDir>/test/setup/apiGlobalTeardown.js',
  setupFilesAfterEnv: ['<rootDir>/test/setup/apiDatabase.setup.ts'],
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
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html', 'json-summary'],
  verbose: true,
};
