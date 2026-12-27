import { describe, expect, it } from 'vitest';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { http, HttpResponse } from 'msw';
import { formatRetryAfter, getRateLimitMessage } from '../../utils/rateLimit';
import { API, fail, server } from '../../test/fakeBackend';

/** A real axios error produced by a real request answered by MSW. */
async function axiosErrorFor(response: () => Response): Promise<unknown> {
  server.use(http.get(`${API}/qa/rate-limit-probe`, response));
  try {
    await axios.get(`${API}/qa/rate-limit-probe`);
  } catch (error) {
    return error;
  }
  throw new Error('expected the request to fail');
}

describe('utils/rateLimit', () => {
  it('[TC-FE-SESS-040] formats retry-after durations at the second, minute and hour boundaries (rounded up)', () => {
    expect(formatRetryAfter(0)).toBe('1 second');
    expect(formatRetryAfter(-5)).toBe('1 second');
    expect(formatRetryAfter(1)).toBe('1 second');
    expect(formatRetryAfter(1.2)).toBe('2 seconds');
    expect(formatRetryAfter(45)).toBe('45 seconds');
    expect(formatRetryAfter(59)).toBe('59 seconds');
    expect(formatRetryAfter(60)).toBe('1 minute');
    expect(formatRetryAfter(61)).toBe('2 minutes');
    expect(formatRetryAfter(14 * 60)).toBe('14 minutes');
    expect(formatRetryAfter(3599)).toBe('1 hour');
    expect(formatRetryAfter(3600)).toBe('1 hour');
    expect(formatRetryAfter(3601)).toBe('2 hours');
  });

  it('[TC-FE-SESS-041] returns null for anything that is not an HTTP 429 (other statuses, network errors, plain values)', async () => {
    expect(getRateLimitMessage(await axiosErrorFor(() => fail(500, 'Server exploded')))).toBeNull();
    expect(getRateLimitMessage(await axiosErrorFor(() => fail(401, 'Not authorized')))).toBeNull();
    expect(getRateLimitMessage(await axiosErrorFor(() => HttpResponse.error()))).toBeNull();
    expect(getRateLimitMessage(null)).toBeNull();
    expect(getRateLimitMessage(new Error('boom'))).toBeNull();
  });

  it('[TC-FE-SESS-042] uses the backend 429 message verbatim when the body carries one', async () => {
    const error = await axiosErrorFor(() =>
      fail(429, 'Too many login attempts. Please try again in 15 minutes.', 'TOO_MANY_LOGIN_ATTEMPTS', { retryAfterSeconds: 900 })
    );
    expect(getRateLimitMessage(error)).toBe('Too many login attempts. Please try again in 15 minutes.');
  });

  it('[TC-FE-SESS-043] builds a readable message from retryAfterSeconds or the Retry-After header when the body has no message', async () => {
    const fromBody = await axiosErrorFor(() => HttpResponse.json({ retryAfterSeconds: 90 }, { status: 429 }));
    expect(getRateLimitMessage(fromBody)).toBe('Too many requests. Please try again in 2 minutes.');

    const blankMessage = await axiosErrorFor(() => HttpResponse.json({ message: '   ', retryAfterSeconds: 30 }, { status: 429 }));
    expect(getRateLimitMessage(blankMessage)).toBe('Too many requests. Please try again in 30 seconds.');

    const fromHeader = await axiosErrorFor(() => new HttpResponse('Too Many Requests', { status: 429, headers: { 'Retry-After': '7200' } }));
    expect(getRateLimitMessage(fromHeader)).toBe('Too many requests. Please try again in 2 hours.');

    // A plain-object header bag (as older axios adapters produce) is read too.
    const plain = new AxiosError('Request failed with status code 429', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 429,
      statusText: 'Too Many Requests',
      data: '',
      headers: { 'retry-after': '5' },
      config: { headers: new AxiosHeaders() },
    });
    expect(getRateLimitMessage(plain)).toBe('Too many requests. Please try again in 5 seconds.');
  });

  it('[TC-FE-SESS-044] never shows axios\'s raw "status code 429" text: a proxy 429 with no body or hint gets a generic wait message', async () => {
    const error = await axiosErrorFor(() => new HttpResponse('', { status: 429 }));
    const message = getRateLimitMessage(error);
    expect(message).toBe('Too many requests. Please wait a few minutes and try again.');
    expect(message).not.toMatch(/status code/i);

    const invalidHint = await axiosErrorFor(() => HttpResponse.json({ retryAfterSeconds: 'soon' }, { status: 429, headers: { 'Retry-After': '0' } }));
    expect(getRateLimitMessage(invalidHint)).toBe('Too many requests. Please wait a few minutes and try again.');
  });
});
