import { ApiError } from './ApiError';

export interface ListPaging {
  page: number;
  limit: number;
}

export interface ListPagingOptions {
  defaultLimit: number;
  /** Larger requested limits are clamped to this value (the endpoint's existing contract). */
  maxLimit: number;
}

function parsePositiveInt(raw: unknown, field: 'page' | 'limit'): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const text = Array.isArray(raw) ? undefined : String(raw).trim();
  if (text === undefined || !/^\d+$/.test(text)) {
    throw new ApiError(400, `${field === 'page' ? 'Page' : 'Limit'} must be a positive integer`, undefined, 'VALIDATION_ERROR');
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ApiError(400, `${field === 'page' ? 'Page' : 'Limit'} must be a positive integer`, undefined, 'VALIDATION_ERROR');
  }
  return value;
}

/**
 * QA-BL-082: strict page/limit parsing for list endpoints whose routes have no express-validator rules.
 * `parseInt(x) || default` only replaced 0/NaN, so negative values reached skip()/limit() (a 500 with the raw driver
 * error) or were echoed back as pagination. Absent values take the defaults; zero, negative, non-integer or
 * non-numeric values are a 400; a limit above maxLimit is clamped (unchanged behaviour of these endpoints).
 */
export function parseListPaging(query: Record<string, unknown>, options: ListPagingOptions): ListPaging {
  const page = parsePositiveInt(query.page, 'page') ?? 1;
  const limit = Math.min(parsePositiveInt(query.limit, 'limit') ?? options.defaultLimit, options.maxLimit);
  return { page, limit };
}
