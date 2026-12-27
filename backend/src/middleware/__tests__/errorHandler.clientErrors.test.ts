/**
 * Phase 2C — the global error handler maps client-caused library errors to 4xx with fixed, safe messages, and never
 * sends raw database/library/runtime text to a client on a 5xx.
 * QA-BL-090 (body-parser), QA-BL-064 (multer), QA-BL-087 safety net (Mongoose VersionError).
 */
jest.mock('../logger', () => ({ logError: jest.fn(), logWarn: jest.fn() }));
jest.mock('../../config/monitoring', () => ({ captureException: jest.fn() }));

import multer from 'multer';
import mongoose from 'mongoose';
import { errorHandler, mapBodyParserError, mapMulterError } from '../errorHandler';
import { captureException } from '../../config/monitoring';

function run(err: Error) {
  const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  errorHandler(err, { requestId: 'req-2c', originalUrl: '/api/v1/x' } as any, res, jest.fn());
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
}

function bodyParserError(type: string, status: number, message: string) {
  const err = new Error(message) as Error & { type: string; status: number; statusCode: number; expose: boolean };
  err.type = type;
  err.status = status;
  err.statusCode = status;
  err.expose = true;
  return err;
}

describe('errorHandler — client errors and 5xx hygiene (Phase 2C)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('[TC-PLAT-ERR-030] QA-BL-090: malformed JSON is a 400 MALFORMED_BODY without the parser text (which can echo body content)', () => {
    const { status, body } = run(bodyParserError('entity.parse.failed', 400, 'Unexpected token s in JSON at position 7 "secret-body"'));
    expect(status).toBe(400);
    expect(body).toEqual({ success: false, message: 'The request body is not valid JSON.', code: 'MALFORMED_BODY', requestId: 'req-2c' });
    expect(JSON.stringify(body)).not.toContain('secret-body');
    expect(captureException).not.toHaveBeenCalled();
  });

  it('[TC-PLAT-ERR-031] QA-BL-090: a body over the size limit is a 413 PAYLOAD_TOO_LARGE; unsupported charset is 415', () => {
    expect(run(bodyParserError('entity.too.large', 413, 'request entity too large'))).toMatchObject({ status: 413, body: { code: 'PAYLOAD_TOO_LARGE' } });
    expect(run(bodyParserError('charset.unsupported', 415, 'unsupported charset "X"'))).toMatchObject({ status: 415, body: { code: 'UNSUPPORTED_ENCODING' } });
  });

  it('[TC-PLAT-ERR-032] QA-BL-090: an error that merely has a `type` but no 4xx status is not treated as a client error', () => {
    expect(mapBodyParserError(bodyParserError('entity.parse.failed', 500, 'x'))).toBeNull();
    expect(mapBodyParserError(Object.assign(new Error('x'), { type: 'something.else', status: 400 }))).toBeNull();
    expect(mapBodyParserError(null)).toBeNull();
  });

  it('[TC-PLAT-ERR-033] QA-BL-064: multer LIMIT_FILE_SIZE is 413 FILE_TOO_LARGE; unexpected field and other multer limits are 400', () => {
    expect(run(new multer.MulterError('LIMIT_FILE_SIZE', 'file'))).toMatchObject({ status: 413, body: { success: false, code: 'FILE_TOO_LARGE' } });
    expect(run(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'document'))).toMatchObject({ status: 400, body: { code: 'UNEXPECTED_FILE_FIELD' } });
    expect(run(new multer.MulterError('LIMIT_FILE_COUNT'))).toMatchObject({ status: 400, body: { code: 'TOO_MANY_FILES' } });
    expect(run(new multer.MulterError('LIMIT_PART_COUNT'))).toMatchObject({ status: 400, body: { code: 'INVALID_UPLOAD' } });
    expect(mapMulterError({ code: undefined }).status).toBe(400);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('[TC-PLAT-ERR-034] QA-BL-087: a Mongoose VersionError is a 409 CONCURRENT_MODIFICATION without the driver detail', () => {
    const err = new mongoose.Error.VersionError({ _doc: { _id: new mongoose.Types.ObjectId() } } as any, 0, ['questions']);
    const { status, body } = run(err);
    expect(status).toBe(409);
    expect(body.code).toBe('CONCURRENT_MODIFICATION');
    expect(JSON.stringify(body)).not.toMatch(/No matching document|modifiedPaths|version/i);
  });

  it('[TC-PLAT-ERR-035] an unexpected error is a 500 whose body never carries the raw error text, in any environment', () => {
    const previous = process.env.NODE_ENV;
    try {
      for (const env of ['development', 'test', 'production']) {
        process.env.NODE_ENV = env;
        const { status, body } = run(new Error("BSON field 'skip' value must be >= 0, actual value '-40'"));
        expect(status).toBe(500);
        expect(body).toMatchObject({ success: false, error: 'Internal Server Error', requestId: 'req-2c' });
        expect(JSON.stringify(body)).not.toMatch(/BSON|skip/);
      }
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(captureException).toHaveBeenCalled();
  });
});
