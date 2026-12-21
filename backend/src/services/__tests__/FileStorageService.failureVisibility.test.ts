/**
 * PR-OPS-AI-1 — operational visibility for storage failures (section 9/6:
 * "storage failure" must be an alert-ready signal, not just a console line
 * nobody watches). `deleteFileBestEffort` never rethrows (by design — it's
 * a best-effort cleanup path), so its own logError/captureException calls
 * are the ONLY signal a failure here ever produces.
 */

jest.mock('../../storage', () => ({
  __esModule: true,
  getObjectStorageProvider: jest.fn(),
  getLocalObjectStorageProvider: jest.fn().mockReturnValue(null),
}));

jest.mock('../../middleware/logger', () => ({
  __esModule: true,
  logError: jest.fn(),
}));

jest.mock('../../config/monitoring', () => ({
  __esModule: true,
  captureException: jest.fn(),
}));

jest.mock('../OperationalJobService', () => ({
  __esModule: true,
  operationalJobService: { enqueue: jest.fn().mockResolvedValue({}) },
}));

import { getObjectStorageProvider } from '../../storage';
import { logError } from '../../middleware/logger';
import { captureException } from '../../config/monitoring';
import { operationalJobService } from '../OperationalJobService';
import { fileStorageService } from '../FileStorageService';

const mockGetProvider = getObjectStorageProvider as jest.Mock;
const mockLogError = logError as jest.Mock;
const mockCaptureException = captureException as jest.Mock;
const mockEnqueue = operationalJobService.enqueue as jest.Mock;

describe('FileStorageService.deleteFileBestEffort — failure is logged AND captured (never a silent/console-only failure)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('logs the failure via the structured logger (not console.error) and reports it to Sentry via captureException', async () => {
    mockGetProvider.mockReturnValue({
      name: 's3',
      deleteObject: jest.fn().mockRejectedValue(new Error('S3 access denied')),
    });

    await fileStorageService.deleteFileBestEffort('some/object/key.pdf', 'test-context');

    expect(mockLogError).toHaveBeenCalledWith(
      expect.stringContaining('Best-effort delete failed'),
      expect.objectContaining({ objectKey: 'some/object/key.pdf', context: 'test-context' })
    );
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ objectKey: 'some/object/key.pdf', scope: 'deleteFileBestEffort' })
    );
  });

  it('still enqueues a STORAGE_DELETE_RETRY job after logging the failure, so the orphaned object is not just logged but also retried', async () => {
    mockGetProvider.mockReturnValue({
      name: 's3',
      deleteObject: jest.fn().mockRejectedValue(new Error('S3 access denied')),
    });

    await fileStorageService.deleteFileBestEffort('some/object/key.pdf');

    expect(mockEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { objectKey: 'some/object/key.pdf' } })
    );
  });

  it('if enqueueing the retry job ALSO fails, that failure is logged and captured too — never silently dropped', async () => {
    mockGetProvider.mockReturnValue({
      name: 's3',
      deleteObject: jest.fn().mockRejectedValue(new Error('S3 access denied')),
    });
    mockEnqueue.mockRejectedValueOnce(new Error('Job queue unavailable'));

    await fileStorageService.deleteFileBestEffort('some/object/key.pdf');

    expect(mockLogError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to enqueue STORAGE_DELETE_RETRY'),
      expect.objectContaining({ objectKey: 'some/object/key.pdf' })
    );
    expect(mockCaptureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: 'deleteFileBestEffort.enqueueRetry' })
    );
  });

  it('never throws — a storage failure here must never propagate to the caller (best-effort contract)', async () => {
    mockGetProvider.mockReturnValue({
      name: 's3',
      deleteObject: jest.fn().mockRejectedValue(new Error('S3 access denied')),
    });
    await expect(fileStorageService.deleteFileBestEffort('some/object/key.pdf')).resolves.toBeUndefined();
  });
});
