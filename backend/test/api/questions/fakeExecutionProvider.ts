/**
 * A scriptable stand-in for the secure code-execution sandbox, installed AT THE PROVIDER BOUNDARY ONLY: tests spy on
 * `getCodeExecutionProvider()` (backend/src/execution/CodeExecutionProvider.ts) so the real
 * EmployerCodingExecutionService orchestration, claim logic, persistence and candidate/employer projections all run
 * unchanged. Nothing executes candidate code. The production build has no sandbox wired (it always reports
 * "unavailable"); everything a test proves with this fake is therefore "mocked-only" for the real runner.
 */
import * as providerModule from '../../../src/execution/CodeExecutionProvider';
import type { CodeExecutionJob, CodeExecutionOutcome, CodeExecutionProvider } from '../../../src/execution/CodeExecutionProvider';

export class FakeExecutionProvider implements CodeExecutionProvider {
  public readonly name = 'qa-fake-sandbox';
  public readonly jobs: CodeExecutionJob[] = [];
  public available = true;
  public languages: string[] | 'all' = 'all';
  public delayMs = 0;
  public behaviour: (job: CodeExecutionJob) => CodeExecutionOutcome | Promise<CodeExecutionOutcome> = (job) => ({
    available: true,
    environment: { runtime: 'qa', version: '1' },
    results: job.testCases.map((t) => ({ testCaseId: t.testCaseId, status: 'passed', durationMs: 12, memoryMb: 8, actualOutput: t.expectedOutput })),
  });

  isAvailable(): boolean {
    return this.available;
  }

  supportsLanguage(language: string): boolean {
    return this.languages === 'all' || this.languages.includes(language);
  }

  async execute(job: CodeExecutionJob): Promise<CodeExecutionOutcome> {
    this.jobs.push(JSON.parse(JSON.stringify(job)));
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.behaviour(job);
  }
}

/** Installs a fresh fake for the current test; restore with jest.restoreAllMocks(). */
export function installFakeProvider(): FakeExecutionProvider {
  const fake = new FakeExecutionProvider();
  jest.spyOn(providerModule, 'getCodeExecutionProvider').mockReturnValue(fake);
  return fake;
}
