/**
 * QA Phase 2 (group H, M12) — staff side of assessment proctoring (31A),
 * integrity signals (31B) and local interview calendar scheduling (31E).
 *
 * Proctoring events are produced by the public candidate token flow (group G).
 * Here they are recorded through the same trusted service entry point that
 * flow calls (EmployerAssessmentProctoringEventService.recordEvent), so the
 * opt-in gating and the staff read/integrity paths are tested end to end
 * against the persisted rows.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { addMember, authHeader, createOrganization, createUserWithToken, tokenFor } from '../helpers/factories';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import Organization, { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import Interview from '../../../src/models/interview.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerAssessmentProctoringConfig from '../../../src/models/EmployerAssessmentProctoringConfig.model';
import EmployerAssessmentProctoringEvent from '../../../src/models/EmployerAssessmentProctoringEvent.model';
import EmployerAssessmentIntegritySummary from '../../../src/models/EmployerAssessmentIntegritySummary.model';
import EmployerInterviewCalendarEvent from '../../../src/models/EmployerInterviewCalendarEvent.model';
import { employerAssessmentProctoringEventService } from '../../../src/services/EmployerAssessmentProctoringEventService';
import { createHiringInterview, HiringInterviewFixture } from './fixtures';

const iv = (orgId: string, interviewId: string) => `/api/v1/organizations/${orgId}/interviews/${interviewId}`;

let org: IOrganization;
let ownerMember: IOrganizationMember;
let ownerToken: string;
let recruiterToken: string;
let memberToken: string;
let otherOrg: IOrganization;
let otherOwnerToken: string;

beforeAll(async () => {
  const a = await createOrganization({ type: OrganizationType.COMPANY });
  org = a.organization;
  ownerMember = a.ownerMember;
  ownerToken = await tokenFor(a.owner);
  const recruiter = await createUserWithToken({ label: 'proc-recruiter' });
  await addMember(org, recruiter.user, OrganizationMemberRole.RECRUITER);
  recruiterToken = recruiter.token;
  const member = await createUserWithToken({ label: 'proc-member' });
  await addMember(org, member.user, OrganizationMemberRole.MEMBER);
  memberToken = member.token;
  const b = await createOrganization({ type: OrganizationType.COMPANY });
  otherOrg = b.organization;
  otherOwnerToken = await tokenFor(b.owner);
});

async function record(fx: HiringInterviewFixture, eventType: string, times = 1, extra: Record<string, unknown> = {}): Promise<Array<{ recorded: boolean; reason?: string }>> {
  const interview = await Interview.findById(fx.interview._id);
  const results = [];
  for (let i = 0; i < times; i += 1) {
    results.push(await employerAssessmentProctoringEventService.recordEvent(org._id as Types.ObjectId, interview!, { eventType, assessmentArea: 'interview', ...extra }));
  }
  return results;
}

describe('Proctoring configuration (31A)', () => {
  let fx: HiringInterviewFixture;
  beforeAll(async () => {
    fx = await createHiringInterview(org, ownerMember);
  });

  it('[TC-PROC-001] an unconfigured interview reports the safe default: disabled, every capture toggle on, informational', async () => {
    const res = await api().get(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`).set(authHeader(memberToken)).expect(200);
    expect(res.body.data).toEqual({
      configured: false,
      enabled: false,
      capture: { tabVisibility: true, windowBlur: true, fullscreenExit: true, copyPaste: true, navigationAttempt: true },
      enforcement: 'informational',
    });
    expect(await EmployerAssessmentProctoringConfig.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });

  it('[TC-PROC-002] while disabled, candidate events are a controlled no-op and nothing is stored', async () => {
    const [result] = await record(fx, 'copy');
    expect(result).toEqual({ recorded: false, reason: 'proctoring_disabled' });
    expect(await EmployerAssessmentProctoringEvent.countDocuments({ interviewId: fx.interview._id })).toBe(0);
  });

  it('[TC-PROC-003] recruiter enables proctoring with copy/paste capture off; the upserted row carries the server-resolved application id', async () => {
    const res = await api()
      .put(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`)
      .set(authHeader(recruiterToken))
      .send({ enabled: true, capture: { copyPaste: false }, enforcement: 'warn_candidate', applicationId: new Types.ObjectId().toString() })
      .expect(200);
    expect(res.body.data).toMatchObject({
      configured: true,
      enabled: true,
      enforcement: 'warn_candidate',
      capture: { tabVisibility: true, windowBlur: true, fullscreenExit: true, copyPaste: false, navigationAttempt: true },
      configVersion: 'assessment-proctoring-config-v1',
    });
    const rows = await EmployerAssessmentProctoringConfig.find({ interviewId: fx.interview._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].applicationId.toString()).toBe(fx.applicationId);
  });

  it('[TC-PROC-004] PUT twice (and concurrently) keeps exactly one config row per interview', async () => {
    await Promise.all([
      api().put(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`).set(authHeader(ownerToken)).send({ enabled: true }),
      api().put(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`).set(authHeader(ownerToken)).send({ enabled: true }),
    ]);
    expect(await EmployerAssessmentProctoringConfig.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-PROC-005] invalid enabled/enforcement/capture values are 400 and leave the stored config unchanged', async () => {
    const before = await EmployerAssessmentProctoringConfig.findOne({ interviewId: fx.interview._id }).lean();
    for (const body of [{ enabled: 'yes' }, { enforcement: 'block_candidate' }, { capture: 'all' }]) {
      const res = await api().put(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`).set(authHeader(ownerToken)).send(body);
      expect(res.status).toBe(400);
    }
    const after = await EmployerAssessmentProctoringConfig.findOne({ interviewId: fx.interview._id }).lean();
    expect(after?.enforcement).toBe(before?.enforcement);
    expect(after?.enabled).toBe(before?.enabled);
  });

  it('[TC-PROC-006] member (view only) can read but cannot change the config', async () => {
    await api().put(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`).set(authHeader(memberToken)).send({ enabled: false }).expect(403);
    expect((await EmployerAssessmentProctoringConfig.findOne({ interviewId: fx.interview._id }).lean())?.enabled).toBe(true);
  });

  it('[TC-PROC-007] an interview with no hiring application link cannot be configured (409)', async () => {
    const unlinked = await createHiringInterview(org, ownerMember, { unlinked: true });
    const res = await api().put(`${iv(org._id.toString(), unlinked.interviewId)}/proctoring-config`).set(authHeader(ownerToken)).send({ enabled: true }).expect(409);
    expect(res.body.message).toBe('This interview is not linked to a hiring application.');
  });
});

describe('Proctoring events and integrity signals (31A/31B)', () => {
  let fx: HiringInterviewFixture;
  beforeAll(async () => {
    fx = await createHiringInterview(org, ownerMember);
    await api()
      .put(`${iv(org._id.toString(), fx.interviewId)}/proctoring-config`)
      .set(authHeader(ownerToken))
      .send({ enabled: true, capture: { copyPaste: false } })
      .expect(200);
  });

  it('[TC-PROC-008] enabled capture types are stored; a disabled capture type is a no-op; invalid types are rejected', async () => {
    const hidden = await record(fx, 'visibility_hidden', 6);
    expect(hidden.every((r) => r.recorded)).toBe(true);
    await record(fx, 'fullscreen_exit', 2);
    await record(fx, 'window_blur', 1);
    expect(await record(fx, 'paste')).toEqual([{ recorded: false, reason: 'event_type_disabled' }]);
    const interview = await Interview.findById(fx.interview._id);
    await expect(
      employerAssessmentProctoringEventService.recordEvent(org._id as Types.ObjectId, interview!, { eventType: 'screenshot', assessmentArea: 'interview' })
    ).rejects.toMatchObject({ statusCode: 400, message: 'Invalid eventType' });
    expect(await EmployerAssessmentProctoringEvent.countDocuments({ interviewId: fx.interview._id })).toBe(9);
  });

  it('[TC-PROC-009] a forged questionIndex outside the interview is dropped from stored metadata; an implausible client timestamp is replaced by server time', async () => {
    const before = Date.now();
    await record(fx, 'navigation_attempt', 1, { metadata: { questionIndex: 99 }, occurredAt: '2001-01-01T00:00:00.000Z' });
    const row = await EmployerAssessmentProctoringEvent.findOne({ interviewId: fx.interview._id, eventType: 'navigation_attempt' }).lean();
    expect(row?.metadata).toBeUndefined();
    expect(row!.occurredAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('[TC-PROC-010] staff list returns event types/timestamps only, newest first, for every role holding candidates:view; a plain member is refused (QA-BL-006)', async () => {
    // QA-BL-006 (Phase 2D policy): candidate interview data needs candidates:view; a plain member is refused.
    await api().get(`${iv(org._id.toString(), fx.interviewId)}/proctoring-events`).set(authHeader(memberToken)).expect(403);
    const res = await api().get(`${iv(org._id.toString(), fx.interviewId)}/proctoring-events`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.events).toHaveLength(10);
    expect(Object.keys(res.body.data.events[0]).sort()).toEqual(['assessmentArea', 'eventType', 'occurredAt', 'receivedAt']);
    const times = res.body.data.events.map((e: { occurredAt: string }) => new Date(e.occurredAt).getTime());
    expect([...times].sort((x, y) => y - x)).toEqual(times);
  });

  it('[TC-PROC-011] integrity is not built until requested; build computes counts and threshold levels from the stored events', async () => {
    const before = await api().get(`${iv(org._id.toString(), fx.interviewId)}/integrity`).set(authHeader(recruiterToken)).expect(200);
    expect(before.body.data).toEqual({ built: false });
    const built = await api().post(`${iv(org._id.toString(), fx.interviewId)}/integrity/build`).set(authHeader(recruiterToken)).expect(200);
    const data = built.body.data;
    expect(data.eventCounts).toEqual({ visibilityHidden: 6, windowBlur: 1, fullscreenExit: 2, copy: 0, paste: 0, navigationAttempt: 1 });
    const levels = Object.fromEntries(data.signals.map((s: { signalType: string; level: string }) => [s.signalType, s.level]));
    expect(levels).toEqual({ repeated_tab_switching: 'high', repeated_window_blur: 'low', repeated_fullscreen_exit: 'medium', navigation_activity: 'low' });
    expect(data.reviewState).toBe('review_suggested');
    expect(data.timeline.totalRecordedEvents).toBe(10);
  });

  it('[TC-PROC-012] rebuild is an idempotent upsert (one summary row, also under concurrency) and GET returns the stored summary', async () => {
    await Promise.all([
      api().post(`${iv(org._id.toString(), fx.interviewId)}/integrity/build`).set(authHeader(ownerToken)),
      api().post(`${iv(org._id.toString(), fx.interviewId)}/integrity/build`).set(authHeader(ownerToken)),
    ]);
    expect(await EmployerAssessmentIntegritySummary.countDocuments({ interviewId: fx.interview._id })).toBe(1);
    const res = await api().get(`${iv(org._id.toString(), fx.interviewId)}/integrity`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toMatchObject({ built: true, calculationVersion: 'assessment-integrity-v1', reviewState: 'review_suggested' });
  });

  it('[TC-PROC-013] no events gives no signals and no_signals review state', async () => {
    const quiet = await createHiringInterview(org, ownerMember);
    const res = await api().post(`${iv(org._id.toString(), quiet.interviewId)}/integrity/build`).set(authHeader(ownerToken)).expect(200);
    expect(res.body.data).toMatchObject({ signals: [], reviewState: 'no_signals', timeline: { totalRecordedEvents: 0 } });
  });

  it('[TC-PROC-014] member lacks analytics:view and interviews:manage: integrity read and build are 403', async () => {
    await api().get(`${iv(org._id.toString(), fx.interviewId)}/integrity`).set(authHeader(memberToken)).expect(403);
    await api().post(`${iv(org._id.toString(), fx.interviewId)}/integrity/build`).set(authHeader(memberToken)).expect(403);
  });

  it('[TC-PROC-015] org B cannot read org A proctoring events, config or integrity through its own org path (404)', async () => {
    for (const path of ['proctoring-events', 'proctoring-config', 'integrity']) {
      const res = await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/${path}`).set(authHeader(otherOwnerToken));
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    await api().put(`${iv(otherOrg._id.toString(), fx.interviewId)}/proctoring-config`).set(authHeader(otherOwnerToken)).send({ enabled: false }).expect(404);
    await api().get(`${iv(org._id.toString(), fx.interviewId)}/proctoring-events`).set(authHeader(otherOwnerToken)).expect(403);
  });
});

describe('Interview calendar scheduling (31E)', () => {
  let fx: HiringInterviewFixture;
  const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  start.setUTCMinutes(0, 0, 0);
  const at = (minutesFromStart: number) => new Date(start.getTime() + minutesFromStart * 60_000).toISOString();

  beforeAll(async () => {
    fx = await createHiringInterview(org, ownerMember, { jobTitle: 'Backend, Payments; Team' });
  });

  it('[TC-CAL-001] nothing scheduled yet: GET reports scheduled false and the .ics is 404', async () => {
    // QA-BL-421 (QA-6C): calendar reads need candidates:view — read as the recruiter (a plain member is now 403).
    const res = await api().get(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data).toEqual({ scheduled: false });
    await api().get(`${iv(org._id.toString(), fx.interviewId)}/calendar-event/ics`).set(authHeader(recruiterToken)).expect(404);
  });

  it('[TC-CAL-002] recruiter schedules; title comes from the job, provider is local, and the row is persisted', async () => {
    const res = await api()
      .post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`)
      .set(authHeader(recruiterToken))
      .send({ startsAt: at(0), endsAt: at(45), timezone: 'Asia/Kolkata', title: 'Injected title' })
      .expect(200);
    expect(res.body.data).toMatchObject({
      scheduled: true,
      startsAt: at(0),
      endsAt: at(45),
      timezone: 'Asia/Kolkata',
      title: 'Interview — Backend, Payments; Team',
      status: 'scheduled',
      provider: 'local',
    });
    const rows = await EmployerInterviewCalendarEvent.find({ interviewId: fx.interview._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].applicationId.toString()).toBe(fx.applicationId);
    expect(rows[0].jobId.toString()).toBe(fx.jobId);
  });

  it('[TC-CAL-003] rescheduling updates the same record (no duplicates, also under concurrency)', async () => {
    await Promise.all([
      api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(ownerToken)).send({ startsAt: at(60), endsAt: at(120), timezone: 'UTC' }),
      api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(ownerToken)).send({ startsAt: at(60), endsAt: at(120), timezone: 'UTC' }),
    ]);
    const rows = await EmployerInterviewCalendarEvent.find({ interviewId: fx.interview._id }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].startsAt.toISOString()).toBe(at(60));
    expect(rows[0].timezone).toBe('UTC');
  });

  it('[TC-CAL-004] the .ics export is a valid VEVENT with UTC times and RFC 5545-escaped summary', async () => {
    // QA-BL-421 (QA-6C): read as the recruiter (candidates:view); a plain member is now 403.
    const res = await api().get(`${iv(org._id.toString(), fx.interviewId)}/calendar-event/ics`).set(authHeader(recruiterToken)).expect(200);
    expect(res.headers['content-type']).toBe('text/calendar; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="interview.ics"');
    const lines = res.text.split('\r\n');
    expect(lines[0]).toBe('BEGIN:VCALENDAR');
    expect(lines[lines.length - 1]).toBe('END:VCALENDAR');
    const row = await EmployerInterviewCalendarEvent.findOne({ interviewId: fx.interview._id }).lean();
    const utc = (iso: string) => iso.replace(/[-:]/g, '').split('.')[0] + 'Z';
    expect(lines).toEqual(
      expect.arrayContaining([
        'BEGIN:VEVENT',
        `UID:${row!._id.toString()}@enterskill`,
        `DTSTART:${utc(at(60))}`,
        `DTEND:${utc(at(120))}`,
        'SUMMARY:Interview — Backend\\, Payments\\; Team',
        'END:VEVENT',
      ])
    );
  });

  it('[TC-CAL-005] invalid schedules are rejected (400) and the stored schedule is unchanged', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ startsAt: 'tomorrow', endsAt: at(30), timezone: 'UTC' }, 'Validation Error'],
      [{ startsAt: at(30), endsAt: at(0), timezone: 'UTC' }, 'endsAt must be after startsAt'],
      [{ startsAt: at(0), endsAt: at(4), timezone: 'UTC' }, 'Duration must be between 5 and 480 minutes'],
      [{ startsAt: at(0), endsAt: at(481), timezone: 'UTC' }, 'Duration must be between 5 and 480 minutes'],
      [{ startsAt: at(0), endsAt: at(30), timezone: '' }, 'Validation Error'],
    ];
    for (const [body, message] of cases) {
      const res = await api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(ownerToken)).send(body);
      expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message });
    }
    const row = await EmployerInterviewCalendarEvent.findOne({ interviewId: fx.interview._id }).lean();
    expect(row?.startsAt.toISOString()).toBe(at(60));
  });

  it('[TC-CAL-006] member cannot schedule or cancel (403)', async () => {
    await api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(memberToken)).send({ startsAt: at(0), endsAt: at(30), timezone: 'UTC' }).expect(403);
    await api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event/cancel`).set(authHeader(memberToken)).expect(403);
  });

  it('[TC-CAL-007] org B cannot read, export, reschedule or cancel org A schedule via its own path (404)', async () => {
    await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(otherOwnerToken)).expect(404);
    await api().get(`${iv(otherOrg._id.toString(), fx.interviewId)}/calendar-event/ics`).set(authHeader(otherOwnerToken)).expect(404);
    await api().post(`${iv(otherOrg._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(otherOwnerToken)).send({ startsAt: at(0), endsAt: at(30), timezone: 'UTC' }).expect(404);
    await api().post(`${iv(otherOrg._id.toString(), fx.interviewId)}/calendar-event/cancel`).set(authHeader(otherOwnerToken)).expect(404);
    expect((await EmployerInterviewCalendarEvent.findOne({ interviewId: fx.interview._id }).lean())?.status).toBe('scheduled');
  });

  it('[TC-CAL-008] cancel marks the record cancelled; the .ics is then 404; rescheduling reactivates the same record', async () => {
    const res = await api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event/cancel`).set(authHeader(recruiterToken)).expect(200);
    expect(res.body.data.status).toBe('cancelled');
    await api().get(`${iv(org._id.toString(), fx.interviewId)}/calendar-event/ics`).set(authHeader(ownerToken)).expect(404);
    const again = await api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(ownerToken)).send({ startsAt: at(0), endsAt: at(30), timezone: 'UTC' }).expect(200);
    expect(again.body.data.status).toBe('scheduled');
    expect(await EmployerInterviewCalendarEvent.countDocuments({ interviewId: fx.interview._id })).toBe(1);
  });

  it('[TC-CAL-009] cancelling an interview that was never scheduled is 404 with a clear message', async () => {
    const never = await createHiringInterview(org, ownerMember);
    const res = await api().post(`${iv(org._id.toString(), never.interviewId)}/calendar-event/cancel`).set(authHeader(ownerToken)).expect(404);
    expect(res.body.message).toBe('No calendar event is scheduled for this interview.');
  });

  it('[TC-CAL-010] the job title is re-read on every reschedule (title follows a renamed job)', async () => {
    await EmployerJob.updateOne({ _id: fx.jobId }, { $set: { title: 'Renamed Role' } });
    const res = await api().post(`${iv(org._id.toString(), fx.interviewId)}/calendar-event`).set(authHeader(ownerToken)).send({ startsAt: at(0), endsAt: at(30), timezone: 'UTC' }).expect(200);
    expect(res.body.data.title).toBe('Interview — Renamed Role');
  });

  it('[TC-CAL-011] an archived organization keeps the schedule readable but scheduling is refused (409)', async () => {
    const s = await createOrganization({ type: OrganizationType.COMPANY });
    const token = await tokenFor(s.owner);
    const sfx = await createHiringInterview(s.organization, s.ownerMember);
    await api().post(`${iv(s.organization._id.toString(), sfx.interviewId)}/calendar-event`).set(authHeader(token)).send({ startsAt: at(0), endsAt: at(30), timezone: 'UTC' }).expect(200);
    await Organization.updateOne({ _id: s.organization._id }, { $set: { status: OrganizationStatus.ARCHIVED } });
    await api().get(`${iv(s.organization._id.toString(), sfx.interviewId)}/calendar-event`).set(authHeader(token)).expect(200);
    await api().post(`${iv(s.organization._id.toString(), sfx.interviewId)}/calendar-event`).set(authHeader(token)).send({ startsAt: at(60), endsAt: at(90), timezone: 'UTC' }).expect(409);
    await api().post(`${iv(s.organization._id.toString(), sfx.interviewId)}/calendar-event/cancel`).set(authHeader(token)).expect(409);
  });
});

describe('QA-BL-421 (QA-6C approved policy) — candidate-related intelligence and calendar data require candidates:view', () => {
  let fx: HiringInterviewFixture;
  beforeAll(async () => {
    fx = await createHiringInterview(org, ownerMember, { jobTitle: 'Policy job' });
  });

  it('[TC-QA6C-POL-005] QA-BL-421: a plain member (organization:view, no candidates:view) is 403 on the calendar event, its .ics, integrity, knowledge/graph analytics and cross-assessment intelligence; owner and recruiter keep access', async () => {
    const base = iv(org._id.toString(), fx.interviewId);
    await api().post(`${base}/calendar-event`).set(authHeader(recruiterToken)).send({ startsAt: new Date(Date.now() + 3_600_000).toISOString(), endsAt: new Date(Date.now() + 5_400_000).toISOString(), timezone: 'UTC' }).expect(200);
    const reads = [
      `${base}/calendar-event`,
      `${base}/calendar-event/ics`,
      `${base}/integrity`,
      `${base}/knowledge-analytics`,
      `${base}/graph-analytics`,
      `/api/v1/organizations/${org._id.toString()}/candidates/${fx.candidateId}/cross-assessment-intelligence`,
    ];
    for (const path of reads) {
      const denied = await api().get(path).set(authHeader(memberToken));
      expect([path, denied.status]).toEqual([path, 403]);
      expect(denied.body.message).toBe('You do not have permission to perform this action');
    }
    for (const token of [ownerToken, recruiterToken]) {
      expect((await api().get(`${base}/calendar-event`).set(authHeader(token))).status).toBe(200);
      expect((await api().get(`${base}/calendar-event/ics`).set(authHeader(token))).status).toBe(200);
      // Not yet built — but the guard passed (404 "not built"/200), never 403.
      for (const path of reads.slice(2)) {
        expect([path, (await api().get(path).set(authHeader(token))).status]).not.toEqual([path, 403]);
      }
    }
  });

  it('[TC-QA6C-POL-006] QA-BL-421: every standard role that holds analytics:view also holds candidates:view (no visible change); only MEMBER loses calendar access', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ORGANIZATION_ROLE_PERMISSIONS, OrganizationPermission } = require('../../../src/constants/organizationPermissions');
    const roles = Object.entries(ORGANIZATION_ROLE_PERMISSIONS as Record<string, string[]>);
    const losingCalendar = roles.filter(([, p]) => p.includes(OrganizationPermission.ORGANIZATION_VIEW) && !p.includes(OrganizationPermission.CANDIDATES_VIEW)).map(([r]) => r);
    const losingIntelligence = roles.filter(([, p]) => p.includes(OrganizationPermission.ANALYTICS_VIEW) && !p.includes(OrganizationPermission.CANDIDATES_VIEW)).map(([r]) => r);
    expect(losingIntelligence).toEqual([]);
    expect(losingCalendar).toEqual([OrganizationMemberRole.MEMBER]);
  });
});
