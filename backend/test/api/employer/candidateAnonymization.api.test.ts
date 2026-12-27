/**
 * QA-BL-053 — candidate privacy anonymisation removes the candidate's personal data from every related and
 * derived record (parsed resumes, talent profile, invitations and their email delivery log, notes,
 * communications, reports, interview rows), keeps the organization's business records and the audit trail,
 * leaves other candidates and other organizations untouched, and is safe to repeat.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import mongoose, { Types } from 'mongoose';
import { api } from '../helpers/app';
import { companyWithStaff, as, createCandidateViaApi, CompanyContext, testEmail } from './fixtures';
import EmployerCandidate from '../../../src/models/EmployerCandidate.model';
import EmployerCandidateResumeAnalysis from '../../../src/models/EmployerCandidateResumeAnalysis.model';
import EmployerCandidateResumeSource from '../../../src/models/EmployerCandidateResumeSource.model';
import EmployerCandidateCommunication from '../../../src/models/EmployerCandidateCommunication.model';
import EmployerJobApplicationNote from '../../../src/models/EmployerJobApplicationNote.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import EmployerHiringAssessmentReport from '../../../src/models/EmployerHiringAssessmentReport.model';
import EmployerUnifiedTalentProfile from '../../../src/models/EmployerUnifiedTalentProfile.model';
import { EmailDelivery } from '../../../src/models/EmailDelivery.model';
import { Interview } from '../../../src/models/interview.model';
import { PrivacyActionAudit } from '../../../src/models/PrivacyActionAudit.model';
import { fileStorageService } from '../../../src/services/FileStorageService';
import { buildIdentifierRedactor, REDACTED, candidateAnonymizationService } from '../../../src/services/CandidateAnonymizationService';
import { operationalJobService } from '../../../src/services/OperationalJobService';
import { OperationalJob } from '../../../src/models/OperationalJob.model';
import { OperationalJobType } from '../../../src/constants/operationalJob';
import { hasOrganizationPermission, OrganizationPermission } from '../../../src/constants/organizationPermissions';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

interface OpenAIMock {
  baseURL: string;
  addFixture(f: { match?: RegExp | string; content?: unknown }): void;
  close(): Promise<void>;
}
let mock: OpenAIMock;
let previousBase: string | undefined;
let ctx: CompanyContext;
beforeAll(async () => {
  mock = await startOpenAIMock({ port: 0 });
  previousBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  ctx = await companyWithStaff();
});
afterAll(async () => {
  process.env.OPENAI_BASE_URL = previousBase;
  await mock.close();
});
afterEach(() => {
  jest.restoreAllMocks();
});

interface Identity {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  parsedEmail: string;
  parsedPhone: string;
}

function identity(label: string, firstName: string, lastName: string): Identity {
  return {
    firstName,
    lastName,
    email: testEmail(label),
    phone: '+1 555 010 4477',
    parsedEmail: `${label}.parsed@qa.example.com`,
    parsedPhone: '+1 555 019 2288',
  };
}

const oid = (id: string) => new Types.ObjectId(id);

/** A candidate with a parsed resume, a talent profile and a realistic spread of related records that mention them. */
async function candidateWithHistory(c: CompanyContext, who: Identity): Promise<{ id: string; invitationId: Types.ObjectId }> {
  mock.addFixture({
    match: /expert resume\/CV parser/,
    content: {
      name: { fullName: `${who.firstName} ${who.lastName}`, firstName: who.firstName, lastName: who.lastName },
      contact: { email: who.parsedEmail, phone: who.parsedPhone, linkedinUrl: `https://linkedin.com/in/${who.lastName.toLowerCase()}` },
      summary: `${who.firstName} is a backend engineer at Initech`,
      experience: [{ company: 'Initech', title: 'Backend Engineer', location: 'Pune', startDate: '2020-01', durationMonths: 48, responsibilities: ['Built billing'], achievements: ['Cut costs'], technologies: ['Go'] }],
      education: [{ institution: 'Private University', degree: 'BSc', field: 'Computer Science', startYear: 2015, endYear: 2019 }],
      projects: [{ name: `${who.lastName} Tracker`, description: 'personal side project', technologies: ['TypeScript'] }],
      skills: ['Go', 'PostgreSQL'],
      confidence: { overall: 0.8, ambiguousSections: [] },
    },
  });
  const id = await createCandidateViaApi(c, {
    firstName: who.firstName,
    lastName: who.lastName,
    email: who.email,
    phone: who.phone,
    headline: 'Senior Go engineer',
    currentCompany: 'Initech',
    currentTitle: 'Backend Engineer',
    location: 'Pune',
    currentSalary: 1000000,
    expectedSalary: 1500000,
  });
  await api()
    .post(`${c.base}/candidates/${id}/resumes`)
    .set(as(c.staff.owner))
    .attach('resume', Buffer.from(`${who.firstName} ${who.lastName} ${who.parsedEmail}`), { filename: 'cv.txt', contentType: 'text/plain' })
    .expect(201);
  await api().post(`${c.base}/candidates/${id}/resumes/analyze`).set(as(c.staff.owner)).expect(200);
  await api().post(`${c.base}/candidates/${id}/talent-profile/build`).set(as(c.staff.owner)).expect(200);

  const scope = { organizationId: c.organization._id, candidateId: oid(id) };
  const fullName = `${who.firstName} ${who.lastName}`;
  const applicationId = new Types.ObjectId();
  const now = new Date();
  await EmployerJobApplicationNote.collection.insertOne({
    ...scope,
    applicationId,
    body: `Spoke with ${fullName} (${who.email}, ${who.phone}) today about the role.`,
    createdAt: now,
    updatedAt: now,
  });
  await EmployerCandidateCommunication.collection.insertOne({
    ...scope,
    channel: 'email',
    direction: 'outbound',
    communicationType: 'follow_up',
    subject: `Next steps for ${who.firstName}`,
    summary: `Emailed ${who.email}; ${who.firstName} will reply this week.`,
    createdAt: now,
    updatedAt: now,
  });
  const invitationId = new Types.ObjectId();
  await EmployerInterviewInvitation.collection.insertOne({
    _id: invitationId,
    ...scope,
    applicationId,
    status: 'active',
    invitedEmail: who.email,
    invitedName: fullName,
    message: `Hi ${who.firstName}, looking forward to it.`,
    tokenHash: `qa-hash-${invitationId}`,
    createdAt: now,
    updatedAt: now,
  });
  await EmailDelivery.collection.insertOne({
    recipient: who.email,
    recipientHash: 'qa-recipient-hash',
    templateCode: 'employer_interview_invitation',
    status: 'queued',
    provider: 'dev-console',
    subject: 'Your interview invitation from QA Org',
    idempotencyKey: `candidate-interview-invite:${invitationId}:qa`,
    relatedEntityType: 'EmployerInterviewInvitation',
    relatedEntityId: invitationId.toString(),
    pendingContent: { html: `<p>Hi ${who.firstName}</p>`, text: `Hi ${who.firstName}` },
    createdAt: now,
    updatedAt: now,
  });
  const interviewId = new Types.ObjectId();
  await EmployerHiringAssessmentReport.collection.insertOne({
    ...scope,
    applicationId,
    interviewId,
    assessmentResultId: new Types.ObjectId(),
    status: 'completed',
    report: {
      executiveSummary: `${fullName} showed strong Go fundamentals.`,
      competencySummary: [{ competencyName: 'Go', importance: 'high', score: 4, evidenceStatus: 'demonstrated', summary: `${who.firstName} explained goroutines clearly.` }],
      interviewerNotes: [`Ask ${who.firstName} about scaling`],
    },
    createdAt: now,
    updatedAt: now,
  });
  await Interview.collection.insertOne({
    _id: interviewId,
    organizationId: c.organization._id,
    employerCandidateId: oid(id),
    purpose: 'hiring_assessment',
    topic: 'Go',
    status: 'completed',
    questions: [{ questionText: 'Introduce yourself', answerText: `I am ${fullName}, you can reach me on ${who.phone}.` }],
    createdAt: now,
    updatedAt: now,
  });
  return { id, invitationId };
}

/** Every document in the database (all collections) whose JSON contains one of the needles. */
async function documentsContaining(needles: string[]): Promise<string[]> {
  const hits: string[] = [];
  const db = mongoose.connection.db!;
  for (const { name } of await db.listCollections().toArray()) {
    // eslint-disable-next-line no-await-in-loop
    const docs = await db.collection(name).find({}).toArray();
    for (const doc of docs) {
      const json = JSON.stringify(doc).toLowerCase();
      const found = needles.filter((n) => json.includes(n.toLowerCase()));
      if (found.length > 0) hits.push(`${name}:${String(doc._id)} -> ${found.join(', ')}`);
    }
  }
  return hits;
}

/** Everything stored about one candidate, for before/after comparisons. */
async function candidateFootprint(c: CompanyContext, id: string, invitationId: Types.ObjectId): Promise<string> {
  const scope = { organizationId: c.organization._id, candidateId: oid(id) };
  const parts = await Promise.all([
    EmployerCandidate.collection.find({ _id: oid(id) }).toArray(),
    EmployerCandidateResumeAnalysis.collection.find(scope).toArray(),
    EmployerUnifiedTalentProfile.collection.find(scope).toArray(),
    EmployerJobApplicationNote.collection.find(scope).toArray(),
    EmployerCandidateCommunication.collection.find(scope).toArray(),
    EmployerInterviewInvitation.collection.find(scope).toArray(),
    EmployerHiringAssessmentReport.collection.find(scope).toArray(),
    Interview.collection.find({ organizationId: c.organization._id, employerCandidateId: oid(id) }).toArray(),
    EmailDelivery.collection.find({ relatedEntityId: invitationId.toString() }).toArray(),
  ]);
  return JSON.stringify(parts);
}

describe('Candidate anonymisation across related records (QA-BL-053)', () => {
  it('[TC-CAND-PRIV-001] no document anywhere keeps the candidate\'s name, email, phone or parsed contact details; business records and the audit remain', async () => {
    const who = identity('anon-full', 'Zebulon', 'Quartermaine');
    const { id, invitationId } = await candidateWithHistory(ctx, who);
    const deleteSpy = jest.spyOn(fileStorageService, 'deleteFileOrScheduleRetry');

    const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(res.status).toBe(200);

    expect(await documentsContaining(['Zebulon', 'Quartermaine', who.email, who.phone, who.parsedEmail, who.parsedPhone, '5550104477'])).toEqual([]);

    // Candidate row: kept, every personal field cleared.
    const stored = await EmployerCandidate.findById(id).lean();
    expect(stored).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate', email: `deleted.${id}@deleted.invalid` });
    for (const field of ['phone', 'headline', 'currentCompany', 'currentTitle', 'location', 'currentSalary', 'expectedSalary']) {
      expect(stored).not.toHaveProperty(field);
    }

    // Storage lifecycle: every resume file deleted and its source row removed.
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(await EmployerCandidateResumeSource.countDocuments({ candidateId: id })).toBe(0);

    // Parsed resume: only scoring-relevant, non-identifying data is kept.
    const analysis = await EmployerCandidateResumeAnalysis.findOne({ candidateId: id }).lean();
    expect(analysis?.profile?.skills).toEqual(['Go', 'PostgreSQL']);
    expect(analysis?.profile?.name).toBeUndefined();
    expect(analysis?.profile?.contact).toBeUndefined();
    expect(analysis?.profile?.summary).toBeUndefined();
    expect(analysis?.profile?.experience?.[0]).toMatchObject({ title: 'Backend Engineer', durationMonths: 48, technologies: ['Go'] });
    expect(JSON.stringify(analysis)).not.toMatch(/Initech|Private University|Pune|side project/);

    // Talent profile reads back with the placeholder identity.
    const profile = await api().get(`${ctx.base}/candidates/${id}/talent-profile`).set(as(ctx.staff.owner));
    expect(profile.status).toBe(200);
    expect(JSON.stringify(profile.body)).toContain('Deleted Candidate');

    // Free text keeps its business content, minus the identifiers.
    const note = await EmployerJobApplicationNote.findOne({ candidateId: id }).lean();
    expect(note?.body).toBe(`Spoke with ${REDACTED} (${REDACTED}, ${REDACTED}) today about the role.`);
    const report = await EmployerHiringAssessmentReport.findOne({ candidateId: id }).lean();
    expect(report?.report).toMatchObject({ executiveSummary: `${REDACTED} showed strong Go fundamentals.`, interviewerNotes: [`Ask ${REDACTED} about scaling`] });

    // The pending invitation can no longer be used, and its unsent email is cancelled without held content.
    const invitation = await EmployerInterviewInvitation.findById(invitationId).lean();
    expect(invitation).toMatchObject({ status: 'revoked', invitedEmail: `deleted.${id}@deleted.invalid` });
    expect(invitation?.revokedAt).toBeInstanceOf(Date);
    expect(invitation).not.toHaveProperty('invitedName');
    expect(invitation).not.toHaveProperty('message');
    const delivery = await EmailDelivery.findOne({ relatedEntityId: invitationId.toString() }).select('+pendingContent').lean();
    expect(delivery).toMatchObject({ status: 'cancelled', recipient: `deleted.${id}@deleted.invalid`, templateCode: 'employer_interview_invitation' });
    expect(delivery?.pendingContent).toBeUndefined();

    // The interview row is kept (the organization's assessment record) with the identifiers removed.
    const interview = await Interview.collection.findOne({ employerCandidateId: oid(id) });
    expect(interview?.questions[0].answerText).toBe(`I am ${REDACTED}, you can reach me on ${REDACTED}.`);

    // The audit is completed and records counts only.
    const audit = await PrivacyActionAudit.findOne({ candidateId: id, action: 'candidate_anonymized' }).lean();
    expect(audit).toMatchObject({ status: 'completed', metadata: { resumeFilesDeleted: 1, invitationsRevoked: 1, emailDeliveriesAnonymized: 1 } });
  });

  it('[TC-CAND-PRIV-002] another candidate of the same organization and a candidate with the same details in another organization are untouched', async () => {
    const target = identity('anon-target', 'Ottoline', 'Featherstonehaugh');
    const sibling = identity('anon-sibling', 'Ottoline', 'Wainwright');
    const { id } = await candidateWithHistory(ctx, target);
    const siblingCase = await candidateWithHistory(ctx, sibling);
    const other = await companyWithStaff();
    const twin = { ...target, email: testEmail('anon-twin') };
    const twinCase = await candidateWithHistory(other, twin);
    const siblingBefore = await candidateFootprint(ctx, siblingCase.id, siblingCase.invitationId);
    const twinBefore = await candidateFootprint(other, twinCase.id, twinCase.invitationId);

    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner))).status).toBe(200);

    expect(await candidateFootprint(ctx, siblingCase.id, siblingCase.invitationId)).toBe(siblingBefore);
    expect(await candidateFootprint(other, twinCase.id, twinCase.invitationId)).toBe(twinBefore);
    expect(siblingBefore).toContain('Ottoline Wainwright');
    expect(twinBefore).toContain('Featherstonehaugh');
  });

  it('[TC-CAND-PRIV-003] repeating the anonymisation changes nothing further, never re-redacts placeholders and audits each request', async () => {
    const who = identity('anon-repeat', 'Peregrine', 'Ashcombe');
    const { id, invitationId } = await candidateWithHistory(ctx, who);
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner))).status).toBe(200);
    const after1 = await candidateFootprint(ctx, id, invitationId);

    const second = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(second.status).toBe(200);
    expect(second.body.data.candidate).toMatchObject({ firstName: 'Deleted', lastName: 'Candidate', email: `deleted.${id}@deleted.invalid` });
    expect(await candidateFootprint(ctx, id, invitationId)).toBe(after1);
    expect(after1).not.toContain(`${REDACTED}${REDACTED}`);
    expect(after1).not.toContain(`[${REDACTED}`);

    const audits = await PrivacyActionAudit.find({ candidateId: id, action: 'candidate_anonymized' }).lean();
    expect(audits.map((a) => a.status)).toEqual(['completed', 'completed']);
    expect(audits[1].metadata).toMatchObject({ redactedDocuments: 0, resumeAnalysesMinimized: 0, invitationsRevoked: 0, emailDeliveriesAnonymized: 0 });
  });

  it('[TC-CAND-PRIV-004] two simultaneous anonymisation requests both succeed and leave a consistent result', async () => {
    const who = identity('anon-race', 'Isadora', 'Pemberton');
    const { id } = await candidateWithHistory(ctx, who);
    const results = await Promise.all([0, 1].map(() => api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner))));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await documentsContaining(['Isadora', 'Pemberton', who.email, who.parsedEmail])).toEqual([]);
  });
});

describe('Candidate anonymisation — honest outcome and tenant isolation (Phase 2B)', () => {
  it('[TC-CAND-PRIV-006] a resume file that cannot be deleted is never reported as a completed anonymisation: retry scheduled, audit partial, response says pending', async () => {
    const who = identity('anon-storage', 'Leocadia', 'Thistlewood');
    const { id } = await candidateWithHistory(ctx, who);
    jest.spyOn(fileStorageService, 'deleteFile').mockRejectedValueOnce(new Error('simulated storage outage'));

    const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/pending/i);
    expect(res.body.data.candidate.privacyCleanup).toEqual({ status: 'pending', storageDeletionsPending: 1, storageDeletionsFailed: 0 });
    const audit = await PrivacyActionAudit.findOne({ candidateId: id, action: 'candidate_anonymized' }).lean();
    expect(audit).toMatchObject({ status: 'partial', metadata: { resumeFilesDeleted: 0, storageDeletionsPending: 1, storageDeletionsFailed: 0 } });
    expect(await OperationalJob.countDocuments({ jobType: OperationalJobType.STORAGE_DELETE_RETRY })).toBeGreaterThanOrEqual(1);
    // The database copy of the personal data is gone regardless.
    expect(await documentsContaining(['Leocadia', 'Thistlewood', who.email, who.parsedEmail])).toEqual([]);
  });

  it('[TC-CAND-PRIV-007] when no retry can be scheduled either, the outcome is reported as failed cleanup (audit partial), never as success', async () => {
    const who = identity('anon-storage-dead', 'Wilhelmina', 'Crabtree');
    const { id } = await candidateWithHistory(ctx, who);
    jest.spyOn(fileStorageService, 'deleteFile').mockRejectedValueOnce(new Error('simulated storage outage'));
    jest.spyOn(operationalJobService, 'enqueue').mockRejectedValueOnce(new Error('simulated queue outage'));

    const res = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));

    expect(res.status).toBe(200);
    expect(res.body.data.candidate.privacyCleanup).toEqual({ status: 'pending', storageDeletionsPending: 0, storageDeletionsFailed: 1 });
    expect(await PrivacyActionAudit.findOne({ candidateId: id, action: 'candidate_anonymized' }).lean()).toMatchObject({ status: 'partial' });
  });

  it('[TC-CAND-PRIV-008] a failure while cleaning related records fails the request and marks the audit failed (not completed, not stuck processing); a retry completes', async () => {
    const who = identity('anon-related-fail', 'Bartholomew', 'Inchcape');
    const { id } = await candidateWithHistory(ctx, who);
    jest.spyOn(candidateAnonymizationService, 'anonymizeRelatedRecords').mockRejectedValueOnce(new Error('simulated database failure'));

    const failed = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(failed.status).toBe(500);
    const firstAudit = await PrivacyActionAudit.findOne({ candidateId: id, action: 'candidate_anonymized' }).lean();
    expect(firstAudit?.status).toBe('failed');
    expect((await EmployerCandidate.findById(id).lean())?.firstName).toBe('Bartholomew');

    const retried = await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.owner));
    expect(retried.status).toBe(200);
    expect(await documentsContaining(['Bartholomew', 'Inchcape', who.email])).toEqual([]);
    const audits = await PrivacyActionAudit.find({ candidateId: id, action: 'candidate_anonymized' }).sort({ requestedAt: 1 }).lean();
    expect(audits.map((a) => a.status)).toEqual(['failed', 'completed']);
  });

  it('[TC-CAND-PRIV-009] tenant isolation and roles: only interviews:manage roles of the owning organization can anonymise; everyone else changes nothing', async () => {
    const who = identity('anon-tenant', 'Cordelia', 'Fairweather');
    const { id, invitationId } = await candidateWithHistory(ctx, who);
    const before = await candidateFootprint(ctx, id, invitationId);
    const other = await companyWithStaff();

    // Another organization's owner: through its own path (404) and through the victim's path (403).
    expect((await api().delete(`${other.base}/candidates/${id}/privacy`).set(as(other.staff.owner))).status).toBe(404);
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(other.staff.owner))).status).toBe(403);
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.outsider))).status).toBe(403);
    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`)).status).toBe(401);
    for (const role of ['recruiter', 'trainer', 'member'] as const) {
      if (hasOrganizationPermission(ctx.staff[role].member.role as OrganizationMemberRole, OrganizationPermission.INTERVIEWS_MANAGE)) continue;
      // eslint-disable-next-line no-await-in-loop
      expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff[role]))).status).toBe(403);
    }
    expect(await candidateFootprint(ctx, id, invitationId)).toBe(before);
    expect(await PrivacyActionAudit.countDocuments({ candidateId: id })).toBe(0);

    expect((await api().delete(`${ctx.base}/candidates/${id}/privacy`).set(as(ctx.staff.admin))).status).toBe(200);
  });
});

describe('Identifier redaction rules', () => {
  it('[TC-CAND-PRIV-005] names match as exact-case whole words (Unicode aware); emails, phones and URLs match anywhere, case-insensitively', () => {
    const redact = buildIdentifierRedactor(['José Álvarez', 'José', 'Álvarez', 'Jose.Alvarez@Example.com', '+91 98765 43210', 'https://github.com/jalv', 'Will', 'Al', undefined]);
    expect(redact('José Álvarez and josé')).toBe(`${REDACTED} and josé`);
    expect(redact('Mail jose.alvarez@example.com or call 9876543210 / +91 98765 43210')).toBe(`Mail ${REDACTED} or call ${REDACTED} / ${REDACTED}`);
    expect(redact('See HTTPS://GITHUB.COM/JALV for code')).toBe(`See ${REDACTED} for code`);
    expect(redact('Will will review; Willow is unrelated; Al is too short to match')).toBe(`${REDACTED} will review; Willow is unrelated; Al is too short to match`);
    expect(buildIdentifierRedactor([])('unchanged')).toBe('unchanged');
  });
});
