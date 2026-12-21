import { Request, Response } from 'express';
import { requestId } from '../requestId';

function mockReqRes(headers: Record<string, string> = {}) {
  const req = { headers } as unknown as Request;
  const setHeader = jest.fn();
  const res = { setHeader } as unknown as Response;
  const next = jest.fn();
  return { req, res, next, setHeader };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('requestId middleware', () => {
  it('generates a UUID when no X-Request-Id header is sent', () => {
    const { req, res, next, setHeader } = mockReqRes();
    requestId(req, res, next);

    expect(req.requestId).toMatch(UUID_PATTERN);
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', req.requestId);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('accepts a well-formed incoming X-Request-Id', () => {
    const { req, res, next } = mockReqRes({ 'x-request-id': 'client-trace-abc123_XYZ' });
    requestId(req, res, next);

    expect(req.requestId).toBe('client-trace-abc123_XYZ');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('replaces a malformed incoming X-Request-Id with a freshly generated UUID', () => {
    const { req, res, next } = mockReqRes({ 'x-request-id': 'not valid! has spaces & symbols <script>' });
    requestId(req, res, next);

    expect(req.requestId).toMatch(UUID_PATTERN);
    expect(req.requestId).not.toContain('<script>');
  });

  it('replaces an over-long incoming X-Request-Id with a freshly generated UUID', () => {
    const { req, res, next } = mockReqRes({ 'x-request-id': 'a'.repeat(200) });
    requestId(req, res, next);

    expect(req.requestId).toMatch(UUID_PATTERN);
  });
});
