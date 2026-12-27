/**
 * QA-6B — deterministic pagination of the employer lists that sorted on one timestamp only (QA-BL-391 follow-up,
 * observation list): candidates, jobs, job status history, applications, collaboration mentions and notifications.
 * Each now sorts { <timestamp>: -1, _id: -1 } (unique tie-breaker in the same direction).
 *
 * Rows are inserted directly through the driver with one identical timestamp so the tie is forced (in ascending _id
 * order, as a bulk write produces), then every page is read several times. Every row must appear exactly once, newest
 * first and _id-descending within the tie, identical on every read.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { as, companyWithStaff, CompanyContext } from './fixtures';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobStatusHistory from '../../../src/models/EmployerJobStatusHistory.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerJobApplicationNote from '../../../src/models/EmployerJobApplicationNote.model';
import EmployerCollaborationNotification from '../../../src/models/EmployerCollaborationNotification.model';

const SAME_INSTANT = new Date('2026-12-01T10:00:00.000Z');
const LATER = new Date('2026-12-01T10:00:01.000Z');
const TIED = 13;
const LIMIT = 5;
const READS = 4;

type Row = Record<string, unknown> & { _id: Types.ObjectId };

/** Inserts TIED rows at SAME_INSTANT and 2 at LATER (ascending _id); returns the expected newest-first order. */
async function seed(collection: { insertMany: (docs: Row[]) => Promise<unknown> }, make: (i: number, at: Date) => Row): Promise<string[]> {
  const tied = Array.from({ length: TIED }, (_, i) => make(i, SAME_INSTANT));
  const later = Array.from({ length: 2 }, (_, i) => make(TIED + i, LATER));
  await collection.insertMany([...tied, ...later]);
  const desc = (rows: Row[]) => rows.map((r) => r._id.toString()).sort().reverse();
  return [...desc(later), ...desc(tied)];
}

async function readAll(ctx: CompanyContext, path: string, key: string, idField = 'id'): Promise<string[][]> {
  const total = TIED + 2;
  const reads: string[][] = [];
  for (let r = 0; r < READS; r++) {
    const ids: string[] = [];
    for (let page = 1; page <= Math.ceil(total / LIMIT); page++) {
      const sep = path.includes('?') ? '&' : '?';
      // eslint-disable-next-line no-await-in-loop
      const res = await api().get(`${ctx.base}${path}${sep}page=${page}&limit=${LIMIT}`).set(as(ctx.staff.owner));
      expect(res.status).toBe(200);
      expect(res.body.data.pagination).toMatchObject({ page, limit: LIMIT, total });
      ids.push(...res.body.data[key].map((row: Record<string, string>) => row[idField]));
    }
    reads.push(ids);
  }
  return reads;
}

function expectDeterministic(reads: string[][], expected: string[]) {
  for (const ids of reads) {
    expect(new Set(ids).size).toBe(expected.length);
    expect(ids).toEqual(expected);
  }
}

describe('QA-6B deterministic employer list pagination (equal timestamps)', () => {
  let ctx: CompanyContext;
  beforeEach(async () => {
    ctx = await companyWithStaff();
  });
  const base = () => ({ organizationId: ctx.organization._id, createdByMembershipId: ctx.staff.owner.member._id });

  it('[TC-QA6B-PAGE-001] GET .../candidates: rows sharing createdAt appear exactly once, newest first then _id descending, on every read', async () => {
    const expected = await seed(EmployerCandidate.collection as never, (i, at) => ({
      _id: new Types.ObjectId(),
      ...base(),
      firstName: `Tie${i}`,
      lastName: 'Candidate',
      email: `tie-${i}-${new Types.ObjectId().toString()}@qa.example.com`,
      source: 'manual',
      status: 'active',
      createdAt: at,
      updatedAt: at,
    }));
    expectDeterministic(await readAll(ctx, '/candidates', 'candidates'), expected);
  });

  it('[TC-QA6B-PAGE-002] GET .../jobs: rows sharing createdAt appear exactly once in a deterministic order', async () => {
    const expected = await seed(EmployerJob.collection as never, (i, at) => ({
      _id: new Types.ObjectId(),
      ...base(),
      title: `Tie Job ${i}`,
      status: 'draft',
      createdAt: at,
      updatedAt: at,
    }));
    expectDeterministic(await readAll(ctx, '/jobs', 'jobs'), expected);
  });

  it('[TC-QA6B-PAGE-003] GET .../jobs/:jobId/status-history: rows sharing changedAt appear exactly once in a deterministic order', async () => {
    const job = await EmployerJob.create({ ...base(), title: 'History Job' });
    const expected = await seed(EmployerJobStatusHistory.collection as never, (_i, at) => ({
      _id: new Types.ObjectId(),
      organizationId: ctx.organization._id,
      jobId: job._id,
      fromStatus: 'open',
      toStatus: 'paused',
      changedByMembershipId: ctx.staff.owner.member._id,
      changedAt: at,
      createdAt: at,
      updatedAt: at,
    }));
    expectDeterministic(await readAll(ctx, `/jobs/${job._id}/status-history`, 'history'), expected);
  });

  it('[TC-QA6B-PAGE-004] GET .../applications: rows sharing createdAt appear exactly once in a deterministic order', async () => {
    const job = await EmployerJob.create({ ...base(), title: 'Applications Job' });
    const expected = await seed(EmployerJobApplication.collection as never, (_i, at) => ({
      _id: new Types.ObjectId(),
      ...base(),
      jobId: job._id,
      candidateId: new Types.ObjectId(),
      status: 'applied',
      source: 'manual',
      appliedAt: at,
      createdAt: at,
      updatedAt: at,
    }));
    expectDeterministic(await readAll(ctx, `/applications?jobId=${job._id}`, 'applications'), expected);
  });

  it('[TC-QA6B-PAGE-005] GET .../collaboration/mentions: notes sharing createdAt appear exactly once in a deterministic order', async () => {
    const expected = await seed(EmployerJobApplicationNote.collection as never, (i, at) => ({
      _id: new Types.ObjectId(),
      ...base(),
      applicationId: new Types.ObjectId(),
      jobId: new Types.ObjectId(),
      candidateId: new Types.ObjectId(),
      body: `Tie note ${i}`,
      mentionMembershipIds: [ctx.staff.owner.member._id],
      createdAt: at,
      updatedAt: at,
    }));
    expectDeterministic(await readAll(ctx, '/collaboration/mentions', 'mentions', 'noteId'), expected);
  });

  it('[TC-QA6B-PAGE-006] GET .../collaboration/notifications: notifications sharing createdAt appear exactly once in a deterministic order', async () => {
    const expected = await seed(EmployerCollaborationNotification.collection as never, (_i, at) => ({
      _id: new Types.ObjectId(),
      organizationId: ctx.organization._id,
      recipientMembershipId: ctx.staff.owner.member._id,
      type: 'note_mention',
      applicationId: new Types.ObjectId(),
      jobId: new Types.ObjectId(),
      candidateId: new Types.ObjectId(),
      sourceId: new Types.ObjectId(),
      actorMembershipId: ctx.staff.admin.member._id,
      createdAt: at,
    }));
    expectDeterministic(await readAll(ctx, '/collaboration/notifications', 'notifications'), expected);
  });
});
