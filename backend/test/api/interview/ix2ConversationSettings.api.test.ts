/**
 * Interview Experience 2.0 (IX2, workstream X1) — conversation settings (contract §1):
 * platform defaults with validated/clamped env overrides, the institute template
 * `conversationPolicy` (API-settable only), and the settings returned on the interview
 * payloads /interview/:id uses (practice start, resume session, institute student start).
 * AI: the shared loopback OpenAI mock (interview/fixtures.ts); no paid call is possible.
 */
import { api } from '../helpers/app';
import { authHeader, createUser, createUserWithToken, tokenFor } from '../helpers/factories';
import {
  DEFAULT_INTERVIEW_CONVERSATION_SETTINGS,
  getBaseConversationSettings,
  resolveConversationSettings,
} from '../../../src/constants/interviewConversation';
import { AIScript, START_BODY, silenceInfoLogs, startHttp, startInterviewAI, stopInterviewAI } from './fixtures';
import {
  as,
  assignInterview,
  createBatch,
  createCourse,
  createInstituteWorld,
  createStudent,
  createTemplate,
  grantInstituteCredits,
  markAccountProvisionedBy,
} from '../institute/fixtures';

let ai: AIScript;
silenceInfoLogs();
beforeAll(async () => {
  ai = await startInterviewAI();
});
afterAll(async () => stopInterviewAI(ai));

const DEFAULTS = { ...DEFAULT_INTERVIEW_CONVERSATION_SETTINGS, reminderDelaysMs: [20000] };

describe('IX2 conversation settings — defaults and env overrides', () => {
  it('[TC-IX2-BE-015] defaults match the contract; env overrides are validated and clamped, malformed values fall back to the default', () => {
    expect(getBaseConversationSettings({})).toEqual({
      mode: 'conversational',
      allowModeSwitch: true,
      autoListen: true,
      thinkingGraceMs: 12000,
      reminderDelaysMs: [20000],
      maxReminders: 2,
      endOfSpeechSilenceMs: 3500,
      autoSubmit: false,
      autoSubmitSilenceMs: 7000,
      minSpeechMsForAutoSubmit: 2000,
      allowAutoSubmit: true,
    });
    const clamped = getBaseConversationSettings({
      INTERVIEW_CONVERSATION_DEFAULT_MODE: 'manual',
      INTERVIEW_AUTO_LISTEN: 'false',
      INTERVIEW_THINKING_GRACE_MS: '999999999',
      INTERVIEW_REMINDER_DELAYS_MS: '100, 25000, 999999, 30000, 40000, 50000, 60000',
      INTERVIEW_MAX_REMINDERS: '-3',
      INTERVIEW_END_OF_SPEECH_SILENCE_MS: '1',
      INTERVIEW_AUTO_SUBMIT_DEFAULT: 'true',
      INTERVIEW_AUTO_SUBMIT_SILENCE_MS: '1000',
      INTERVIEW_MIN_SPEECH_MS_FOR_AUTO_SUBMIT: '2500.6',
    });
    expect(clamped).toEqual({
      mode: 'manual',
      allowModeSwitch: true,
      autoListen: false,
      thinkingGraceMs: 120000,
      reminderDelaysMs: [3000, 25000, 180000, 30000, 40000],
      maxReminders: 0,
      endOfSpeechSilenceMs: 1000,
      autoSubmit: true,
      autoSubmitSilenceMs: 4000,
      minSpeechMsForAutoSubmit: 2501,
      allowAutoSubmit: true,
    });
    const malformed = getBaseConversationSettings({
      INTERVIEW_CONVERSATION_DEFAULT_MODE: 'robot',
      INTERVIEW_AUTO_LISTEN: 'maybe',
      INTERVIEW_THINKING_GRACE_MS: 'soon',
      INTERVIEW_REMINDER_DELAYS_MS: '20000,abc',
      INTERVIEW_AUTO_SUBMIT_SILENCE_MS: '',
    });
    expect(malformed).toEqual(getBaseConversationSettings({}));
  });

  it('[TC-IX2-BE-016] assessment policy narrows the base: allowAutoSubmit false forces autoSubmit false; employer is manual with no auto-listen or auto-submit', () => {
    const env = { INTERVIEW_AUTO_SUBMIT_DEFAULT: 'true' };
    expect(resolveConversationSettings({ kind: 'practice' }, env)).toMatchObject({ mode: 'conversational', allowModeSwitch: true, autoSubmit: true, allowAutoSubmit: true });
    expect(resolveConversationSettings({ kind: 'institute' }, env)).toMatchObject({ mode: 'conversational', allowModeSwitch: true, autoSubmit: true });
    expect(
      resolveConversationSettings({ kind: 'institute', policy: { defaultMode: 'manual', allowModeSwitch: false, allowAutoSubmit: false } }, env)
    ).toMatchObject({ mode: 'manual', allowModeSwitch: false, autoSubmit: false, allowAutoSubmit: false, autoListen: true });
    expect(resolveConversationSettings({ kind: 'institute', policy: { allowAutoSubmit: true } }, {})).toMatchObject({ autoSubmit: false, allowAutoSubmit: true });
    expect(resolveConversationSettings({ kind: 'employer' }, env)).toMatchObject({ mode: 'manual', allowModeSwitch: false, autoListen: false, autoSubmit: false, allowAutoSubmit: false });
  });
});

describe('IX2 conversation settings — practice interview payloads', () => {
  it('[TC-IX2-BE-017] a practice start and its resume session both carry the default conversationSettings; another user gets 404', async () => {
    const { token } = await createUserWithToken({ label: 'ix2-settings-practice' });
    const start = await startHttp(token, { ...START_BODY });
    expect(start.status).toBe(201);
    expect(start.body.data.interview.conversationSettings).toEqual(DEFAULTS);

    const id = start.body.data.interview.id as string;
    const session = await api().get(`/api/v1/interview/${id}/session`).set(authHeader(token));
    expect(session.status).toBe(200);
    expect(session.body.data).toMatchObject({ interviewId: id, resumable: true, conversationSettings: DEFAULTS });

    const { token: other } = await createUserWithToken({ label: 'ix2-settings-other' });
    expect((await api().get(`/api/v1/interview/${id}/session`).set(authHeader(other))).status).toBe(404);
  });
});

describe('IX2 conversation settings — institute template policy', () => {
  async function instituteSetup() {
    const world = await createInstituteWorld();
    const course = await createCourse(world, { name: 'IX2 course' });
    const batch = await createBatch(world, course.id, { name: 'IX2 batch' });
    const { templateId } = await createTemplate(world, { batchId: batch.id });
    return { world, batch, templateId };
  }

  it('[TC-IX2-BE-018] conversationPolicy is settable through the existing template create/update API, strictly validated, returned on the template and cleared with null', async () => {
    const { world, templateId } = await instituteSetup();
    const owner = as(world.owner.token);
    const url = `${world.base}/interview-templates/${templateId}`;

    for (const bad of [
      { conversationPolicy: 'manual' },
      { conversationPolicy: { defaultMode: 'robot' } },
      { conversationPolicy: { allowAutoSubmit: 'false' } },
      { conversationPolicy: { allowModeSwitch: 1 } },
      { conversationPolicy: { autoSubmitSilenceMs: 1000 } },
    ]) {
      const res = await owner.put(url, bad);
      expect(res.status).toBe(400);
    }

    const set = await owner.put(url, { conversationPolicy: { defaultMode: 'manual', allowModeSwitch: false, allowAutoSubmit: false } });
    expect(set.status).toBe(200);
    expect(set.body.data.template.conversationPolicy).toEqual({ defaultMode: 'manual', allowModeSwitch: false, allowAutoSubmit: false });
    expect((await owner.get(url)).body.data.template.conversationPolicy).toEqual({ defaultMode: 'manual', allowModeSwitch: false, allowAutoSubmit: false });

    // Role permissions are unchanged: a plain member and an outsider cannot change the policy.
    expect((await as(world.member.token).put(url, { conversationPolicy: { defaultMode: 'conversational' } })).status).toBe(403);
    expect([403, 404]).toContain((await as(world.outsider.token).put(url, { conversationPolicy: { defaultMode: 'conversational' } })).status);
    expect((await owner.get(url)).body.data.template.conversationPolicy.defaultMode).toBe('manual');

    const cleared = await owner.put(url, { conversationPolicy: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.template.conversationPolicy).toBeUndefined();

    const qs = await owner.post(`${world.base}/question-sets`, { name: 'IX2 QS', questions: [{ questionText: 'What is a closure in JavaScript?' }] });
    const created = await owner.post(`${world.base}/interview-templates`, {
      name: 'IX2 created with policy',
      questionSetId: qs.body.data.questionSet.id,
      conversationPolicy: { allowAutoSubmit: false },
    });
    expect(created.status).toBe(201);
    expect(created.body.data.template.conversationPolicy).toEqual({ allowAutoSubmit: false });
  });

  it('[TC-IX2-BE-019] a student starting an assigned interview gets the template policy on the interview session; without a policy the platform defaults apply', async () => {
    const { world, batch, templateId } = await instituteSetup();
    const owner = as(world.owner.token);
    expect((await owner.put(`${world.base}/interview-templates/${templateId}`, { conversationPolicy: { defaultMode: 'manual', allowModeSwitch: false, allowAutoSubmit: false } })).status).toBe(200);
    const { templateId: plainTemplateId } = await createTemplate(world, { batchId: batch.id }, { name: 'IX2 plain template' });

    const user = await markAccountProvisionedBy(world, await createUser({ label: 'ix2-student' }));
    const student = await createStudent(world, { firstName: 'Ix2', email: user.email, batchId: batch.id });
    const token = await tokenFor(user);
    await grantInstituteCredits(world, 2);
    const [policyAssignment] = await assignInterview(world, templateId, [student.id]);
    const [plainAssignment] = await assignInterview(world, plainTemplateId, [student.id]);

    const start = (assignmentId: string) => api().post(`/api/v1/student-portal/assignments/${assignmentId}/start`).set(authHeader(token));
    const policyStart = await start(policyAssignment);
    expect(policyStart.status).toBe(200);
    const policySession = await api().get(`/api/v1/interview/${policyStart.body.data.interviewId}/session`).set(authHeader(token));
    expect(policySession.status).toBe(200);
    expect(policySession.body.data.conversationSettings).toEqual({ ...DEFAULTS, mode: 'manual', allowModeSwitch: false, autoSubmit: false, allowAutoSubmit: false });

    const plainStart = await start(plainAssignment);
    expect(plainStart.status).toBe(200);
    const plainSession = await api().get(`/api/v1/interview/${plainStart.body.data.interviewId}/session`).set(authHeader(token));
    expect(plainSession.body.data.conversationSettings).toEqual(DEFAULTS);

    // The institute's own staff cannot read the student's interview session through this route.
    expect((await api().get(`/api/v1/interview/${policyStart.body.data.interviewId}/session`).set(authHeader(world.owner.token))).status).toBe(404);
  });
});
