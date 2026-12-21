import { redactSensitive } from '../logRedaction';

describe('redactSensitive', () => {
  it('redacts exact-match sensitive keys (case-insensitive)', () => {
    const input = {
      password: 'hunter2',
      Token: 'abc123',
      AUTHORIZATION: 'Bearer xyz',
      secret: 'shh',
      apiKey: 'key-123',
      signature: 'sig',
      resetToken: 'rt',
      verificationToken: 'vt',
      accessKey: 'ak',
      refreshToken: 'rft',
      jwt: 'jwt-value',
      webhookSecret: 'whs',
    };
    const result = redactSensitive(input) as Record<string, unknown>;
    for (const key of Object.keys(input)) {
      expect(result[key]).toBe('[REDACTED]');
    }
  });

  it('does NOT redact a key that merely contains "token" as a substring of a different name', () => {
    const input = { tokenCount: 42, tokensUsed: 100, myTokenValue: 'safe' };
    const result = redactSensitive(input) as Record<string, unknown>;
    expect(result.tokenCount).toBe(42);
    expect(result.tokensUsed).toBe(100);
    expect(result.myTokenValue).toBe('safe');
  });

  it('recurses into nested objects and arrays', () => {
    const input = {
      user: { name: 'Alice', password: 'hunter2' },
      items: [{ token: 'a' }, { tokenCount: 5 }],
    };
    const result = redactSensitive(input) as any;
    expect(result.user.name).toBe('Alice');
    expect(result.user.password).toBe('[REDACTED]');
    expect(result.items[0].token).toBe('[REDACTED]');
    expect(result.items[1].tokenCount).toBe(5);
  });

  it('never mutates the original input', () => {
    const input = { password: 'hunter2' };
    redactSensitive(input);
    expect(input.password).toBe('hunter2');
  });

  it('passes through primitives, null, and undefined unchanged', () => {
    expect(redactSensitive('hello')).toBe('hello');
    expect(redactSensitive(42)).toBe(42);
    expect(redactSensitive(null)).toBe(null);
    expect(redactSensitive(undefined)).toBe(undefined);
  });
});
