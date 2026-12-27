/**
 * QA Phase 2, group A: Super Admin dashboard, analytics, interview management and conversation analytics over real
 * HTTP. Numbers are checked against data seeded in this file's own in-memory database.
 */
import { api } from '../helpers/app';
import { createUser, authHeader } from '../helpers/factories';
import { Interview } from '../../../src/models/interview.model';
import { InterviewConversationEvent } from '../../../src/models/InterviewConversationEvent.model';
import { recordEvent } from '../../../src/services/InterviewConversationAnalyticsService';
import { User } from '../../../src/models/user.model';
import { ADMIN_BASE, createSuperAdmin, seedInterview } from './fixtures';

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

describe('Super Admin dashboard (runs first, on an empty interview collection)', () => {
  it('[TC-ADM-DSH-001] totals, active users, status counts, average score, top topics and the five most recent interviews match the seeded data', async () => {
    const { token } = await createSuperAdmin();
    const alice = await createUser({ label: 'dash-alice', name: 'Dash Alice' });
    const bob = await createUser({ label: 'dash-bob', name: 'Dash Bob' });
    await createUser({ label: 'dash-inactive', isActive: false });
    await seedInterview(alice, { topic: 'React', status: 'completed', averageOverallScore: 6, createdAt: new Date(Date.now() - 5 * DAY) });
    await seedInterview(alice, { topic: 'React', status: 'evaluated', averageOverallScore: 8, createdAt: new Date(Date.now() - 4 * DAY) });
    await seedInterview(bob, { topic: 'React', status: 'in-progress', createdAt: new Date(Date.now() - 3 * DAY) });
    await seedInterview(bob, { topic: 'Node.js', status: 'completed', averageOverallScore: 4, createdAt: new Date(Date.now() - 2 * DAY) });
    await seedInterview(bob, { topic: 'Node.js', status: 'created', createdAt: new Date(Date.now() - 1 * DAY) });
    const newest = await seedInterview(alice, { topic: 'SQL', status: 'paused' });

    const res = await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data.stats).toEqual({
      totalUsers: await User.countDocuments(),
      activeUsers: await User.countDocuments({ isActive: true }),
      totalInterviews: 6,
      completedInterviews: 2,
      evaluatedInterviews: 1,
      averageScore: 6,
    });
    expect(res.body.data.stats.totalUsers - res.body.data.stats.activeUsers).toBe(1);
    expect(res.body.data.topicStats).toEqual([
      { topic: 'React', count: 3 },
      { topic: 'Node.js', count: 2 },
      { topic: 'SQL', count: 1 },
    ]);
    const recent = res.body.data.recentInterviews;
    expect(recent).toHaveLength(5);
    expect(recent[0]).toMatchObject({ id: newest._id.toString(), topic: 'SQL', status: 'paused', userName: 'Dash Alice', userEmail: alice.email });
    expect(recent.map((r: { topic: string }) => r.topic)).toEqual(['SQL', 'Node.js', 'Node.js', 'React', 'React']);
  });
});

describe('Super Admin analytics', () => {
  it('[TC-ADM-ANL-001] the 30-day trend counts interviews per UTC day and excludes older ones; scores are bucketed and averaged by difficulty', async () => {
    const { token } = await createSuperAdmin();
    const before = await api().get(`${ADMIN_BASE}/analytics`).set(authHeader(token));
    expect(before.status).toBe(200);
    const countFor = (body: { data: { interviewTrend: Array<{ _id: string; count: number }> } }, day: string) =>
      body.data.interviewTrend.find((t) => t._id === day)?.count ?? 0;
    const bucket = (body: { data: { scoreDistribution: Array<{ _id: number | string; count: number }> } }, id: number | string) =>
      body.data.scoreDistribution.find((b) => b._id === id)?.count ?? 0;

    const user = await createUser({ label: 'analytics' });
    const tenDaysAgo = new Date(Date.now() - 10 * DAY);
    await seedInterview(user, { createdAt: tenDaysAgo, difficulty: 'expert', status: 'completed', averageOverallScore: 9 });
    await seedInterview(user, { createdAt: tenDaysAgo, difficulty: 'expert', status: 'completed', averageOverallScore: 5 });
    await seedInterview(user, { createdAt: new Date(Date.now() - 45 * DAY), difficulty: 'beginner', status: 'completed', averageOverallScore: 1 });

    const after = await api().get(`${ADMIN_BASE}/analytics`).set(authHeader(token));
    expect(countFor(after.body, isoDay(tenDaysAgo)) - countFor(before.body, isoDay(tenDaysAgo))).toBe(2);
    expect(after.body.data.interviewTrend.some((t: { _id: string }) => t._id === isoDay(new Date(Date.now() - 45 * DAY)))).toBe(false);
    const days = after.body.data.interviewTrend.map((t: { _id: string }) => t._id);
    expect([...days].sort()).toEqual(days);

    expect(bucket(after.body, 8) - bucket(before.body, 8)).toBe(1);
    expect(bucket(after.body, 4) - bucket(before.body, 4)).toBe(1);
    expect(bucket(after.body, 0) - bucket(before.body, 0)).toBe(1);

    const expert = after.body.data.scoresByDifficulty.find((d: { _id: string }) => d._id === 'expert');
    expect(expert).toEqual({ _id: 'expert', averageScore: 7, count: 2 });
  });
});

describe('Super Admin interview management', () => {
  it('[TC-ADM-INT-001] the list joins the owner, reports the score, filters by status and topic, and pages', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'int-list', name: 'Interview Lister' });
    await seedInterview(user, { topic: 'Kubernetes Basics', status: 'evaluated', averageOverallScore: 7.5 });
    await seedInterview(user, { topic: 'kubernetes networking', status: 'in-progress' });
    await seedInterview(user, { topic: 'GraphQL', status: 'evaluated', averageOverallScore: 3 });

    const byTopic = await api().get(`${ADMIN_BASE}/interviews?topic=KUBERNETES`).set(authHeader(token));
    expect(byTopic.status).toBe(200);
    expect(byTopic.body.data.pagination.total).toBe(2);
    expect(byTopic.body.data.interviews.map((i: { topic: string }) => i.topic).sort()).toEqual(['Kubernetes Basics', 'kubernetes networking']);

    const evaluatedK8s = await api().get(`${ADMIN_BASE}/interviews?topic=kubernetes&status=evaluated`).set(authHeader(token));
    expect(evaluatedK8s.body.data.interviews).toHaveLength(1);
    expect(evaluatedK8s.body.data.interviews[0]).toMatchObject({
      topic: 'Kubernetes Basics',
      status: 'evaluated',
      overallScore: 7.5,
      userName: 'Interview Lister',
      userEmail: user.email,
      totalQuestions: 3,
      currentQuestion: 1,
    });

    const total = await Interview.countDocuments();
    const page = await api().get(`${ADMIN_BASE}/interviews?page=2&limit=2`).set(authHeader(token));
    expect(page.body.data.pagination).toEqual({ page: 2, limit: 2, total, pages: Math.ceil(total / 2) });
    expect(page.body.data.interviews).toHaveLength(Math.min(2, total - 2));

    expect((await api().get(`${ADMIN_BASE}/interviews?status=abandoned`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/interviews?limit=1000`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-INT-002] deleting an interview removes it (gone from list and dashboard counts); a second delete is 404', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'int-delete' });
    const doomed = await seedInterview(user, { topic: 'Delete Me Topic' });
    const before = (await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(token))).body.data.stats.totalInterviews;
    const res = await api().delete(`${ADMIN_BASE}/interviews/${doomed._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(await Interview.findById(doomed._id)).toBeNull();
    const after = (await api().get(`${ADMIN_BASE}/dashboard`).set(authHeader(token))).body.data.stats.totalInterviews;
    expect(after).toBe(before - 1);
    expect((await api().get(`${ADMIN_BASE}/interviews?topic=Delete%20Me`).set(authHeader(token))).body.data.pagination.total).toBe(0);
    expect((await api().delete(`${ADMIN_BASE}/interviews/${doomed._id}`).set(authHeader(token))).status).toBe(404);
    expect((await api().delete(`${ADMIN_BASE}/interviews/not-an-id`).set(authHeader(token))).status).toBe(400);
  });
});

describe('Super Admin conversation analytics', () => {
  it('[TC-ADM-CNV-001] event counts aggregate by type within the requested window, sorted by count, and default to 7 days', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'conv-counts' });
    const a = await seedInterview(user);
    const b = await seedInterview(user);
    await recordEvent({ interviewId: a._id.toString(), eventType: 'NEXT_MOVE_SELECTED', questionNumber: 2, moveType: 'FOLLOW_UP' });
    await recordEvent({ interviewId: a._id.toString(), eventType: 'NEXT_MOVE_SELECTED', questionNumber: 3, moveType: 'DEEPEN' });
    await recordEvent({ interviewId: b._id.toString(), eventType: 'NEXT_MOVE_SELECTED', questionNumber: 2, moveType: 'FOLLOW_UP' });
    await recordEvent({ interviewId: b._id.toString(), eventType: 'INTERVIEW_COMPLETED' });
    await recordEvent({ interviewId: a._id.toString(), eventType: 'MEMORY_CALLBACK_SELECTED', occurredAt: new Date(Date.now() - 20 * DAY) });

    const week = await api().get(`${ADMIN_BASE}/conversation-analytics/event-counts`).set(authHeader(token));
    expect(week.status).toBe(200);
    expect(week.body.data.days).toBe(7);
    expect(week.body.data.counts).toEqual([
      { eventType: 'NEXT_MOVE_SELECTED', count: 3 },
      { eventType: 'INTERVIEW_COMPLETED', count: 1 },
    ]);

    const month = await api().get(`${ADMIN_BASE}/conversation-analytics/event-counts?days=30`).set(authHeader(token));
    expect(month.body.data.counts).toEqual(expect.arrayContaining([{ eventType: 'MEMORY_CALLBACK_SELECTED', count: 1 }]));

    expect((await api().get(`${ADMIN_BASE}/conversation-analytics/event-counts?days=0`).set(authHeader(token))).status).toBe(400);
    expect((await api().get(`${ADMIN_BASE}/conversation-analytics/event-counts?days=91`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-CNV-002] the interview path summary counts real questions, follow-ups, probes, warm-up and completion for that interview only', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'conv-path' });
    const interview = await seedInterview(user);
    const other = await seedInterview(user);
    const id = interview._id.toString();
    await recordEvent({ interviewId: id, eventType: 'WARM_UP_PRESENTED', questionNumber: 1 });
    await recordEvent({ interviewId: id, eventType: 'NEXT_MOVE_SELECTED', questionNumber: 2, moveType: 'FOLLOW_UP' });
    await recordEvent({ interviewId: id, eventType: 'NEXT_MOVE_SELECTED', questionNumber: 3, moveType: 'CONTINUE_BLUEPRINT' });
    await recordEvent({ interviewId: id, eventType: 'CLAIM_PROBE_SELECTED', questionNumber: 4 });
    await recordEvent({ interviewId: id, eventType: 'SWITCH_COMPETENCY_SELECTED', questionNumber: 5 });
    await recordEvent({ interviewId: id, eventType: 'DEEP_PROBE_ENTERED', questionNumber: 4 });
    await recordEvent({ interviewId: id, eventType: 'DEEP_PROBE_ENTERED', questionNumber: 4 }); // retried: idempotent per question
    await recordEvent({ interviewId: id, eventType: 'INTERVIEW_COMPLETED' });
    await recordEvent({ interviewId: id, eventType: 'INTERVIEW_COMPLETED' }); // retried: idempotent per interview
    await recordEvent({ interviewId: other._id.toString(), eventType: 'CONTRADICTION_PROBE_SELECTED', questionNumber: 2 });

    const res = await api().get(`${ADMIN_BASE}/conversation-analytics/interviews/${id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      totalRealQuestions: 4,
      warmUpUsed: true,
      followUpCount: 1,
      competencySwitchCount: 1,
      deepProbeCount: 1,
      memoryCallbackCount: 0,
      claimProbeCount: 1,
      contradictionProbeCount: 0,
      scenarioProbeCount: 0,
      completed: true,
    });
    expect(await InterviewConversationEvent.countDocuments({ interviewId: interview._id, eventType: 'INTERVIEW_COMPLETED' })).toBe(1);
    expect((await api().get(`${ADMIN_BASE}/conversation-analytics/interviews/bad-id`).set(authHeader(token))).status).toBe(400);
  });

  it('[TC-ADM-CNV-003] an interview with no recorded events has an all-zero, not-completed path summary', async () => {
    const { token } = await createSuperAdmin();
    const user = await createUser({ label: 'conv-empty' });
    const interview = await seedInterview(user);
    const res = await api().get(`${ADMIN_BASE}/conversation-analytics/interviews/${interview._id}`).set(authHeader(token));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ totalRealQuestions: 0, warmUpUsed: false, completed: false, followUpCount: 0 });
  });
});
