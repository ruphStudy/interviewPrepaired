/**
 * Candidate assessment-invitation tokens over real HTTP (QA Phase 1B, QA-BL-042).
 *
 * The raw token opens a hiring assessment, so it must reach only the candidate's inbox. EmployerInterviewInvitation
 * Controller returns it only under the explicit local-development opt-in (canExposeInvitationTokens), on both create
 * and regenerate.
 *
 * Fixture note: creating an invitation requires a COMPLETED interview blueprint and a rubric for the application,
 * which are AI-generated artifacts. Only those two "current artifact" lookups are stubbed (returning a completed
 * blueprint id and a rubric id); the routes, guards, controller, invitation service, persistence and email run for
 * real. The public candidate endpoint resolves the real blueprint document, so opening the assessment with the
 * emailed token is not exercised here (Phase 2, with a blueprint fixture); instead the emailed token is proved to be
 * the live credential by matching its SHA-256 hash to the stored invitation.
 */
jest.mock('express-rate-limit', () => require('../helpers/rateLimitPassthrough'));

import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { createOrganization, createCandidate, tokenFor, authHeader } from '../helpers/factories';
import { captureEmails, extractLinkToken, EmailSink } from '../helpers/emailSink';
import { env } from '../../../src/config/environment';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';
import { EmployerInterviewBlueprintStatus } from '../../../src/constants/employerInterviewBlueprint';
import { employerInterviewBlueprintService } from '../../../src/services/EmployerInterviewBlueprintService';
import { employerInterviewCompetencyRubricService } from '../../../src/services/EmployerInterviewCompetencyRubricService';

let mail: EmailSink;
beforeEach(() => {
  mail = captureEmails();
  jest.spyOn(employerInterviewBlueprintService, 'getCurrentBlueprint').mockImplementation(async () => ({ id: BLUEPRINT_ID, status: EmployerInterviewBlueprintStatus.COMPLETED }) as never);
  jest.spyOn(employerInterviewCompetencyRubricService, 'getCurrentRubric').mockImplementation(async () => ({ id: RUBRIC_ID }) as never);
});
afterEach(() => {
  mail.restore();
  jest.restoreAllMocks();
});

const BLUEPRINT_ID = new Types.ObjectId().toString();
const RUBRIC_ID = new Types.ObjectId().toString();

/** A company with a shortlisted application, as the employer flow leaves it right before inviting. */
async function shortlistedApplication() {
  const { organization, owner, ownerMember } = await createOrganization({ name: 'QA Assessment Employer' });
  const candidate = await createCandidate(organization, ownerMember);
  const job = await EmployerJob.create({ organizationId: organization._id, title: 'QA Assessed Role', createdByMembershipId: ownerMember._id });
  const application = await EmployerJobApplication.create({
    organizationId: organization._id,
    jobId: job._id,
    candidateId: candidate._id,
    status: EmployerJobApplicationStatus.SHORTLISTED,
    appliedAt: new Date(),
    createdByMembershipId: ownerMember._id,
  });
  const base = `/api/v1/organizations/${organization._id}/applications/${application._id}/interview-invitation`;
  return { base, ownerToken: await tokenFor(owner), candidateEmail: candidate.email as string };
}

async function withExposure<T>(settings: { flag: boolean; nodeEnv: string; frontendUrl: string }, fn: () => Promise<T>): Promise<T> {
  const e = env as { devExposeInvitationTokens: boolean; nodeEnv: string; frontendUrl: string };
  const saved = { flag: e.devExposeInvitationTokens, nodeEnv: e.nodeEnv, frontendUrl: e.frontendUrl };
  Object.assign(e, { devExposeInvitationTokens: settings.flag, nodeEnv: settings.nodeEnv, frontendUrl: settings.frontendUrl });
  try {
    return await fn();
  } finally {
    Object.assign(e, { devExposeInvitationTokens: saved.flag, nodeEnv: saved.nodeEnv, frontendUrl: saved.frontendUrl });
  }
}

const emailedToken = (sink: EmailSink, email: string) => extractLinkToken(sink.latestTo(email), 'interview-invite');
/** The invitation whose stored hash matches `token`, i.e. the token is the live credential for it. */
const invitationFor = (token: string) => EmployerInterviewInvitation.findOne({ tokenHash: crypto.createHash('sha256').update(token).digest('hex') });

describe('Candidate assessment-invitation tokens (QA-BL-042)', () => {
  it('[TC-INV-019] by default the create response carries no token; the candidate gets the live token by email', async () => {
    const { base, ownerToken, candidateEmail } = await shortlistedApplication();
    for (const nodeEnv of ['test', 'development', 'staging']) {
      await EmployerInterviewInvitation.deleteMany({});
      const res = await withExposure({ flag: false, nodeEnv, frontendUrl: 'http://localhost:3000' }, () => api().post(base).set(authHeader(ownerToken)).send({}));
      expect({ nodeEnv, status: res.status }).toEqual({ nodeEnv, status: 201 });
      expect(JSON.stringify(res.body)).not.toMatch(/"token"|tokenHash/);
      const token = emailedToken(mail, candidateEmail);
      expect((await invitationFor(token))?.status).toBe('active');
    }
  });

  it('[TC-INV-020] the token is in the response only with the opt-in, a development/test NODE_ENV and a loopback FRONTEND_URL', async () => {
    const { base, ownerToken, candidateEmail } = await shortlistedApplication();
    const cases: Array<[string, { flag: boolean; nodeEnv: string; frontendUrl: string }, boolean]> = [
      ['opt-in, development, localhost', { flag: true, nodeEnv: 'development', frontendUrl: 'http://localhost:3000' }, true],
      ['opt-in, staging', { flag: true, nodeEnv: 'staging', frontendUrl: 'http://localhost:3000' }, false],
      ['opt-in, production', { flag: true, nodeEnv: 'production', frontendUrl: 'http://localhost:3000' }, false],
      ['opt-in, shared host', { flag: true, nodeEnv: 'development', frontendUrl: 'https://staging.example.com' }, false],
    ];
    for (const [label, settings, exposed] of cases) {
      await EmployerInterviewInvitation.deleteMany({});
      const res = await withExposure(settings, () => api().post(base).set(authHeader(ownerToken)).send({}));
      expect({ label, status: res.status }).toEqual({ label, status: 201 });
      expect({ label, token: res.body.data.token }).toEqual({ label, token: exposed ? emailedToken(mail, candidateEmail) : undefined });
    }
  });

  it('[TC-INV-021] regenerating a revoked invitation never returns the new token by default either, and only the new emailed token is live', async () => {
    const { base, ownerToken, candidateEmail } = await shortlistedApplication();
    expect((await api().post(base).set(authHeader(ownerToken)).send({})).status).toBe(201);
    const first = emailedToken(mail, candidateEmail);
    expect((await api().post(`${base}/revoke`).set(authHeader(ownerToken)).send({})).status).toBe(200);

    const regen = await api().post(`${base}/regenerate`).set(authHeader(ownerToken)).send({});
    expect(regen.status).toBe(200);
    expect(JSON.stringify(regen.body)).not.toMatch(/"token"|tokenHash/);
    const second = emailedToken(mail, candidateEmail);
    expect(second).not.toBe(first);
    expect((await invitationFor(second))?.status).toBe('active');
    expect(await invitationFor(first)).toBeNull(); // the old link no longer matches anything
  });
});
