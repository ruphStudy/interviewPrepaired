/**
 * Candidate Portal — read-only self-service dashboard/history for a
 * candidate, matched by email against ACTIVE EmployerCandidate records
 * (never a persisted userId link, never a second parallel candidate
 * system). Mirrors StudentPortalService.tenantIsolation.test.ts's mocking
 * conventions exactly.
 * Categories: DASHBOARD, MULTIPLE ASSESSMENTS, HISTORY, CANDIDATE-SAFE
 * RESULT VISIBILITY, MULTI-EMPLOYER ISOLATION, CROSS-TENANT BLOCKING.
 */

jest.mock('../../models/user.model', () => ({
  __esModule: true,
  User: { findById: jest.fn() },
}));
jest.mock('../../models/EmployerCandidate.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));
jest.mock('../../models/EmployerInterviewInvitation.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));
jest.mock('../../models/EmployerJob.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));
jest.mock('../../models/Organization.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));
jest.mock('../../models/interview.model', () => ({
  __esModule: true,
  default: { find: jest.fn() },
}));

import { User } from '../../models/user.model';
import EmployerCandidate from '../../models/EmployerCandidate.model';
import EmployerInterviewInvitation from '../../models/EmployerInterviewInvitation.model';
import EmployerJob from '../../models/EmployerJob.model';
import Organization from '../../models/Organization.model';
import Interview from '../../models/interview.model';
import { candidatePortalService } from '../CandidatePortalService';
import { EmployerInterviewInvitationStatus } from '../../constants/employerInterviewInvitation';
import { InterviewStatus } from '../../constants/interview';

// QA-BL-111: an ACTIVE invitation past its deadline is now reported as expired, so fixtures that model a still-open
// invitation need a deadline in the future (they used fixed January 2026 dates, which have since passed).
const NOT_YET_EXPIRED = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

const mockUserFindById = User.findById as jest.Mock;
const mockCandidateFind = EmployerCandidate.find as jest.Mock;
const mockInvitationFind = EmployerInterviewInvitation.find as jest.Mock;
const mockJobFind = EmployerJob.find as jest.Mock;
const mockOrgFind = Organization.find as jest.Mock;
const mockInterviewFind = Interview.find as jest.Mock;

function selectLean<T>(value: T) {
  return { select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(value) }) };
}

const CANDIDATE_USER = '507f1f77bcf86cd799439011';
const OTHER_USER = '507f1f77bcf86cd799439022';
const ORG_A = '507f1f77bcf86cd799439033';
const ORG_B = '507f1f77bcf86cd799439044';
const CANDIDATE_A = '507f1f77bcf86cd799439055';
const CANDIDATE_B = '507f1f77bcf86cd799439066';
const JOB_A = '507f1f77bcf86cd799439077';
const JOB_B = '507f1f77bcf86cd799439088';
const INVITATION_A = '507f1f77bcf86cd799439099';
const INVITATION_B = '507f1f77bcf86cd7994390aa';

/** A legitimate candidate account: email proven (isVerified), active, not deleted — QA-BL-001 requires all three. */
function setupUser(email = 'jane@example.com', overrides: Record<string, unknown> = {}) {
  mockUserFindById.mockReturnValue({
    // QA-6B (QA-BL-046/047): emailVerifiedAt precedes every fixture invitation, so the verification-time rule (b) admits them.
    select: jest
      .fn()
      .mockResolvedValue({ _id: CANDIDATE_USER, email, isVerified: true, isActive: true, isDeleted: false, emailVerifiedAt: new Date('2020-01-01'), ...overrides }),
  });
}

describe('CandidatePortalService — identity resolution', () => {
  beforeEach(() => jest.clearAllMocks());

  it('resolves candidate records by the authenticated user\'s own email, never an email supplied by the caller', async () => {
    setupUser('jane@example.com');
    mockCandidateFind.mockReturnValue(selectLean([]));

    const result = await candidatePortalService.getDashboard(CANDIDATE_USER);

    expect(mockUserFindById).toHaveBeenCalledWith(CANDIDATE_USER);
    // QA-6B (QA-BL-046/047): ACTIVE records linked to this user, or unlinked records with this user's own email.
    expect(mockCandidateFind).toHaveBeenCalledWith({
      status: 'active',
      $or: [{ linkedUserId: CANDIDATE_USER }, { email: 'jane@example.com', linkedUserId: { $exists: false } }],
    });
    expect(result).toEqual({ dashboards: [] });
  });

  it.each([
    ['unverified email (QA-BL-001 / S1)', { isVerified: false }],
    ['isVerified missing entirely', { isVerified: undefined }],
    ['deactivated account', { isActive: false }],
    ['deleted account', { isDeleted: true }],
  ])('%s: links NO candidate records and never even queries EmployerCandidate', async (_label, overrides) => {
    setupUser('jane@example.com', overrides);
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));

    expect(await candidatePortalService.getDashboard(CANDIDATE_USER)).toEqual({ dashboards: [] });
    expect((await candidatePortalService.listAssessments(CANDIDATE_USER, {})).assessments).toEqual([]);
    expect((await candidatePortalService.getHistory(CANDIDATE_USER, {})).history).toEqual([]);
    await expect(candidatePortalService.getAssessmentDetail(CANDIDATE_USER, INVITATION_A)).rejects.toMatchObject({ statusCode: 404 });
    expect(mockCandidateFind).not.toHaveBeenCalled();
  });

  it('a nonexistent user resolves to an empty dashboard, never an error', async () => {
    mockUserFindById.mockReturnValue({ select: jest.fn().mockResolvedValue(null) });

    const result = await candidatePortalService.getDashboard(OTHER_USER);

    expect(result).toEqual({ dashboards: [] });
    expect(mockCandidateFind).not.toHaveBeenCalled();
  });

  it('a B2C-only user (no matching EmployerCandidate anywhere) gets an empty dashboard, never an error', async () => {
    setupUser('nobody-hires-me@example.com');
    mockCandidateFind.mockReturnValue(selectLean([]));

    const result = await candidatePortalService.getDashboard(CANDIDATE_USER);

    expect(result).toEqual({ dashboards: [] });
  });
});

describe('CandidatePortalService.getDashboard — multi-employer isolation', () => {
  beforeEach(() => jest.clearAllMocks());

  it('MULTI-EMPLOYER: a candidate for TWO unrelated employers gets one isolated block per employer, each showing only that employer\'s own assessments', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(
      selectLean([
        { _id: CANDIDATE_A, organizationId: ORG_A },
        { _id: CANDIDATE_B, organizationId: ORG_B },
      ])
    );
    mockInvitationFind.mockReturnValue(
      selectLean([
        {
          _id: INVITATION_A,
          organizationId: ORG_A,
          candidateId: CANDIDATE_A,
          jobId: JOB_A,
          status: EmployerInterviewInvitationStatus.ACTIVE,
          expiresAt: NOT_YET_EXPIRED,
          sentAt: new Date('2026-01-01'),
        },
        {
          _id: INVITATION_B,
          organizationId: ORG_B,
          candidateId: CANDIDATE_B,
          jobId: JOB_B,
          status: EmployerInterviewInvitationStatus.ACCEPTED,
          expiresAt: NOT_YET_EXPIRED,
          sentAt: new Date('2026-01-02'),
          acceptedAt: new Date('2026-01-03'),
        },
      ])
    );
    mockOrgFind.mockReturnValue(
      selectLean([
        { _id: ORG_A, name: 'Acme Corp' },
        { _id: ORG_B, name: 'Globex Inc' },
      ])
    );
    mockJobFind.mockReturnValue(
      selectLean([
        { _id: JOB_A, organizationId: ORG_A, title: 'Backend Engineer' },
        { _id: JOB_B, organizationId: ORG_B, title: 'Product Manager' },
      ])
    );
    mockInterviewFind.mockReturnValue(selectLean([]));

    const result = await candidatePortalService.getDashboard(CANDIDATE_USER);

    expect(result.dashboards).toHaveLength(2);
    const blockA = result.dashboards.find((d) => d.organization.id === ORG_A)!;
    const blockB = result.dashboards.find((d) => d.organization.id === ORG_B)!;

    expect(blockA.organization.name).toBe('Acme Corp');
    expect(blockA.upcoming).toHaveLength(1);
    expect(blockA.upcoming[0].job.title).toBe('Backend Engineer');
    expect(blockA.upcoming[0].status).toBe('invited');
    // Never leaks Globex's job/invitation into Acme's block.
    expect(blockA.upcoming.some((r) => r.organization.id === ORG_B)).toBe(false);

    expect(blockB.organization.name).toBe('Globex Inc');
    expect(blockB.upcoming).toHaveLength(1);
    expect(blockB.upcoming[0].job.title).toBe('Product Manager');
    expect(blockB.upcoming[0].status).toBe('in_progress');
    expect(blockB.upcoming.some((r) => r.organization.id === ORG_A)).toBe(false);

    // The invitation query is scoped to EXACT {organizationId, candidateId} pairs — never a bare candidateId filter.
    expect(mockInvitationFind).toHaveBeenCalledWith({
      $or: [
        { organizationId: ORG_A, candidateId: CANDIDATE_A },
        { organizationId: ORG_B, candidateId: CANDIDATE_B },
      ],
    });
  });
});

describe('CandidatePortalService — candidate-safe status mapping', () => {
  beforeEach(() => jest.clearAllMocks());

  it('a completed/evaluated Interview always wins the candidate-facing status, regardless of invitation.status', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));
    mockInvitationFind.mockReturnValue(
      selectLean([
        {
          _id: INVITATION_A,
          organizationId: ORG_A,
          candidateId: CANDIDATE_A,
          jobId: JOB_A,
          status: EmployerInterviewInvitationStatus.ACCEPTED,
          expiresAt: NOT_YET_EXPIRED,
          sentAt: new Date('2026-01-01'),
          interviewId: 'iv1',
        },
      ])
    );
    mockOrgFind.mockReturnValue(selectLean([{ _id: ORG_A, name: 'Acme Corp' }]));
    mockJobFind.mockReturnValue(selectLean([{ _id: JOB_A, organizationId: ORG_A, title: 'Backend Engineer' }]));
    mockInterviewFind.mockReturnValue(
      selectLean([{ _id: 'iv1', organizationId: ORG_A, status: InterviewStatus.COMPLETED, completedAt: new Date('2026-01-05') }])
    );

    const result = await candidatePortalService.listAssessments(CANDIDATE_USER, {});

    expect(result.assessments).toHaveLength(1);
    expect(result.assessments[0].status).toBe('completed');
    expect(result.assessments[0].completedAt).toEqual(new Date('2026-01-05'));
  });

  it.each([
    [EmployerInterviewInvitationStatus.ACTIVE, 'invited'],
    [EmployerInterviewInvitationStatus.ACCEPTED, 'in_progress'],
    [EmployerInterviewInvitationStatus.EXPIRED, 'expired'],
    [EmployerInterviewInvitationStatus.REVOKED, 'closed'],
  ])('maps invitation status %s -> candidate status %s when no interview exists yet', async (invitationStatus, expected) => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));
    mockInvitationFind.mockReturnValue(
      selectLean([
        {
          _id: INVITATION_A,
          organizationId: ORG_A,
          candidateId: CANDIDATE_A,
          jobId: JOB_A,
          status: invitationStatus,
          expiresAt: NOT_YET_EXPIRED,
          sentAt: new Date('2026-01-01'),
        },
      ])
    );
    mockOrgFind.mockReturnValue(selectLean([{ _id: ORG_A, name: 'Acme Corp' }]));
    mockJobFind.mockReturnValue(selectLean([{ _id: JOB_A, organizationId: ORG_A, title: 'Backend Engineer' }]));
    mockInterviewFind.mockReturnValue(selectLean([]));

    const result = await candidatePortalService.listAssessments(CANDIDATE_USER, {});

    expect(result.assessments[0].status).toBe(expected);
  });

  it('never includes a score/evaluation field anywhere in the response shape — hiring-assessment results are never shown to the candidate', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));
    mockInvitationFind.mockReturnValue(
      selectLean([
        {
          _id: INVITATION_A,
          organizationId: ORG_A,
          candidateId: CANDIDATE_A,
          jobId: JOB_A,
          status: EmployerInterviewInvitationStatus.ACCEPTED,
          expiresAt: NOT_YET_EXPIRED,
          sentAt: new Date('2026-01-01'),
          interviewId: 'iv1',
        },
      ])
    );
    mockOrgFind.mockReturnValue(selectLean([{ _id: ORG_A, name: 'Acme Corp' }]));
    mockJobFind.mockReturnValue(selectLean([{ _id: JOB_A, organizationId: ORG_A, title: 'Backend Engineer' }]));
    mockInterviewFind.mockReturnValue(
      selectLean([{ _id: 'iv1', organizationId: ORG_A, status: InterviewStatus.EVALUATED, completedAt: new Date('2026-01-05') }])
    );

    const result = await candidatePortalService.getHistory(CANDIDATE_USER, {});

    expect(JSON.stringify(result)).not.toMatch(/score|evaluation|finalReport/i);
  });
});

describe('CandidatePortalService.getHistory — completed/expired/closed only', () => {
  beforeEach(() => jest.clearAllMocks());

  it('excludes invited/in_progress rows from history', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));
    mockInvitationFind.mockReturnValue(
      selectLean([
        {
          _id: INVITATION_A,
          organizationId: ORG_A,
          candidateId: CANDIDATE_A,
          jobId: JOB_A,
          status: EmployerInterviewInvitationStatus.ACTIVE,
          expiresAt: NOT_YET_EXPIRED,
          sentAt: new Date('2026-01-01'),
        },
        {
          _id: INVITATION_B,
          organizationId: ORG_A,
          candidateId: CANDIDATE_A,
          jobId: JOB_A,
          status: EmployerInterviewInvitationStatus.EXPIRED,
          expiresAt: new Date('2026-01-05'),
          sentAt: new Date('2025-12-20'),
        },
      ])
    );
    mockOrgFind.mockReturnValue(selectLean([{ _id: ORG_A, name: 'Acme Corp' }]));
    mockJobFind.mockReturnValue(selectLean([{ _id: JOB_A, organizationId: ORG_A, title: 'Backend Engineer' }]));
    mockInterviewFind.mockReturnValue(selectLean([]));

    const result = await candidatePortalService.getHistory(CANDIDATE_USER, {});

    expect(result.history).toHaveLength(1);
    expect(result.history[0].invitationId).toBe(INVITATION_B);
    expect(result.history[0].status).toBe('expired');
  });
});

describe('CandidatePortalService.getAssessmentDetail — cross-tenant blocking', () => {
  beforeEach(() => jest.clearAllMocks());

  it('CROSS-TENANT: 404s an invitation belonging to an employer the caller has no matching candidate record with', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));
    mockInvitationFind.mockReturnValue(selectLean([])); // the $or pair filter naturally excludes ORG_B's row
    mockOrgFind.mockReturnValue(selectLean([]));
    mockJobFind.mockReturnValue(selectLean([]));
    mockInterviewFind.mockReturnValue(selectLean([]));

    await expect(candidatePortalService.getAssessmentDetail(CANDIDATE_USER, INVITATION_B)).rejects.toMatchObject({
      statusCode: 404,
      message: 'Assessment not found',
    });
  });

  it('404s immediately for an invalid ObjectId, never reaching the database', async () => {
    await expect(candidatePortalService.getAssessmentDetail(CANDIDATE_USER, 'not-an-id')).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(mockUserFindById).not.toHaveBeenCalled();
  });

  it('404s immediately when the caller has zero linked ACTIVE candidate records', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([]));

    await expect(candidatePortalService.getAssessmentDetail(CANDIDATE_USER, INVITATION_A)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(mockInvitationFind).not.toHaveBeenCalled();
  });
});

describe('CandidatePortalService.listAssessments — organizationId narrows, never widens', () => {
  beforeEach(() => jest.clearAllMocks());

  it('an organizationId the caller has no candidate record in yields zero results, never a wider/bare filter', async () => {
    setupUser();
    mockCandidateFind.mockReturnValue(selectLean([{ _id: CANDIDATE_A, organizationId: ORG_A }]));

    const result = await candidatePortalService.listAssessments(CANDIDATE_USER, { organizationId: ORG_B });

    expect(result).toEqual({ assessments: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } });
    // QA-6B (QA-BL-046/047): the verification-time rule (b) reads the first invitation of the caller's OWN unlinked
    // records, so one lookup may happen — always by exact {organizationId, candidateId} pairs of the caller's records,
    // never for the requested ORG_B and never with a bare filter. No assessment row lookup happens for ORG_B.
    for (const [filter] of mockInvitationFind.mock.calls) {
      expect(filter).toEqual({ $or: [{ organizationId: ORG_A, candidateId: CANDIDATE_A }] });
    }
    expect(mockInvitationFind.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
