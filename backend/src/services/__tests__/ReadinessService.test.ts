/**
 * Unit test of the readiness computation function (PR-OPS-4). No
 * supertest/HTTP-level test infra exists yet in this codebase (checked
 * src/**\/__tests__ conventions first) — per the task's own fallback
 * guidance, a unit test of the readiness-computation function alone is an
 * acceptable substitute rather than introducing a new heavy dependency.
 */
import { computeReadiness } from '../ReadinessService';

describe('computeReadiness', () => {
  it('returns not_ready/503-shape when the database is not connected (readyState !== 1)', () => {
    const result = computeReadiness(0); // 0 = disconnected
    expect(result.status).toBe('not_ready');
    expect(result.dependencies.database).toBe('unavailable');
  });

  it('returns ready when the database is connected (readyState === 1)', () => {
    const result = computeReadiness(1);
    expect(result.status).toBe('ready');
    expect(result.dependencies.database).toBe('ok');
  });

  it('treats readyState 2 (connecting) and 3 (disconnecting) as not ready', () => {
    expect(computeReadiness(2).status).toBe('not_ready');
    expect(computeReadiness(3).status).toBe('not_ready');
  });

  it('never includes a raw credential/URI value — only ok/unavailable/configured/not-configured', () => {
    const result = computeReadiness(1);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/mongodb:\/\//);
    expect(serialized).not.toMatch(/https?:\/\//);
  });
});
