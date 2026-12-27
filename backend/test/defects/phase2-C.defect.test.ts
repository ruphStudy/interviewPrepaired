/**
 * QA Phase 2, group C (M02 B2C practice interview) — regression tests for CONFIRMED product defects.
 *
 * Each test asserts the CORRECT behaviour and is expected to FAIL while its defect is open. Placeholder bug ids
 * (QA-BL-P2-C<n>) are renumbered centrally. AI goes to the deterministic loopback mock in ../api/interview/fixtures.
 */
import puppeteer from 'puppeteer';
import { Types } from 'mongoose';
import { api } from '../api/helpers/app';
import { authHeader, createOrganization, createUserWithToken } from '../api/helpers/factories';
import Interview from '../../src/models/interview.model';
import InstituteStudentInterviewAssignment from '../../src/models/InstituteStudentInterviewAssignment.model';
import { InstituteStudentInterviewAssignmentStatus } from '../../src/constants/instituteStudentInterviewAssignment';
import { OrganizationType } from '../../src/constants/organization';
import { InterviewService } from '../../src/services/InterviewService';
import {
  AIScript,
  COMPETENCIES,
  PROMPT,
  START_BODY,
  answerHttp,
  answerText,
  balanceOf,
  loadInterview,
  runCompletedInterview,
  silenceInfoLogs,
  startHttp,
  startInterviewAI,
  stopInterviewAI,
} from '../api/interview/fixtures';
import { raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';

let ai: AIScript;
silenceInfoLogs();
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => stopInterviewAI(ai));
beforeEach(() => {
  ai.mock.reset();
  ai.installStandardFixtures();
  ai.scores.length = 0;
  ai.delays.length = 0;
  ai.questionsServed = 0;
});
afterEach(() => restoreRaceBarriers());

function fakeChromium(): { html: () => string; restore: () => void } {
  let captured = '';
  const spy = jest.spyOn(puppeteer, 'launch').mockImplementation(
    async () =>
      ({
        newPage: async () => ({
          // QA-BL-049 hardening calls (JavaScript off, offline, request interception) are accepted here;
          // their effect is asserted in test/api/security/pdfRendering.api.test.ts.
          setJavaScriptEnabled: async () => undefined,
          setOfflineMode: async () => undefined,
          setRequestInterception: async () => undefined,
          on: () => undefined,
          setContent: async (html: string) => {
            captured = html;
          },
          pdf: async () => Buffer.from('%PDF-1.4\n'),
        }),
        close: async () => undefined,
      }) as never
  );
  return { html: () => captured, restore: () => spy.mockRestore() };
}

describe('Phase 2 group C confirmed defects', () => {
  it('[TC-IV-ADAPT-004] QA-BL-061: competency coverage is updated from the coverage analysis of an answer (it never changes today)', async () => {
    const { token } = await createUserWithToken({ label: 'def-coverage' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 2 });
    const id = start.body.data.interview.id;
    await answerHttp(token, { interviewId: id, answer: answerText(1), questionNumber: 1 });
    expect(ai.callsMatching(PROMPT.coverage)).toBe(1); // the paid coverage call IS made
    const doc = await loadInterview(id);
    const item = doc.competencyCoverage!.items.find((i) => i.competencyName === COMPETENCIES[0])!;
    expect(item.coveragePercentage).toBeGreaterThan(0);
    expect(doc.competencyCoverage!.overallCoverage).toBeGreaterThan(0);
  });

  it('[TC-IV-WARM-003] QA-BL-062: a warm-up answer from which facts are extracted is recorded (200) and its facts are kept in interview memory', async () => {
    const { token } = await createUserWithToken({ label: 'def-warmup' });
    const start = await startHttp(token);
    const id = start.body.data.interview.id;
    const res = await api().post(`/api/v1/interview/${id}/warmup-answer`).set(authHeader(token)).send({ answer: 'I rewrote our payments gateway and cut API latency by 40 percent.' });
    expect(res.status).toBe(200);
    const doc = await loadInterview(id);
    expect(doc.warmUpAnsweredAt).toBeInstanceOf(Date);
    expect(doc.interviewMemory!.achievements).toContain('Cut API latency by 40 percent');
  });

  it('[TC-RPT-015] QA-BL-049: user-supplied text is HTML-escaped before the report is rendered by server-side Chromium for the PDF', async () => {
    const { token } = await createUserWithToken({ label: 'def-pdf-xss' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 1 });
    const id = start.body.data.interview.id;
    const payload = 'My answer <img src="http://169.254.169.254/latest/meta-data/" onerror="document.title=1"><script>fetch("http://127.0.0.1/")</script>';
    expect((await answerHttp(token, { interviewId: id, answer: payload, questionNumber: 1 })).status).toBe(200);
    const chromium = fakeChromium();
    try {
      expect((await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token))).status).toBe(200);
      const html = chromium.html();
      expect(html).not.toContain('<script>fetch(');
      expect(html).not.toContain('<img src="http://169.254.169.254');
      expect(html).toContain('&lt;script&gt;');
    } finally {
      chromium.restore();
    }
  });

  it('[TC-EVAL-006] QA-BL-074: when the final report cannot be saved (provider omits the summary, fallback text is shorter than the schema minimum) the API must not report an unsaved "evaluated" result nor repeat the paid AI call on every view', async () => {
    const { token } = await createUserWithToken({ label: 'def-final-unsaved' });
    ai.override({ match: PROMPT.finalReport, content: JSON.stringify({ recommendations: ['QA recommendation'], nextSteps: ['QA next step'] }) });
    const id = await runCompletedInterview(token, 1);
    const first = await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    expect(first.status).toBe(200);
    const persisted = await Interview.findById(id).lean();
    expect(first.body.data.report.interview.status).toBe(persisted!.status);
    await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    expect(ai.callsMatching(PROMPT.finalReport)).toBe(1);
  });

  it('[TC-RPT-016] QA-BL-085: the PDF performance breakdown shows the persisted dimension averages (it prints 0.0 today)', async () => {
    const { token } = await createUserWithToken({ label: 'def-pdf-zero' });
    ai.scores.push(7);
    const id = await runCompletedInterview(token, 1);
    await api().get(`/api/v1/interview/report/${id}`).set(authHeader(token));
    expect((await Interview.findById(id).lean())!.finalReport!.averageTechnicalScore).toBe(7);
    const chromium = fakeChromium();
    try {
      await api().get(`/api/v1/interview/report/${id}/pdf`).set(authHeader(token));
      expect(chromium.html()).toMatch(/Technical<\/div>\s*<div class="score-box-value">7\.0</);
      expect(chromium.html()).toMatch(/Communication<\/div>\s*<div class="score-box-value">7\.0</);
    } finally {
      chromium.restore();
    }
  });

  it('[TC-IV-UPL-009] QA-BL-063: "use all questions" (totalQuestions omitted) with fewer than 5 uploaded questions starts an interview with all of them', async () => {
    const { token } = await createUserWithToken({ label: 'def-useall-small' });
    const questions = [{ questionText: 'What is hoisting in JavaScript?' }, { questionText: 'Explain the this keyword.' }, { questionText: 'What is a promise?' }];
    const res = await startHttp(token, { interviewMode: 'uploaded', questions, topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0 });
    expect(res.status).toBe(201);
    expect(res.body.data.interview.totalQuestions).toBe(3);
  });

  it('[TC-IV-UPL-010] QA-BL-063: "use all questions" with more than 5 uploaded questions uses every question, not silently the first 5', async () => {
    const { token } = await createUserWithToken({ label: 'def-useall-large' });
    const questions = Array.from({ length: 7 }, (_, i) => ({ questionText: `Uploaded practice question number ${i + 1} about JavaScript?` }));
    const res = await startHttp(token, { interviewMode: 'uploaded', questions, topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0 });
    expect(res.status).toBe(201);
    expect(res.body.data.interview.totalQuestions).toBe(7);
  });

  it('[TC-IV-START-027] QA-BL-086: a two-character topic accepted by validation (e.g. "Go") starts an interview instead of failing with 500 after a paid blueprint call', async () => {
    const { user, token } = await createUserWithToken({ label: 'def-topic-go' });
    const res = await startHttp(token, { ...START_BODY, topic: 'Go' });
    expect(res.status).toBe(201);
    expect(await balanceOf(String(user._id))).toBe(0);
  });

  it('[TC-IV-FILE-003] QA-BL-064: uploading a question file of an unsupported type is a 400 client error, not a 500', async () => {
    const { token } = await createUserWithToken({ label: 'def-file-type' });
    const res = await api().post('/api/v1/interview/parse-question-file').set(authHeader(token)).attach('file', Buffer.from('MZ binary'), 'questions.exe');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Unsupported file type/);
  });

  it('[TC-IV-FILE-004] QA-BL-064: a question file above the 5 MB limit is rejected with 413 Payload Too Large, not a 500', async () => {
    const { token } = await createUserWithToken({ label: 'def-file-size' });
    const big = Buffer.alloc(5 * 1024 * 1024 + 10, 'a');
    const res = await api().post('/api/v1/interview/parse-question-file').set(authHeader(token)).attach('file', big, 'questions.txt');
    expect(res.status).toBe(413);
  });

  it('[TC-IV-ANS-020] QA-BL-106: two concurrent answer submissions without questionNumber (legacy clients) are evaluated once and never produce a 500', async () => {
    const { token } = await createUserWithToken({ label: 'def-legacy-race' });
    const start = await startHttp(token, { ...START_BODY, totalQuestions: 3 });
    const id = start.body.data.interview.id;
    ai.delays.push({ match: PROMPT.evaluation, ms: 300 });
    // Deterministic interleaving: both submissions must pass the "question already answered?" check before either
    // saves its answer.
    raceBarrier({ model: 'Interview', op: 'save', where: (d) => sameId(d._id, id) });
    const [a, b] = await Promise.all([
      answerHttp(token, { interviewId: id, answer: answerText(1) }),
      answerHttp(token, { interviewId: id, answer: `${answerText(1)} (double click)` }),
    ]);
    expect([a.status, b.status].filter((s) => s >= 500)).toEqual([]);
    expect(ai.callsMatching(PROMPT.evaluation)).toBe(1);
  });

  it('[TC-IV-ISO-003] QA-BL-073: a student cannot delete an institute-assigned interview attempt through the personal practice route', async () => {
    const { user, token } = await createUserWithToken({ label: 'def-inst-student' });
    const { organization, ownerMember } = await createOrganization({ type: OrganizationType.INSTITUTE });
    const interview = await new InterviewService().createInstituteUploadedInterview({
      userId: String(user._id),
      organizationId: String(organization._id),
      topic: 'Institute Assessment',
      difficulty: 'intermediate',
      experienceYears: 0,
      questions: [{ questionText: 'Explain normalisation in relational databases.' }],
    });
    await InstituteStudentInterviewAssignment.create({
      organizationId: organization._id,
      studentId: new Types.ObjectId(),
      templateId: new Types.ObjectId(),
      assignedByMembershipId: ownerMember._id,
      status: InstituteStudentInterviewAssignmentStatus.IN_PROGRESS,
      interviewId: interview._id,
    });
    const res = await api().delete(`/api/v1/interview/${interview._id}`).set(authHeader(token));
    expect(res.status).toBe(403);
    expect(await Interview.findById(interview._id)).not.toBeNull();
  });
});
