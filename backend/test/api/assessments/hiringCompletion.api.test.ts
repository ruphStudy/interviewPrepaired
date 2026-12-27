/**
 * QA-BL-050 (Phase 2A): hiring assessments complete only through their explicit submit.
 *
 * The practice-interview save hook used to auto-complete ANY in-progress interview once every question had an answer,
 * so a hiring assessment became "completed" on its last answer and the submit took its idempotent branch: no
 * completedAt, the application stayed "shortlisted" and no interview_completed event was emitted. Now the hook skips
 * hiring assessments, the submit performs the completion and its side effects exactly once, and a record that was
 * auto-completed before the fix is repaired by the first submit. Practice interviews keep auto-completing.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { api } from '../helpers/app';
import { captureEmails, EmailSink } from '../helpers/emailSink';
import { answerAll, createEmployer, installHappyFixtures, invitedApplication, pub, startAssessment, startHiringAIMock } from './fixtures';
import Interview from '../../../src/models/interview.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerIntegrationEvent from '../../../src/models/EmployerIntegrationEvent.model';
import { InterviewPurpose, InterviewStatus } from '../../../src/constants/interview';
import { createUser } from '../helpers/factories';

let ai: Awaited<ReturnType<typeof startHiringAIMock>>;
let mail: EmailSink;
beforeAll(async () => {
  ai = await startHiringAIMock();
});
afterAll(async () => ai.restore());
beforeEach(() => {
  mail = captureEmails();
  ai.mock.clearFixtures();
  installHappyFixtures(ai.mock);
});
afterEach(() => mail.restore());

const interviewFor = (applicationId: string) => Interview.findOne({ employerApplicationId: applicationId });
const completedEvents = (applicationId: string) => EmployerIntegrationEvent.countDocuments({ applicationId, eventType: 'interview_completed' });
const applicationStatus = async (applicationId: string) => (await EmployerJobApplication.findById(applicationId))!.status;

describe('QA-BL-050 hiring assessment completion workflow', () => {
  it('[TC-PUB-030] answering the last question leaves the assessment in progress with nothing recorded until the candidate submits', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);

    const interview = await interviewFor(app.applicationId);
    expect({ status: interview!.status, completedAt: interview!.completedAt }).toEqual({ status: InterviewStatus.IN_PROGRESS, completedAt: undefined });
    expect(await applicationStatus(app.applicationId)).toBe('shortlisted');
    expect(await completedEvents(app.applicationId)).toBe(0);
  });

  it('[TC-PUB-031] submit completes once: completedAt, application → interview, one interview_completed event; repeating the submit changes nothing', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);

    const first = await api().post(pub(app.token, '/session/complete')).send({});
    expect(first.status).toBe(200);
    const after = await interviewFor(app.applicationId);
    expect(after!.status).toBe(InterviewStatus.COMPLETED);
    expect(after!.completedAt).toBeInstanceOf(Date);
    expect(await applicationStatus(app.applicationId)).toBe('interview');
    expect(await completedEvents(app.applicationId)).toBe(1);

    const again = await api().post(pub(app.token, '/session/complete')).send({});
    expect(again.status).toBe(200);
    expect((await interviewFor(app.applicationId))!.completedAt!.getTime()).toBe(after!.completedAt!.getTime());
    expect(await completedEvents(app.applicationId)).toBe(1);
  });

  it('[TC-PUB-032] three simultaneous submits complete the assessment once and emit one event', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);

    const results = await Promise.all([1, 2, 3].map(() => api().post(pub(app.token, '/session/complete')).send({})));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await completedEvents(app.applicationId)).toBe(1);
    expect(await applicationStatus(app.applicationId)).toBe('interview');
  });

  it('[TC-PUB-033] a record auto-completed before the fix (completed, no completedAt) is repaired by the first submit, exactly once', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    await answerAll(app.token);
    // Reproduce the legacy state the old save hook left behind.
    await Interview.updateOne({ employerApplicationId: app.applicationId }, { $set: { status: InterviewStatus.COMPLETED }, $unset: { completedAt: 1 } });

    const results = await Promise.all([1, 2].map(() => api().post(pub(app.token, '/session/complete')).send({})));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const repaired = await interviewFor(app.applicationId);
    expect(repaired!.completedAt).toBeInstanceOf(Date);
    expect(await applicationStatus(app.applicationId)).toBe('interview');
    expect(await completedEvents(app.applicationId)).toBe(1);
  });

  it('[TC-PUB-034] submitting before every question is answered is still refused (409) and records nothing', async () => {
    const employer = await createEmployer();
    const app = await invitedApplication(employer, mail);
    await startAssessment(app.token);
    const res = await api().post(pub(app.token, '/session/complete')).send({});
    expect(res.status).toBe(409);
    expect((await interviewFor(app.applicationId))!.status).toBe(InterviewStatus.CREATED);
    expect(await completedEvents(app.applicationId)).toBe(0);
  });
});

describe('QA-BL-050 practice interviews keep auto-completing', () => {
  it('[TC-IV-LIFE-030] a practice interview whose last answer is saved becomes completed through the save hook (unchanged behaviour)', async () => {
    const user = await createUser({ label: 'practice-auto' });
    const interview = new Interview({
      userId: user._id,
      topic: 'Node.js',
      difficulty: 'intermediate',
      experienceLevel: 'professional',
      experienceYears: 3,
      interviewStyle: 'technical',
      totalQuestions: 1,
      status: InterviewStatus.IN_PROGRESS,
      questions: [{ questionNumber: 1, questionText: 'Explain the Node.js event loop in detail.', answerText: '' }],
    });
    await interview.save();
    expect(interview.purpose ?? InterviewPurpose.PRACTICE).toBe(InterviewPurpose.PRACTICE);
    interview.questions[0].answerText = 'The event loop runs callbacks from the task queues after the call stack empties.';
    await interview.save();
    expect((await Interview.findById(interview._id))!.status).toBe(InterviewStatus.COMPLETED);
  });
});
