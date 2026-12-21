import crypto from 'crypto';

function signSvix(id: string, timestamp: string, rawBody: string, secret: string): string {
  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signedContent = `${id}.${timestamp}.${rawBody}`;
  const sig = crypto.createHmac('sha256', secretBytes).update(signedContent).digest('base64');
  return `v1,${sig}`;
}

describe('EmailWebhookService.verifySignature (Svix format)', () => {
  const secret = 'whsec_dGVzdC1zZWNyZXQta2V5LWZvci1zaWduaW5n';
  const id = 'msg_test123';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = Buffer.from(JSON.stringify({ type: 'email.delivered', data: { email_id: 'abc' } }));

  // `env.emailWebhookSecret` is read once at module-load time, so the
  // secret must be set BEFORE requiring the service in each test — using
  // `jest.isolateModules` + `require` (not a static `import`) guarantees
  // that ordering regardless of how imports get compiled/hoisted.
  function loadServiceWithSecret(secretValue: string) {
    process.env.EMAIL_WEBHOOK_SECRET = secretValue;
    let service: typeof import('../EmailWebhookService').emailWebhookService;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      service = require('../EmailWebhookService').emailWebhookService;
    });
    return service!;
  }

  it('accepts a correctly computed signature', () => {
    const service = loadServiceWithSecret(secret);
    const signature = signSvix(id, timestamp, rawBody.toString('utf8'), secret);
    expect(service.verifySignature(rawBody, { id, timestamp, signature })).toBe(true);
  });

  it('accepts when multiple space-separated signatures are present and one matches', () => {
    const service = loadServiceWithSecret(secret);
    const validSig = signSvix(id, timestamp, rawBody.toString('utf8'), secret);
    const signature = `v1,bm90dGhlcmlnaHRvbmU= ${validSig}`;
    expect(service.verifySignature(rawBody, { id, timestamp, signature })).toBe(true);
  });

  it('rejects a tampered body', () => {
    const service = loadServiceWithSecret(secret);
    const signature = signSvix(id, timestamp, rawBody.toString('utf8'), secret);
    const tamperedBody = Buffer.from(JSON.stringify({ type: 'email.delivered', data: { email_id: 'DIFFERENT' } }));
    expect(service.verifySignature(tamperedBody, { id, timestamp, signature })).toBe(false);
  });

  it('rejects a signature computed with the wrong secret', () => {
    const service = loadServiceWithSecret(secret);
    const signature = signSvix(id, timestamp, rawBody.toString('utf8'), 'whsec_d3Jvbmctc2VjcmV0');
    expect(service.verifySignature(rawBody, { id, timestamp, signature })).toBe(false);
  });

  it('rejects when required headers are missing', () => {
    const service = loadServiceWithSecret(secret);
    expect(service.verifySignature(rawBody, { id, timestamp, signature: undefined })).toBe(false);
    expect(service.verifySignature(rawBody, { id: undefined, timestamp, signature: 'v1,x' })).toBe(false);
  });

  it('rejects any signature when no webhook secret is configured', () => {
    const service = loadServiceWithSecret('');
    const signature = signSvix(id, timestamp, rawBody.toString('utf8'), secret);
    expect(service.verifySignature(rawBody, { id, timestamp, signature })).toBe(false);
  });
});
