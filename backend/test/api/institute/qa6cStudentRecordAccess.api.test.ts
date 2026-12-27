/**
 * QA-6C — QA-BL-434 (approved policy): institute student records, student interview-assignment records and student
 * reports are restricted to owner, admin and authorized trainers (the CANDIDATES_VIEW-style restriction). A plain
 * MEMBER is refused. Trainer report access keeps its existing scope (trainer identity + own batch/course assignment).
 * Students keep access to their own records through the student portal.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { createUser, tokenFor } from '../helpers/factories';
import {
  addTrainer,
  as,
  assignInterview,
  assignTrainer,
  createBatch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  InstituteWorld,
} from './fixtures';
import InstituteStudent from '../../../src/models/InstituteStudent.model';

describe('QA-BL-434 (QA-6C approved policy) — student records and reports: owner, admin and trainers only', () => {
  let world: InstituteWorld;
  let studentId: string;
  let assignmentId: string;
  let studentToken: string;

  beforeAll(async () => {
    world = await createInstituteWorld();
    const course = await createCourse(world);
    const batch = await createBatch(world, course.id);
    const student = await createStudent(world, { firstName: 'Policy', batchId: batch.id });
    studentId = student.id;
    await assignTrainer(world, world.trainer, { batchId: batch.id });
    const { templateId } = await createTemplate(world, { batchId: batch.id });
    [assignmentId] = await assignInterview(world, templateId, [studentId]);
    const studentUser = await createUser({ label: 'policy-student' });
    await InstituteStudent.updateOne({ _id: studentId }, { $set: { userId: studentUser._id } });
    studentToken = await tokenFor(studentUser);
  });

  const reads = () => [
    `${world.base}/students`,
    `${world.base}/students/${studentId}`,
    `${world.base}/students/${studentId}/link-invitation`,
    `${world.base}/interview-assignments`,
    `${world.base}/interview-assignments/${assignmentId}`,
    `${world.base}/trainer-students/${studentId}/reports`,
    `${world.base}/trainer-students/${studentId}/reports/${assignmentId}`,
  ];

  it('[TC-QA6C-POL-012] QA-BL-434: a plain institute MEMBER is 403 on every student record, assignment record and student report read', async () => {
    for (const path of reads()) {
      const res = await as(world.member.token).get(path);
      expect([path, res.status]).toEqual([path, 403]);
      expect(res.body.message).toBe('You do not have permission to perform this action');
    }
  });

  it('[TC-QA6C-POL-013] QA-BL-434: owner, admin and the assigned trainer keep the student record and assignment reads; the trainer-scoped report endpoints stay trainer-only and in-scope', async () => {
    for (const actor of [world.owner, world.admin, world.trainer]) {
      for (const path of reads().slice(0, 5)) {
        const res = await as(actor.token).get(path);
        expect([path, res.status]).toEqual([path, 200]);
      }
    }
    // Unchanged trainer semantics: the report list is the trainer's own scope (in-scope student, completed reports only).
    const list = await as(world.trainer.token).get(`${world.base}/trainer-students/${studentId}/reports`);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.data.reports)).toBe(true);
    // A trainer without an assignment covering the student gets the scope 404, never the student.
    const unassignedTrainer = await addTrainer(world, 'policy-unassigned');
    const unassigned = await as(unassignedTrainer.token).get(`${world.base}/trainer-students/${studentId}/reports`);
    expect(unassigned.status).toBe(404);
    // Owner/admin are not trainers: the trainer-scoped endpoint keeps refusing them with its own message.
    const owner = await as(world.owner.token).get(`${world.base}/trainer-students/${studentId}/reports`);
    expect(owner.status).toBe(403);
    expect(owner.body.message).toBe('Only trainers can access this resource');
  });

  it('[TC-QA6C-POL-014] QA-BL-434: the student keeps access to their own assignments through the student portal', async () => {
    const res = await as(studentToken).get('/api/v1/student-portal/assignments');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body.data)).toContain(assignmentId);
  });
});
