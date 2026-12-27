/** QA-BL-082 — strict page/limit parsing for list endpoints without route validators. */
import { parseListPaging } from '../listPaging';
import { ApiError } from '../ApiError';

const opts = { defaultLimit: 20, maxLimit: 100 };

describe('parseListPaging (QA-BL-082)', () => {
  it('[TC-COLLAB-030] absent values take the defaults; valid values are used; a limit above the maximum is clamped', () => {
    expect(parseListPaging({}, opts)).toEqual({ page: 1, limit: 20 });
    expect(parseListPaging({ page: '3', limit: '7' }, opts)).toEqual({ page: 3, limit: 7 });
    expect(parseListPaging({ page: ' 2 ', limit: '500' }, opts)).toEqual({ page: 2, limit: 100 });
    expect(parseListPaging({ page: '', limit: '' }, opts)).toEqual({ page: 1, limit: 20 });
  });

  it.each([
    ['negative page', { page: '-1' }],
    ['zero page', { page: '0' }],
    ['negative limit', { limit: '-5' }],
    ['zero limit', { limit: '0' }],
    ['fractional page', { page: '1.5' }],
    ['non-numeric limit', { limit: 'ten' }],
    ['array page', { page: ['1', '2'] }],
    ['unsafe integer', { page: '99999999999999999999' }],
  ])('[TC-COLLAB-031] %s is a 400 validation error', (_label, query) => {
    let caught: unknown;
    try {
      parseListPaging(query as Record<string, unknown>, opts);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).statusCode).toBe(400);
  });
});
