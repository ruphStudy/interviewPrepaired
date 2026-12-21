import { ApiError } from '../../utils/ApiError';

describe('ApiError', () => {
  it('should create an error with status code and message', () => {
    const error = new ApiError(404, 'Not found');

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.statusCode).toBe(404);
    expect(error.message).toBe('Not found');
    expect(error.name).toBe('ApiError');
  });

  it('should create an error with additional errors', () => {
    const validationErrors = [
      { field: 'email', message: 'Invalid email' },
      { field: 'password', message: 'Password too short' },
    ];

    const error = new ApiError(400, 'Validation failed', validationErrors);

    expect(error.statusCode).toBe(400);
    expect(error.message).toBe('Validation failed');
    expect(error.errors).toEqual(validationErrors);
  });

  it('should have stack trace', () => {
    const error = new ApiError(500, 'Server error');

    expect(error.stack).toBeDefined();
  });
});
