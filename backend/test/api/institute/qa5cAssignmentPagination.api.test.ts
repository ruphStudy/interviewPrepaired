/**
 * QA-5C regression for QA-BL-391 (module M07): the institute interview-assignment and trainer-assignment lists
 * paginated on createdAt alone, so rows written in the same millisecond (bulk assignment) had no defined order
 * across skip/limit queries and could repeat on one page and be missing from the next. Both sorts now use
 * { createdAt: -1, _id: -1 } (newest first, _id as the unique tie-breaker in the same direction).
 *
 * Rows are inserted directly through the driver with one identical createdAt so the tie is forced, then every
 * page is read several times. Every row must appear exactly once, in createdAt-desc then _id-desc order.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import InstituteStudentInterviewAssignment from '../../../src/models/InstituteStudentInterviewAssignment.model';
import InstituteTrainerAssignment from '../../../src/models/InstituteTrainerAssignment.model';
import { as, createInstituteWorld, InstituteWorld, Json } from './fixtures';

const SAME_INSTANT = new Date('2026-12-01T10:00:00.000Z');
const LATER = new Date('2026-12-01T10:00:01.000Z');
const READS = 5;

/** Reads every page `READS` times; returns the id sequence of each full read. */
async function readAllPages(token: string, path: (page: number) => string, key: string, pages: number): Promise<string[][]> {
  const reads: string[][] = [];
  for (let r = 0; r < READS; r++) {
    const ids: string[] = [];
    for (let page = 1; page <= pages; page++) {
      const res = await as(token).get(path(page));
      expect(res.status).toBe(200);
      ids.push(...res.body.data[key].map((row: Json) => row.assignmentId as string));
    }
    reads.push(ids);
  }
  return reads;
}

const descById = (ids: Types.ObjectId[]) => ids.map((id) => id.toString()).sort().reverse();

describe('QA-BL-391 deterministic institute interview-assignment pagination', () => {
  const ROWS = 23;
  const LIMIT = 5;
  let world: InstituteWorld;
  let tiedIds: Types.ObjectId[];
  let laterIds: Types.ObjectId[];

  beforeAll(async () => {
    world = await createInstituteWorld();
    const templateId = new Types.ObjectId();
    const row = (createdAt: Date) => ({
      _id: new Types.ObjectId(),
      organizationId: world.organization._id,
      studentId: new Types.ObjectId(),
      templateId,
      assignedByMembershipId: world.owner.membership!._id,
      status: 'assigned',
      createdAt,
      updatedAt: createdAt,
    });
    const tied = Array.from({ length: ROWS }, () => row(SAME_INSTANT));
    const later = Array.from({ length: 2 }, () => row(LATER));
    // Inserted in ascending _id order (the natural order a bulk write produces), so a sort without the
    // tie-breaker would not return the _id-descending order asserted below.
    await InstituteStudentInterviewAssignment.collection.insertMany([...tied, ...later]);
    tiedIds = tied.map((t) => t._id);
    laterIds = later.map((t) => t._id);
  });

  it('[TC-QA5C-PAG-001] rows sharing one createdAt appear exactly once across all pages, on every one of several repeated reads', async () => {
    const total = ROWS + 2;
    const pages = Math.ceil(total / LIMIT);
    const reads = await readAllPages(world.owner.token, (p) => `${world.base}/interview-assignments?page=${p}&limit=${LIMIT}`, 'assignments', pages);
    const expected = [...tiedIds, ...laterIds].map((id) => id.toString()).sort();
    for (const ids of reads) {
      expect(ids).toHaveLength(total);
      expect(new Set(ids).size).toBe(total);
      expect([...ids].sort()).toEqual(expected);
    }
  });

  it('[TC-QA5C-PAG-002] order is deterministic: newest createdAt first, then _id descending within a tie, identical on every read', async () => {
    const total = ROWS + 2;
    const reads = await readAllPages(world.owner.token, (p) => `${world.base}/interview-assignments?page=${p}&limit=${LIMIT}`, 'assignments', Math.ceil(total / LIMIT));
    const expectedOrder = [...descById(laterIds), ...descById(tiedIds)];
    for (const ids of reads) expect(ids).toEqual(expectedOrder);
  });

  it('[TC-QA5C-PAG-003] the pagination totals are unchanged by the tie-breaker', async () => {
    const res = await as(world.owner.token).get(`${world.base}/interview-assignments?page=2&limit=${LIMIT}`);
    expect(res.status).toBe(200);
    expect(res.body.data.pagination).toEqual({ page: 2, limit: LIMIT, total: ROWS + 2, pages: Math.ceil((ROWS + 2) / LIMIT) });
    expect(res.body.data.assignments).toHaveLength(LIMIT);
  });
});

describe('QA-BL-391 deterministic institute trainer-assignment pagination', () => {
  const ROWS = 17;
  const LIMIT = 4;
  let world: InstituteWorld;
  let tiedIds: Types.ObjectId[];

  beforeAll(async () => {
    world = await createInstituteWorld();
    const tied = Array.from({ length: ROWS }, () => ({
      _id: new Types.ObjectId(),
      organizationId: world.organization._id,
      trainerMembershipId: world.trainer.membership!._id,
      batchId: new Types.ObjectId(),
      createdAt: SAME_INSTANT,
      updatedAt: SAME_INSTANT,
    }));
    await InstituteTrainerAssignment.collection.insertMany(tied);
    tiedIds = tied.map((t) => t._id);
  });

  it('[TC-QA5C-PAG-004] trainer assignments sharing one createdAt appear exactly once across all pages, in _id-descending order, on every repeated read', async () => {
    const base = `${world.base}/trainers/${world.trainer.membership!._id}/assignments`;
    const reads = await readAllPages(world.owner.token, (p) => `${base}?page=${p}&limit=${LIMIT}`, 'assignments', Math.ceil(ROWS / LIMIT));
    const expectedOrder = descById(tiedIds);
    for (const ids of reads) {
      expect(ids).toHaveLength(ROWS);
      expect(new Set(ids).size).toBe(ROWS);
      expect(ids).toEqual(expectedOrder);
    }
  });
});
