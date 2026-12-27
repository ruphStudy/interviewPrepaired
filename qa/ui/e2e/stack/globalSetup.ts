import type { FullConfig } from '@playwright/test';

/** Starts the isolated full stack once per run and stops everything it started at the end. */
export default async function globalSetup(_config: FullConfig) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { startStack } = require('./stack.cjs');
  const { info, stop } = await startStack({ base: Number(process.env.QA_E2E_PORT || 4400) });
  // Visible to every worker (Playwright passes globalSetup's environment to workers).
  process.env.QA_E2E_STACK = JSON.stringify(info);
  return async () => {
    await stop();
  };
}
