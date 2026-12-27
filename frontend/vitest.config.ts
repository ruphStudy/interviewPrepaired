/**
 * Frontend unit, component and integration tests (QA Phase 3).
 *
 * - jsdom + React Testing Library; HTTP is answered by an MSW fake backend
 *   (src/test/fakeBackend.ts) so the real axios clients, interceptors and
 *   contexts run unchanged.
 * - QA safety: the API base URL points at a reserved .invalid host and
 *   test-support/qa-guard.cjs refuses every TCP connection, so a request that
 *   escapes MSW can never reach a real backend, database or paid provider.
 * - Bounded parallelism: at most 4 worker processes.
 * - Defect regressions (src/__tests__/defects) assert the correct behaviour of
 *   confirmed open defects, so they fail until fixed. They run separately
 *   (QA_FE_DEFECTS=1, `npm run test:defects`), like backend/test/defects.
 */
const DEFECTS = process.env.QA_FE_DEFECTS === '1';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      env: { VITE_API_BASE_URL: 'http://api.qa.invalid/api/v1' },
      setupFiles: ['./test-support/qa-guard.cjs', './src/test/setup.ts'],
      include: DEFECTS ? ['src/__tests__/defects/**/*.test.{ts,tsx}'] : ['src/**/*.test.{ts,tsx}'],
      exclude: DEFECTS ? ['node_modules/**'] : ['node_modules/**', 'src/__tests__/defects/**'],
      pool: 'forks',
      poolOptions: { forks: { minForks: 1, maxForks: 4 } },
      testTimeout: 15000,
      restoreMocks: true,
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        exclude: ['src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/test/**', 'src/vite-env.d.ts', 'src/main.tsx'],
        reporter: ['text-summary', 'json-summary', 'html'],
        reportsDirectory: './coverage',
      },
    },
  })
);
