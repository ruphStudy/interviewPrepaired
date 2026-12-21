import { getRetryDelayMs, EMAIL_MAX_ATTEMPTS, EMAIL_RETRY_DELAYS_MS } from '../email';

describe('email retry schedule', () => {
  it('is immediate for the first attempt', () => {
    expect(getRetryDelayMs(1)).toBe(0);
  });

  it('increases across the bounded schedule', () => {
    const delays = [1, 2, 3, 4, 5].map(getRetryDelayMs);
    for (let i = 1; i < delays.length; i++) {
      expect(delays[i]).toBeGreaterThan(delays[i - 1]);
    }
  });

  it('never exceeds the configured max attempts', () => {
    expect(EMAIL_RETRY_DELAYS_MS.length).toBe(EMAIL_MAX_ATTEMPTS);
  });

  it('clamps a request beyond the schedule to the final delay (never grows unbounded)', () => {
    expect(getRetryDelayMs(99)).toBe(EMAIL_RETRY_DELAYS_MS[EMAIL_RETRY_DELAYS_MS.length - 1]);
  });
});
