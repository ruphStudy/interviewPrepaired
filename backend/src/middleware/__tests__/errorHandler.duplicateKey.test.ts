/**
 * QA-BL-004 — a MongoDB duplicate-key error that reaches the global handler is a 409 conflict, never a 500, and the
 * driver's text (index name and duplicated value) is never sent to the client. [TC-PLAT-ERR-006]
 */
jest.mock('../logger', () => ({ logError: jest.fn(), logWarn: jest.fn() }));
jest.mock('../../config/monitoring', () => ({ captureException: jest.fn() }));

import { errorHandler, isDuplicateKeyError } from '../errorHandler';
import { captureException } from '../../config/monitoring';

function run(err: Error) {
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  errorHandler(err, { requestId: 'req-1', originalUrl: '/api/v1/x' } as any, res, jest.fn());
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
}

function duplicateKeyError(code: number) {
  const err = new Error('E11000 duplicate key error collection: qa.users index: email_1 dup key: { email: "victim@example.com" }');
  err.name = 'MongoServerError';
  (err as any).code = code;
  return err;
}

describe('errorHandler — duplicate key (QA-BL-004)', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([11000, 11001])('[TC-PLAT-ERR-006] code %i becomes 409 DUPLICATE_RECORD with no driver detail and no error report', (code) => {
    const { status, body } = run(duplicateKeyError(code));
    expect(status).toBe(409);
    expect(body).toEqual({ success: false, message: 'A record with the same details already exists', code: 'DUPLICATE_RECORD', requestId: 'req-1' });
    expect(JSON.stringify(body)).not.toMatch(/E11000|email_1|victim@example\.com/);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('other errors with a numeric code are still 500s', () => {
    const err = new Error('boom');
    (err as any).code = 50;
    expect(run(err).status).toBe(500);
    expect(isDuplicateKeyError(err)).toBe(false);
    expect(isDuplicateKeyError(null)).toBe(false);
  });
});
