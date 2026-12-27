/**
 * In-process fake backend for the browser suite (QA Phase 4).
 *
 * Every request the production build sends to the reserved API host (http://api.qa.invalid/api/v1)
 * is intercepted by Playwright and answered here by MSW handlers, the same handler format and the
 * same session fixtures as the Vitest suite (frontend/src/test/fakeBackend.ts). Nothing leaves the
 * machine: there is no backend, database, payment, email or AI provider behind it.
 *
 * Handlers added later win (like MSW's server.use). A request no handler answers gets 501 and is
 * recorded, so a missing fixture shows up as a visible error state and in `unhandled`.
 */
import type { BrowserContext, Route } from '@playwright/test';
import { getResponse, type HttpHandler } from './msw';

export const API_HOST = 'api.qa.invalid';
export const API = `http://${API_HOST}/api/v1`;

export class FakeApi {
  private handlers: HttpHandler[] = [];
  private defaults: HttpHandler[] = [];
  readonly unhandled: string[] = [];
  readonly requests: Array<{ method: string; path: string }> = [];

  /** Add handlers with priority over the ones already added. */
  use(...handlers: HttpHandler[]): this {
    this.handlers = [...handlers, ...this.handlers];
    return this;
  }

  /** Add handlers underneath the existing ones (used for session defaults a test may override). */
  useFallback(...handlers: HttpHandler[]): this {
    this.handlers = [...this.handlers, ...handlers];
    return this;
  }

  /** Lowest-priority defaults shared by every screen (support/fixtures/common.ts). */
  useDefaults(...handlers: HttpHandler[]): this {
    this.defaults = [...this.defaults, ...handlers];
    return this;
  }

  async install(context: BrowserContext): Promise<void> {
    await context.route((url) => url.hostname === API_HOST, (route) => this.answer(route));
  }

  private async answer(route: Route): Promise<void> {
    const req = route.request();
    const origin = (await req.headerValue('origin')) || '*';
    const cors = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': (await req.headerValue('access-control-request-headers')) || 'authorization,content-type',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-expose-headers': 'retry-after,content-disposition',
    };
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    const url = new URL(req.url());
    this.requests.push({ method: req.method(), path: url.pathname.replace('/api/v1', '') + url.search });
    const body = req.postDataBuffer();
    const request = new Request(req.url(), {
      method: req.method(),
      headers: await req.allHeaders(),
      body: body && !['GET', 'HEAD'].includes(req.method()) ? new Uint8Array(body) : undefined,
    });
    let response: Response | undefined;
    try {
      response = await getResponse([...this.handlers, ...this.defaults], request);
    } catch (err) {
      response = new Response(JSON.stringify({ success: false, message: `Fake API handler threw: ${(err as Error).message}` }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!response) {
      this.unhandled.push(`${req.method()} ${url.pathname.replace('/api/v1', '')}`);
      response = new Response(JSON.stringify({ success: false, message: 'No handler for this request in the test' }), {
        status: 501,
        headers: { 'content-type': 'application/json' },
      });
    }
    const headers: Record<string, string> = { ...cors };
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    await route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
  }
}
