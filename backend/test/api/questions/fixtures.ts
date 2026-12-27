/**
 * Fixtures for the QA Phase 2 group D suites (question sets, file imports, interview templates, coding questions and
 * the coding assessment). Everything goes through the real Mongoose models on the per-file in-memory database.
 *
 * Request budget: the product's global limiter allows 100 /api requests per client per window and is NOT disabled
 * for these suites, so setup that is not itself under test is done through the models, and each suite file keeps its
 * own request count under that budget (every test file gets a fresh app instance and therefore a fresh limiter).
 *
 * The hiring-assessment chain (job, application, candidate, blueprint, rubric, interview, accepted invitation) is what
 * the employer flow leaves behind once a candidate has accepted an assessment invitation. The blueprint and rubric are
 * AI-generated artifacts with large schemas; the public candidate endpoints only check that they exist (blueprint
 * COMPLETED with content), so they are inserted as minimal raw documents and documented as such.
 */
import crypto from 'crypto';
import { Types } from 'mongoose';
import { IUser } from '../../../src/models/user.model';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobApplication from '../../../src/models/EmployerJobApplication.model';
import EmployerInterviewInvitation from '../../../src/models/EmployerInterviewInvitation.model';
import EmployerInterviewBlueprint from '../../../src/models/EmployerInterviewBlueprint.model';
import EmployerInterviewCompetencyRubric from '../../../src/models/EmployerInterviewCompetencyRubric.model';
import EmployerCodingQuestion from '../../../src/models/EmployerCodingQuestion.model';
import EmployerCodingTestCase from '../../../src/models/EmployerCodingTestCase.model';
import EmployerCodingAssessmentSession from '../../../src/models/EmployerCodingAssessmentSession.model';
import EmployerCodingSubmission, { EmployerCodingSubmissionStatus } from '../../../src/models/EmployerCodingSubmission.model';
import Interview from '../../../src/models/interview.model';
import QuestionSet from '../../../src/models/QuestionSet.model';
import { EmployerInterviewInvitationStatus } from '../../../src/constants/employerInterviewInvitation';
import { EmployerJobApplicationStatus } from '../../../src/constants/employerJobApplication';
import { InterviewPurpose, InterviewStatus } from '../../../src/constants/interview';
import { OrganizationStatus, OrganizationType } from '../../../src/constants/organization';
import { OrganizationMemberRole, OrganizationMemberStatus } from '../../../src/constants/organizationMember';
import { addMember, createCandidate, createOrganization, createUser, tokenFor } from '../helpers/factories';
import { interviewCreditService } from '../../../src/services/InterviewCreditService';
import { userSubscriptionService } from '../../../src/services/UserSubscriptionService';

export interface Actor {
  user: IUser;
  token: string;
  member?: IOrganizationMember;
}

export interface OrgWithStaff {
  organization: IOrganization;
  orgId: string;
  owner: Actor & { member: IOrganizationMember };
  admin: Actor;
  recruiter: Actor;
  trainer: Actor;
  member: Actor;
}

/** An organization with one active member of every role, each with a real session token. */
export async function orgWithStaff(type: OrganizationType = OrganizationType.COMPANY, status: OrganizationStatus = OrganizationStatus.ACTIVE): Promise<OrgWithStaff> {
  const { organization, owner, ownerMember } = await createOrganization({ type, status });
  const staff = async (role: OrganizationMemberRole): Promise<Actor> => {
    const user = await createUser({ label: role });
    const member = await addMember(organization, user, role);
    return { user, member, token: await tokenFor(user) };
  };
  return {
    organization,
    orgId: organization._id.toString(),
    owner: { user: owner, member: ownerMember, token: await tokenFor(owner) },
    admin: await staff(OrganizationMemberRole.ADMIN),
    recruiter: await staff(OrganizationMemberRole.RECRUITER),
    trainer: await staff(OrganizationMemberRole.TRAINER),
    member: await staff(OrganizationMemberRole.MEMBER),
  };
}

/** An INACTIVE member of the organization (left / deactivated), with a still-valid platform session. */
export async function inactiveStaff(organization: IOrganization, role: OrganizationMemberRole): Promise<Actor> {
  const user = await createUser({ label: `inactive-${role}` });
  const member = await addMember(organization, user, role, OrganizationMemberStatus.INACTIVE);
  return { user, member, token: await tokenFor(user) };
}

/**
 * Brings an individual user's interview-credit balance to exactly `target` through the real credit service (ledger
 * entries included), after the lazy FREE-plan initialization the start flow itself performs.
 */
export async function setCreditBalance(userId: string, target: number): Promise<void> {
  await userSubscriptionService.getSubscriptionDetails(userId);
  const current = await interviewCreditService.getBalance(userId);
  if (target > current) {
    await interviewCreditService.addCredits({ userId, amount: target - current, type: 'ADMIN_ADJUSTMENT', description: 'QA fixture top-up' });
  } else if (target < current) {
    await interviewCreditService.consumeCredits({ userId, amount: current - target, description: 'QA fixture drain' });
  }
}

export const sampleQuestions = [
  { questionText: 'What is a closure in JavaScript?', referenceAnswer: 'A function bundled with its lexical environment.' },
  { questionText: 'Explain the event loop.', referenceAnswer: 'It runs queued callbacks when the call stack is empty.' },
  { questionText: 'How does garbage collection work in V8?' },
];

/** A saved set written straight through the model (setup only, not under test). */
export async function seedQuestionSet(
  userId: Types.ObjectId | string,
  options: { organizationId?: Types.ObjectId | string; name?: string; questions?: Array<{ questionText: string; referenceAnswer?: string }> } = {}
) {
  return QuestionSet.create({
    userId,
    ...(options.organizationId ? { organizationId: options.organizationId } : {}),
    name: options.name ?? 'QA seeded set',
    questions: options.questions ?? sampleQuestions,
    source: 'manual',
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Hiring assessment chain for the coding assessment
// ---------------------------------------------------------------------------------------------------------------

export interface HiringChain {
  jobId: Types.ObjectId;
  applicationId: Types.ObjectId;
  candidateId: Types.ObjectId;
  interviewId: Types.ObjectId;
  invitationId: Types.ObjectId;
  /** The raw candidate token, exactly as the emailed link carries it. */
  token: string;
}

/** Competencies of the minimal rubric attached to every hiring chain. */
export const RUBRIC_COMPETENCIES = ['Problem Solving', 'Code Quality'];

export const rawToken = (): string => crypto.randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/**
 * A job + application + accepted assessment invitation + hiring-assessment interview for one candidate, as the
 * employer flow leaves them after the candidate accepted. `invitationStatus` lets tests build revoked/expired/active
 * (not yet accepted) variants.
 */
export async function hiringChain(
  organization: IOrganization,
  createdBy: IOrganizationMember,
  options: { invitationStatus?: EmployerInterviewInvitationStatus; expiresAt?: Date; jobId?: Types.ObjectId } = {}
): Promise<HiringChain> {
  const orgId = organization._id;
  const jobId =
    options.jobId ?? (await EmployerJob.create({ organizationId: orgId, title: 'QA Coding Role', createdByMembershipId: createdBy._id }))._id;
  const candidate = await createCandidate(organization, createdBy);
  const application = await EmployerJobApplication.create({
    organizationId: orgId,
    jobId,
    candidateId: candidate._id,
    status: EmployerJobApplicationStatus.INTERVIEW,
    appliedAt: new Date(),
    createdByMembershipId: createdBy._id,
  });
  const blueprintId = new Types.ObjectId();
  await EmployerInterviewBlueprint.collection.insertOne({
    _id: blueprintId,
    organizationId: orgId,
    applicationId: application._id,
    screeningId: new Types.ObjectId(),
    status: 'completed',
    blueprint: { title: 'QA blueprint', estimatedDurationMinutes: 30, metadata: { totalSections: 1, totalPlannedQuestions: 1 } },
    createdAt: new Date(),
  });
  const rubricId = new Types.ObjectId();
  const anchors = { score1: 'None', score2: 'Weak', score3: 'Adequate', score4: 'Good', score5: 'Excellent' };
  await EmployerInterviewCompetencyRubric.collection.insertOne({
    _id: rubricId,
    organizationId: orgId,
    applicationId: application._id,
    blueprintId,
    rubric: {
      competencies: RUBRIC_COMPETENCIES.map((competencyName) => ({ competencyName, evidenceSignals: [`Shows ${competencyName.toLowerCase()}`], scoringAnchors: anchors })),
    },
    createdAt: new Date(),
  });

  const token = rawToken();
  const invitationId = new Types.ObjectId();
  const accepted = (options.invitationStatus ?? EmployerInterviewInvitationStatus.ACCEPTED) === EmployerInterviewInvitationStatus.ACCEPTED;
  const interview = await Interview.create({
    organizationId: orgId,
    purpose: InterviewPurpose.HIRING_ASSESSMENT,
    employerApplicationId: application._id,
    employerInvitationId: invitationId,
    employerRubricId: rubricId,
    employerJobId: jobId,
    topic: 'QA Coding Role',
    difficulty: 'intermediate',
    experienceYears: 3,
    totalQuestions: 1,
    currentQuestion: 1,
    status: InterviewStatus.IN_PROGRESS,
    questions: [],
  });
  await EmployerInterviewInvitation.create({
    _id: invitationId,
    organizationId: orgId,
    applicationId: application._id,
    jobId,
    candidateId: candidate._id,
    blueprintId,
    rubricId,
    status: options.invitationStatus ?? EmployerInterviewInvitationStatus.ACCEPTED,
    tokenHash: hashToken(token),
    expiresAt: options.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    invitedEmail: candidate.email,
    createdByMembershipId: createdBy._id,
    sentAt: new Date(),
    ...(accepted ? { acceptedAt: new Date(), interviewId: interview._id } : {}),
  });
  return { jobId, applicationId: application._id, candidateId: candidate._id, interviewId: interview._id, invitationId, token };
}

export interface SeededTestCase {
  type: 'sample' | 'hidden';
  input: string;
  expectedOutput: string;
}

/** A coding question with test cases, written through the models (setup only). Status defaults to READY. */
export async function seedCodingQuestion(
  organization: IOrganization,
  createdBy: IOrganizationMember,
  jobId: Types.ObjectId,
  options: { status?: 'draft' | 'ready' | 'archived'; title?: string; testCases?: SeededTestCase[]; supportedLanguages?: string[]; timeLimitMs?: number; memoryLimitMb?: number } = {}
) {
  const question = await EmployerCodingQuestion.create({
    organizationId: organization._id,
    jobId,
    questionVersion: 'coding-question-v1',
    status: options.status ?? 'ready',
    createdByMembershipId: createdBy._id,
    title: options.title ?? 'Sum two numbers',
    description: 'Read two integers and print their sum.',
    difficulty: 'easy',
    supportedLanguages: options.supportedLanguages ?? ['javascript', 'python'],
    timeLimitMs: options.timeLimitMs ?? 2000,
    memoryLimitMb: options.memoryLimitMb ?? 128,
  });
  const testCases = options.testCases ?? DEFAULT_TEST_CASES;
  const created = [];
  for (let i = 0; i < testCases.length; i++) {
    created.push(
      await EmployerCodingTestCase.create({
        organizationId: organization._id,
        codingQuestionId: question._id,
        order: i,
        status: 'active',
        weight: 1,
        ...testCases[i],
      })
    );
  }
  return { question, testCases: created };
}

/** Distinctive strings so a leak of hidden data anywhere in a candidate response is detectable by a plain search. */
export const HIDDEN_INPUT = 'HIDDEN-INPUT-7f3a 1000000 2000000';
export const HIDDEN_OUTPUT = 'HIDDEN-EXPECTED-9c1e 3000000';
export const DEFAULT_TEST_CASES: SeededTestCase[] = [
  { type: 'sample', input: '1 2', expectedOutput: '3' },
  { type: 'hidden', input: HIDDEN_INPUT, expectedOutput: HIDDEN_OUTPUT },
];

// ---------------------------------------------------------------------------------------------------------------
// In-test document generators for the question file import (no binary fixtures checked in)
// ---------------------------------------------------------------------------------------------------------------

const escapePdfText = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/**
 * A minimal, valid, text-based single-page PDF with one text line per entry. `padBytes` adds a PDF comment after the
 * header; the default keeps the file above 4 KB (see QA-BL-075 for why a smaller valid PDF currently fails).
 */
export function pdfWithText(lines: string[], padBytes = 6000): Buffer {
  const content = lines.length
    ? `BT /F1 12 Tf 72 720 Td ${lines.map((l, i) => `${i ? '0 -16 Td ' : ''}(${escapePdfText(l)}) Tj`).join(' ')} ET`
    : '';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = `%PDF-1.4\n${padBytes > 0 ? `%${'Q'.repeat(padBytes)}\n` : ''}`;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A minimal, valid DOCX (OOXML zip) with one paragraph per entry. */
export async function docxWithParagraphs(paragraphs: string[]): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const JSZip = require('jszip');
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs
      .map((p) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(p)}</w:t></w:r></w:p>`)
      .join('')}</w:body></w:document>`
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

// ---------------------------------------------------------------------------------------------------------------
// Coding assessment: an in-progress session with submitted attempts (setup only) and a fake execution provider
// ---------------------------------------------------------------------------------------------------------------

/** An IN-PROGRESS coding session on the chain's interview with the given questions (as after the candidate opened it). */
export async function startedCodingSession(organization: IOrganization, chain: HiringChain, questionIds: Types.ObjectId[]) {
  return EmployerCodingAssessmentSession.create({
    organizationId: organization._id,
    applicationId: chain.applicationId,
    jobId: chain.jobId,
    interviewId: chain.interviewId,
    sessionVersion: 'coding-assessment-session-v1',
    status: 'in_progress',
    startedAt: new Date(),
    questionIds,
  });
}

/** A submitted (immutable) attempt, exactly as POST .../submit stores it. */
export async function submittedAttempt(
  organization: IOrganization,
  chain: HiringChain,
  session: { _id: Types.ObjectId },
  codingQuestionId: Types.ObjectId,
  options: { attemptNumber?: number; language?: string; sourceCode?: string; status?: EmployerCodingSubmissionStatus } = {}
) {
  return EmployerCodingSubmission.create({
    organizationId: organization._id,
    applicationId: chain.applicationId,
    interviewId: chain.interviewId,
    codingSessionId: session._id,
    codingQuestionId,
    language: options.language ?? 'python',
    sourceCode: options.sourceCode ?? 'a, b = map(int, input().split())\nprint(a + b)',
    submissionVersion: 'coding-submission-v1',
    status: options.status ?? 'submitted',
    attemptNumber: options.attemptNumber ?? 1,
    submittedAt: new Date(),
  });
}
