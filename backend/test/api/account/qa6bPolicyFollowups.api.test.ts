/**
 * QA-6B — QA-BL-139 follow-ups owned by workstream Y2 (items 1 and 2), the confirmed defects only:
 *  - QA-BL-430 (item 1): a deletion suppression was lifted for "essential" account email whenever ANY live account
 *    held the address — including an account an organization had just provisioned for it. An institute could add a
 *    student with a deleted person's former address and the ACCOUNT_SETUP email (or a password reset requested for
 *    that never-activated account) was delivered despite the suppression. Only an account the owner activated lifts
 *    it now.
 *  - QA-BL-432 (item 2): a legacy EVALUATED interview without a stored report was reported as "pending" forever; it
 *    now takes the bounded, single-flight report generation path like a COMPLETED one.
 * The remaining policy questions of items 1, 2, 5 and 6 are decision requests (QA-BL-431, 433, 434, 435).
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUser, testEmail, tokenFor, TEST_PASSWORD } from '../helpers/factories';
import { captureEmails, EmailSink, extractCode } from '../helpers/emailSink';
import { createInstituteWorld, InstituteWorld, as } from '../institute/fixtures';
import { User } from '../../../src/models/user.model';
import Interview from '../../../src/models/interview.model';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { EmailTemplateCode } from '../../../src/constants/email';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { AIScript, PROMPT, startInterviewAI, stopInterviewAI } from '../interview/fixtures';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
});
afterEach(() => mail.restore());

const registerBody = (email: string) => ({ name: 'QA Six B', email, password: TEST_PASSWORD, acceptedTerms: true, acceptedPrivacyPolicy: true });

async function registerAndDelete(email: string): Promise<void> {
  const reg = await api().post('/api/v1/auth/register').send(registerBody(email));
  expect(reg.status).toBe(201);
  const del = await api().post('/api/v1/privacy/delete-account').set(authHeader(reg.body.data.token)).send({ confirmation: 'DELETE', currentPassword: TEST_PASSWORD });
  expect(del.status).toBe(202);
  await operationalJobService.runOnce();
}

describe('QA-BL-430 — an organization-provisioned account never lifts a deletion suppression (QA-BL-440: its set-up mail is delivered)', () => {
  let world: InstituteWorld;
  beforeAll(async () => {
    world = await createInstituteWorld();
  });

  // QA-6C2 (QA-BL-440 approved policy) changed I139-001/002: the set-up mail of a provisioned, never-activated account is
  // now essential activation mail and is delivered; the suppression itself is still not lifted until verification.
  it('[TC-QA6B-I139-001] an institute adding a student with a deleted person\'s former address gets the roster row and (QA-BL-440) the ACCOUNT_SETUP email is delivered; the deletion suppression stays in place', async () => {
    const email = testEmail('i139-reprovisioned');
    await registerAndDelete(email);
    mail.clear();

    const res = await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Former', email });
    expect(res.status).toBe(201);
    expect(res.body.data.accountLinkStatus).toBe('linked_new_user');
    const account = await User.findOne({ email }).lean();
    expect(account!.pendingPasswordActivation).toBe(true);

    expect(mail.to(email)).toHaveLength(1);
    const delivery = await EmailDelivery.findOne({ templateCode: EmailTemplateCode.ACCOUNT_SETUP, relatedEntityId: account!._id.toString() }).lean();
    expect(delivery).toMatchObject({ status: 'sent' });
  });

  it('[TC-QA6B-I139-002] a password reset requested for that never-activated, organization-provisioned account is (QA-BL-440) delivered as its set-up link', async () => {
    const email = testEmail('i139-reset');
    await registerAndDelete(email);
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Former', email })).status).toBe(201);
    mail.clear();

    const forgot = await api().post('/api/v1/auth/forgot-password').send({ email });
    expect(forgot.status).toBe(200); // the response never reveals anything about the address
    expect(mail.to(email)).toHaveLength(1);
    expect(await EmailDelivery.findOne({ recipient: email, templateCode: EmailTemplateCode.PASSWORD_RESET }).lean()).toMatchObject({ status: 'sent' });
  });

  it('[TC-QA6B-I139-003] unchanged: the owner re-registering the address still receives essential mail, and an institute adding a fresh address still sends ACCOUNT_SETUP', async () => {
    const reused = testEmail('i139-self');
    await registerAndDelete(reused);
    const reg = await api().post('/api/v1/auth/register').send(registerBody(reused));
    expect(reg.status).toBe(201);
    // QA-BL-431 (QA-6C): essential mail beyond the verification email needs FRESH verification of the new account.
    const code = extractCode(mail.latestTo(reused));
    expect((await api().post('/api/v1/auth/verify-email-code').set(authHeader(reg.body.data.token)).send({ code })).status).toBe(200);
    mail.clear();
    expect((await api().post('/api/v1/auth/forgot-password').send({ email: reused })).status).toBe(200);
    expect(mail.to(reused)).toHaveLength(1);

    const fresh = testEmail('i139-fresh');
    expect((await as(world.owner.token).post(`${world.base}/students`, { firstName: 'Fresh', email: fresh })).status).toBe(201);
    expect(mail.to(fresh)).toHaveLength(1);
  });
});

describe('QA-BL-432 — a legacy EVALUATED interview without a report gets its report', () => {
  let ai: AIScript;
  beforeAll(async () => {
    ai = await startInterviewAI();
  });
  afterAll(async () => {
    await stopInterviewAI(ai);
  });

  async function legacyEvaluated(): Promise<{ token: string; interviewId: string }> {
    const user = await createUser({ label: 'i139-legacy' });
    const _id = new Types.ObjectId();
    const evaluation = {
      dimensions: [{ name: 'technical', label: 'Technical', score: 8, description: 'ok' }],
      overallScore: 8,
      strengths: ['Clear'],
      weaknesses: ['Depth'],
      suggestions: ['Examples'],
      missingPoints: [],
    };
    await Interview.collection.insertOne({
      _id,
      userId: user._id,
      topic: 'JavaScript',
      difficulty: 'intermediate',
      experienceYears: 2,
      interviewMode: 'uploaded',
      status: 'evaluated',
      totalQuestions: 1,
      currentQuestion: 1,
      questions: [
        { questionText: 'What is a closure in JavaScript?', questionType: 'technical', expectedPoints: [], answerText: 'A function with its scope.', answeredAt: new Date(), evaluation },
      ],
      completedAt: new Date('2025-06-01T10:00:00Z'),
      createdAt: new Date('2025-06-01T09:00:00Z'),
      updatedAt: new Date('2025-06-01T10:00:00Z'),
    });
    return { token: await tokenFor(user), interviewId: _id.toString() };
  }

  it('[TC-QA6B-I139-010] the first report view generates the missing report (ready, not pending); later views make no further report call', async () => {
    const { token, interviewId } = await legacyEvaluated();
    const before = ai.callsMatching(PROMPT.finalReport);

    const first = await api().get(`/api/v1/interview/report/${interviewId}`).set(authHeader(token));
    expect(first.status).toBe(200);
    expect(first.body.data.report.reportStatus).toBe('ready');
    expect(first.body.data.report.finalReport).toBeDefined();
    expect(ai.callsMatching(PROMPT.finalReport) - before).toBe(1);

    const again = await api().get(`/api/v1/interview/report/${interviewId}`).set(authHeader(token));
    expect(again.body.data.report.reportStatus).toBe('ready');
    expect(ai.callsMatching(PROMPT.finalReport) - before).toBe(1);
    expect((await Interview.findById(interviewId).lean())!.status).toBe('evaluated');
  });

  it('[TC-QA6B-I139-011] a failing provider leaves the legacy interview in the bounded retry state (pending_retry with a retry time), never an endless "pending"', async () => {
    const { token, interviewId } = await legacyEvaluated();
    ai.override({ match: PROMPT.finalReport, status: 400, error: 'QA final report failure' });
    try {
      const res = await api().get(`/api/v1/interview/report/${interviewId}`).set(authHeader(token));
      expect(res.status).toBe(200);
      expect(res.body.data.report.reportStatus).toBe('pending_retry');
      expect(res.body.data.report.reportGeneration).toMatchObject({ failedAttempts: 1, retryAfterSeconds: expect.any(Number) });
    } finally {
      ai.installStandardFixtures();
    }
  });
});
