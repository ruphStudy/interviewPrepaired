/**
 * Opt-in route-hit recorder (QA Phase 2).
 *
 * Inactive unless QA_ROUTE_HITS_DIR is set. When active, every request a test
 * sends to the real Express app is recorded as { method, path, status } and
 * written to <QA_ROUTE_HITS_DIR>/<random>.jsonl when the test file finishes.
 * `node qa/scripts/route-coverage.js` maps the hits onto the route inventory to
 * show which routes were exercised by an authorized caller with a 2xx answer.
 * It observes only; it never changes a request or a response.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const dir = process.env.QA_ROUTE_HITS_DIR;

if (dir) {
  const hits: { method: string; path: string; status: number }[] = [];
  type Handle = (...args: unknown[]) => unknown;
  let app: { handle: Handle } | undefined;
  let originalHandle: Handle | undefined;

  // Loaded in beforeAll, not at import: by then the test file has imported the app with its own
  // jest.mock() substitutions (e.g. rateLimitPassthrough), and this reuses that same instance.
  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    app = require('../../src/app').default as { handle: Handle };
    const original = app.handle;
    originalHandle = original;
    app.handle = function recordedHandle(this: unknown, ...args: unknown[]) {
      const req = args[0] as { method: string; originalUrl?: string; url: string };
      const res = args[1] as { statusCode: number; on: (event: string, cb: () => void) => void };
      const url = (req.originalUrl || req.url).split('?')[0];
      res.on('finish', () => hits.push({ method: req.method, path: url, status: res.statusCode }));
      return original.apply(this, args);
    };
  });

  afterAll(() => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${crypto.randomBytes(6).toString('hex')}.jsonl`);
    fs.writeFileSync(file, hits.map((h) => JSON.stringify(h)).join('\n') + (hits.length ? '\n' : ''));
    if (app && originalHandle) app.handle = originalHandle;
  });
}
