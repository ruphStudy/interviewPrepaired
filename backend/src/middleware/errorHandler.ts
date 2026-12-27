import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { ApiError } from '../utils/ApiError';
import { logError, logWarn } from './logger';
import { captureException } from '../config/monitoring';

export const errorHandler = (
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
) => {
  const requestId = req.requestId;

  if (err instanceof ApiError) {
    // Expected 4xx client/business errors are noisy at error level — log at
    // warn (still server-side only, full detail never goes to production
    // JSON), reserve error level for genuine 5xx failures.
    const logMeta = { requestId, statusCode: err.statusCode, code: err.code, route: req.originalUrl };
    if (err.statusCode >= 500) {
      logError(err.message, { ...logMeta, stack: err.stack });
      captureException(err, { route: req.originalUrl, requestId, errorCode: err.code });
    } else {
      logWarn(err.message, logMeta);
    }

    res.status(err.statusCode).json({
      success: false,
      message: err.message,
      ...(err.code !== undefined ? { code: err.code } : {}),
      ...(err.errors !== undefined ? { errors: err.errors } : {}),
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  // Mongoose validation/cast errors are client input errors (bad shape/type,
  // or a value that fails a schema `match`/`enum`/length rule) — never a
  // server fault, so they must not surface as a 500. Logged at warn, same as
  // any other expected 4xx.
  if (err.name === 'ValidationError' || err.name === 'CastError') {
    // QA-BL-176: Mongoose's default messages embed the rejected value ("Cast to ObjectId failed for value ..."),
    // which may be a secret. Custom schema messages are kept; any message that would echo the value is replaced.
    const message = safeMongooseMessage(err);
    logWarn(message, { requestId, route: req.originalUrl, errorName: err.name });
    res.status(400).json({
      success: false,
      message,
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  // QA-BL-004: a MongoDB duplicate-key error (E11000) is a conflict with an existing record — typically two concurrent
  // requests racing past a service-level pre-check — never a server fault. 409 with a generic message: the raw driver
  // text names the index and the duplicated value, so it is logged server-side only and never sent to the client.
  if (isDuplicateKeyError(err)) {
    logWarn('Duplicate key conflict', { requestId, route: req.originalUrl, errorName: err.name, message: err.message });
    res.status(409).json({
      success: false,
      message: 'A record with the same details already exists',
      code: 'DUPLICATE_RECORD',
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  // QA-BL-064: multer upload-limit errors (file over the size limit, unexpected field, too many files/parts) are client
  // errors on every multipart route. Fixed, safe messages — multer's own text is not forwarded.
  if (err instanceof multer.MulterError) {
    const mapped = mapMulterError(err);
    logWarn('Rejected upload', { requestId, route: req.originalUrl, errorName: err.name, multerCode: err.code, field: err.field });
    res.status(mapped.status).json({
      success: false,
      message: mapped.message,
      code: mapped.code,
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  // QA-BL-090: body-parser rejections (malformed JSON, body over the size limit, unsupported charset/encoding) carry
  // `type` and a 4xx `status`. They are the client's fault: answer with that status and a fixed, safe message (the
  // parser's text can echo part of the body, so it is logged server-side only).
  const bodyParserError = mapBodyParserError(err);
  if (bodyParserError) {
    logWarn('Rejected request body', { requestId, route: req.originalUrl, bodyParserType: (err as { type?: unknown }).type, message: err.message });
    res.status(bodyParserError.status).json({
      success: false,
      message: bodyParserError.message,
      code: bodyParserError.code,
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  // QA-BL-087 (safety net): a Mongoose optimistic-concurrency failure means another request changed the same document
  // between our read and our save. That is a conflict the client can retry, never a server fault. Services should
  // prefer atomic updates; this mapping only guarantees a residual race is never a 5xx.
  if (err.name === 'VersionError') {
    logWarn('Concurrent modification conflict', { requestId, route: req.originalUrl, errorName: err.name, message: err.message });
    res.status(409).json({
      success: false,
      message: 'This record was modified by another request. Please reload and try again.',
      code: 'CONCURRENT_MODIFICATION',
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  // Unexpected error — full stack and message logged server-side only. The raw error text (database driver, library or
  // runtime messages) is never sent to the client in any environment.
  logError('Unhandled error', { requestId, route: req.originalUrl, message: err.message, stack: err.stack });
  captureException(err, { route: req.originalUrl, requestId });

  res.status(500).json({
    success: false,
    error: 'Internal Server Error',
    message: 'An unexpected error occurred. Please try again later.',
    ...(requestId ? { requestId } : {}),
  });
};

interface MappedClientError {
  status: number;
  message: string;
  code: string;
}

/** QA-BL-064: MulterError -> 413 for the size limit, 400 for every other upload-shape violation. */
export function mapMulterError(err: { code?: string }): MappedClientError {
  switch (err.code) {
    case 'LIMIT_FILE_SIZE':
      return { status: 413, message: 'The uploaded file is larger than the allowed size limit.', code: 'FILE_TOO_LARGE' };
    case 'LIMIT_UNEXPECTED_FILE':
      return { status: 400, message: 'Unexpected file field. Upload the file using the expected form field.', code: 'UNEXPECTED_FILE_FIELD' };
    case 'LIMIT_FILE_COUNT':
      return { status: 400, message: 'Too many files were uploaded.', code: 'TOO_MANY_FILES' };
    default:
      return { status: 400, message: 'The upload request is invalid.', code: 'INVALID_UPLOAD' };
  }
}

/** QA-BL-090: body-parser / raw-body errors, recognised by their `type` plus a 4xx `status`. */
export function mapBodyParserError(err: unknown): MappedClientError | null {
  const e = err as { type?: unknown; status?: unknown; statusCode?: unknown } | null;
  if (!e || typeof e.type !== 'string') return null;
  const status = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : undefined;
  if (status === undefined || status < 400 || status >= 500) return null;
  switch (e.type) {
    case 'entity.parse.failed':
      return { status: 400, message: 'The request body is not valid JSON.', code: 'MALFORMED_BODY' };
    case 'entity.too.large':
      return { status: 413, message: 'The request body is larger than the allowed size limit.', code: 'PAYLOAD_TOO_LARGE' };
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return { status: 415, message: 'The request body encoding is not supported.', code: 'UNSUPPORTED_ENCODING' };
    case 'parameters.too.many':
      return { status: 413, message: 'The request has too many parameters.', code: 'PAYLOAD_TOO_LARGE' };
    case 'request.aborted':
    case 'request.size.invalid':
    case 'stream.encoding.set':
    case 'stream.not.readable':
    case 'entity.verify.failed':
      return { status: 400, message: 'The request body could not be read.', code: 'INVALID_BODY' };
    default:
      return null;
  }
}

/** MongoDB duplicate-key error (code 11000; 11001 on very old servers), as thrown by the driver or wrapped by Mongoose. */
export function isDuplicateKeyError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 11000 || code === 11001;
}

interface MongooseFieldError {
  name?: string;
  kind?: string;
  path?: string;
  value?: unknown;
  message?: string;
}

/** True when the message would reveal the submitted value (default Mongoose cast/enum/match messages do). */
function echoesValue(fieldError: MongooseFieldError): boolean {
  if (fieldError.name === 'CastError') return true;
  const { value, message } = fieldError;
  if (value === undefined || value === null || typeof message !== 'string') return false;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return !!text && text.length > 0 && message.includes(text);
}

function safeFieldMessage(fieldError: MongooseFieldError): string {
  const path = fieldError.path ?? 'value';
  return echoesValue(fieldError) ? `${path}: invalid value` : `${path}: ${fieldError.message ?? 'invalid value'}`;
}

/** QA-BL-176: a client-safe message for a Mongoose ValidationError/CastError that never contains the rejected value. */
export function safeMongooseMessage(err: Error): string {
  const candidate = err as Error & { errors?: Record<string, MongooseFieldError>; _message?: string; path?: string };
  if (err.name === 'CastError') return `Invalid value for ${candidate.path ?? 'a field'}`;
  const fieldErrors = candidate.errors ? Object.values(candidate.errors) : [];
  if (fieldErrors.length === 0) return candidate._message ?? 'Validation failed';
  return `${candidate._message ?? 'Validation failed'}: ${fieldErrors.map(safeFieldMessage).join(', ')}`;
}
