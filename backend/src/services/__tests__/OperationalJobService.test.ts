/**
 * Unit tests for OperationalJobService (PR-OPS-1/2) — the generic
 * Mongo-backed persistent job system mirroring EmailRetryService's
 * claim/backoff pattern. The OperationalJob model is mocked; these are
 * pure retry/classification/idempotency-layer tests (the underlying
 * business-service idempotency is already covered by each service's own
 * tests).
 */

jest.mock('../../models/OperationalJob.model', () => ({
  __esModule: true,
  OperationalJob: {
    create: jest.fn(),
    findOne: jest.fn(),
    findById: jest.fn(),
    findOneAndUpdate: jest.fn(),
    find: jest.fn(),
    countDocuments: jest.fn(),
  },
}));

// Phase 6 — INTERVIEW_DEFERRED_ENRICHMENT's handler lazily imports
// InterviewService (the same "avoid a hard circular dependency at
// module-load time" pattern every other handler above it uses). Mocked here
// so dispatching that job type never pulls in InterviewService's own heavy
// dependency graph — InterviewService.performDeferredEnrichment itself is
// covered by its own dedicated test suite.
jest.mock('../InterviewService', () => ({
  __esModule: true,
  default: { performDeferredEnrichment: jest.fn() },
}));

import { OperationalJob } from '../../models/OperationalJob.model';
import { operationalJobService } from '../OperationalJobService';
import { OperationalJobType, DEFAULT_MAX_ATTEMPTS } from '../../constants/operationalJob';
import { TransientOperationalError } from '../../utils/operationalError';
import { ApiError } from '../../utils/ApiError';
import interviewService from '../InterviewService';

const mockCreate = OperationalJob.create as jest.Mock;
const mockFindOne = OperationalJob.findOne as jest.Mock;
const mockFindById = OperationalJob.findById as jest.Mock;

function makeJob(overrides: Partial<any> = {}) {
  const job: any = {
    _id: { toString: () => 'job1' },
    jobType: OperationalJobType.STORAGE_DELETE_RETRY,
    status: 'active',
    attemptCount: 0,
    maxAttempts: DEFAULT_MAX_ATTEMPTS,
    manualRetryCount: 0,
    payload: {},
    ...overrides,
  };
  job.save = jest.fn().mockResolvedValue(job);
  return job;
}

describe('OperationalJobService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('enqueue — idempotency', () => {
    it('returns the existing row on a duplicate idempotencyKey race instead of erroring', async () => {
      const duplicateError: any = new Error('duplicate key');
      duplicateError.code = 11000;
      mockCreate.mockRejectedValue(duplicateError);
      const existing = makeJob({ idempotencyKey: 'storage-delete-retry:abc' });
      mockFindOne.mockResolvedValue(existing);

      const result = await operationalJobService.enqueue({
        jobType: OperationalJobType.STORAGE_DELETE_RETRY,
        payload: { objectKey: 'abc' },
        idempotencyKey: 'storage-delete-retry:abc',
      });

      expect(result).toBe(existing);
      expect(mockFindOne).toHaveBeenCalledWith({ idempotencyKey: 'storage-delete-retry:abc' });
    });

    it('creates a new row when there is no idempotency conflict', async () => {
      mockCreate.mockResolvedValue(makeJob());
      await operationalJobService.enqueue({
        jobType: OperationalJobType.STORAGE_DELETE_RETRY,
        payload: { objectKey: 'xyz' },
        idempotencyKey: 'storage-delete-retry:xyz',
      });
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe('retry classification (recordFailure)', () => {
    it('schedules a future retry (stays pending) for a transient failure with attempts remaining', async () => {
      const job = makeJob({ attemptCount: 0, maxAttempts: 5 });
      await (operationalJobService as any).recordFailure(job, new TransientOperationalError('temporary blip'));

      expect(job.status).toBe('pending');
      expect(job.attemptCount).toBe(1);
      expect(job.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
      expect(job.save).toHaveBeenCalled();
    });

    it('goes straight to dead_letter for a permanent (4xx ApiError) failure regardless of attempts remaining', async () => {
      const job = makeJob({ attemptCount: 0, maxAttempts: 5 });
      await (operationalJobService as any).recordFailure(job, new ApiError(400, 'invalid payload'));

      expect(job.status).toBe('dead_letter');
    });

    it('moves to dead_letter once maxAttempts transient failures have occurred', async () => {
      const job = makeJob({ attemptCount: 0, maxAttempts: 2 });

      await (operationalJobService as any).recordFailure(job, new TransientOperationalError('blip 1'));
      expect(job.status).toBe('pending');
      expect(job.attemptCount).toBe(1);

      await (operationalJobService as any).recordFailure(job, new TransientOperationalError('blip 2'));
      expect(job.status).toBe('dead_letter');
    });

    it('never leaves a raw stack trace in failureMessage (bounded/truncated)', async () => {
      const job = makeJob();
      const longMessage = 'x'.repeat(1000);
      await (operationalJobService as any).recordFailure(job, new TransientOperationalError(longMessage));
      expect(job.failureMessage!.length).toBeLessThanOrEqual(500);
    });
  });

  describe('manualRetry', () => {
    it('allows retrying a dead_letter job', async () => {
      const job = makeJob({ status: 'dead_letter', manualRetryCount: 0 });
      mockFindById.mockResolvedValue(job);

      const result = await operationalJobService.manualRetry('job1', 'admin1');

      expect(result.status).toBe('pending');
      expect(result.manualRetryCount).toBe(1);
      expect(result.adminReviewStatus).toBe('retried');
      expect(result.lastRetriedByAdminUserId).toBe('admin1');
    });

    it.each(['pending', 'active', 'completed', 'cancelled'])('rejects retrying a %s job', async (status) => {
      const job = makeJob({ status });
      mockFindById.mockResolvedValue(job);

      await expect(operationalJobService.manualRetry('job1', 'admin1')).rejects.toThrow(ApiError);
    });

    it('throws JOB_NOT_FOUND for a missing job', async () => {
      mockFindById.mockResolvedValue(null);
      await expect(operationalJobService.manualRetry('missing', 'admin1')).rejects.toThrow(ApiError);
    });
  });

  describe('dispatch — INTERVIEW_DEFERRED_ENRICHMENT (Phase 6)', () => {
    const mockPerformDeferredEnrichment = interviewService.performDeferredEnrichment as jest.Mock;

    it('delegates to InterviewService.performDeferredEnrichment with the payload interviewId/questionIndex', async () => {
      mockPerformDeferredEnrichment.mockResolvedValue(undefined);

      await (operationalJobService as any).dispatch(OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT, {
        interviewId: 'interview1',
        questionIndex: 2,
      });

      expect(mockPerformDeferredEnrichment).toHaveBeenCalledWith('interview1', 2);
    });

    it('rejects a malformed payload (missing interviewId) as a permanent failure, never reaching InterviewService', async () => {
      await expect(
        (operationalJobService as any).dispatch(OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT, { questionIndex: 0 })
      ).rejects.toThrow(ApiError);
      expect(mockPerformDeferredEnrichment).not.toHaveBeenCalled();
    });

    it('rejects a malformed payload (non-integer questionIndex) as a permanent failure', async () => {
      await expect(
        (operationalJobService as any).dispatch(OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT, {
          interviewId: 'interview1',
          questionIndex: 'not-a-number',
        })
      ).rejects.toThrow(ApiError);
      expect(mockPerformDeferredEnrichment).not.toHaveBeenCalled();
    });

    it('propagates a TransientOperationalError thrown by performDeferredEnrichment unchanged (so the job retries)', async () => {
      mockPerformDeferredEnrichment.mockRejectedValue(new TransientOperationalError('model answer generation failed'));

      await expect(
        (operationalJobService as any).dispatch(OperationalJobType.INTERVIEW_DEFERRED_ENRICHMENT, {
          interviewId: 'interview1',
          questionIndex: 0,
        })
      ).rejects.toBeInstanceOf(TransientOperationalError);
    });
  });
});
