/**
 * MSW fake backend server shared by every frontend test (QA Phase 3).
 * A final catch-all answers any API request no test handled with 501 and
 * records it, so a missing handler is visible instead of silently hanging.
 */
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';

export const API = 'http://api.qa.invalid/api/v1';

const unhandled: string[] = [];
export const unhandledApiCalls = () => unhandled.slice();
export const resetUnhandledApiCalls = () => {
  unhandled.length = 0;
};

const catchAll = http.all(`${API}/*`, ({ request }) => {
  unhandled.push(`${request.method} ${new URL(request.url).pathname.replace('/api/v1', '')}`);
  return HttpResponse.json({ success: false, message: 'No handler for this request in the test' }, { status: 501 });
});

export const server = setupServer();
/** Re-installs the catch-all after test handlers (it must stay last). */
export const installCatchAll = () => server.resetHandlers(catchAll);
