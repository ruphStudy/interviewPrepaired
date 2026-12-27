/**
 * Hiring-assessment fixtures for QA Phase 2, group G (applications, invitations, the public candidate assessment).
 *
 * Builds REAL interview records through the product's own routes and services. Only the two upstream artifacts that
 * belong to other modules and need a file parser or several extra AI stages are written through their real models
 * with valid documents: the job's FINALIZED JD intelligence snapshot (17E) and the candidate's COMPLETED resume
 * analysis (18C). Everything from the application onwards — screening (AI), explainable score, gap analysis,
 * shortlist, interview blueprint (AI), competency rubric, invitation + email, the public token flow, question
 * materialization (AI), answers, completion, evaluation (AI), result, evidence matrix, follow-up plan (AI), report
 * (AI) and finalization — runs through the real HTTP routes.
 *
 * AI goes to a per-file instance of the local OpenAI mock (qa/mocks/openai-server.js). The replies below are
 * deterministic JSON shaped exactly as each prompt asks, keyed on a phrase unique to that prompt.
 */
import crypto from 'crypto';
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createCandidate, createOrganization, createUser, addMember, tokenFor, testEmail } from '../helpers/factories';
import { EmailSink, extractLinkToken } from '../helpers/emailSink';
import { IOrganization } from '../../../src/models/Organization.model';
import { IOrganizationMember } from '../../../src/models/OrganizationMember.model';
import { IEmployerCandidate } from '../../../src/models/EmployerCandidate.model';
import { IUser } from '../../../src/models/user.model';
import EmployerJob from '../../../src/models/EmployerJob.model';
import EmployerJobDescriptionSource from '../../../src/models/EmployerJobDescriptionSource.model';
import EmployerJobIntelligenceSnapshot, { IEmployerJobIntelligenceSnapshot } from '../../../src/models/EmployerJobIntelligenceSnapshot.model';
import EmployerCandidateResumeSource from '../../../src/models/EmployerCandidateResumeSource.model';
import EmployerCandidateResumeAnalysis from '../../../src/models/EmployerCandidateResumeAnalysis.model';
import { EmployerJobStatus } from '../../../src/constants/employerJob';
import { OrganizationMemberRole } from '../../../src/constants/organizationMember';
import { OrganizationType } from '../../../src/constants/organization';
import { EmployerJobDescriptionSourceType } from '../../../src/constants/employerJobDescription';
import { EmployerCandidateResumeSourceType } from '../../../src/constants/employerCandidateResume';
import { EmployerCandidateResumeAnalysisStatus } from '../../../src/constants/employerCandidateResumeAnalysis';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { startOpenAIMock } = require('../../../../qa/mocks/openai-server');

export interface MockCall {
  method: string;
  path: string;
  body: { messages?: Array<{ content: string }> } | null;
}
export interface OpenAIMock {
  baseURL: string;
  calls: MockCall[];
  addFixture(f: { match?: RegExp | string; content?: unknown; status?: number; error?: string; path?: string }): void;
  clearFixtures(): void;
  reset(): void;
  close(): Promise<void>;
}

/** JD competencies: weights sum to exactly 100, two are critical so coverage rules are exercised. */
export const COMPETENCIES = ['API Design', 'Data Modelling', 'Team Communication'] as const;
export const SKILLS = ['TypeScript', 'MongoDB', 'REST'] as const;

/** Prompt phrases that identify each AI stage (taken verbatim from the services' prompts). */
export const PROMPT = {
  screening: /expert technical recruiter comparing ONE candidate/,
  blueprint: /STRUCTURED INTERVIEW PLAN/,
  materialization: /FINAL, CANDIDATE-FACING questions/,
  evaluation: /interview evaluator scoring a CANDIDATE'S ANSWERS/,
  followUp: /drafting FOLLOW-UP interview questions/,
  report: /EMPLOYER-FACING interview report writer/,
};

export const SCREENING_REPLY = {
  overallScore: 78,
  recommendation: 'match',
  skillMatch: { score: 80, matchedSkills: ['TypeScript', 'REST'], missingSkills: [], partialSkills: ['MongoDB'] },
  competencyMatch: [
    { competencyName: 'API Design', score: 82, evidence: ['Designed public REST APIs'] },
    { competencyName: 'Data Modelling', score: 70, evidence: ['Owned document schemas'] },
    { competencyName: 'Team Communication', score: 75, evidence: ['Led design reviews'] },
  ],
  experienceMatch: { score: 80, summary: 'Five years of backend work' },
  educationMatch: { score: 70, summary: 'Relevant degree' },
  strengths: ['API design'],
  concerns: ['Limited schema migration evidence'],
  confidence: 0.8,
};

/** Two sections, three planned intents => three candidate questions. */
export const BLUEPRINT_REPLY = {
  title: 'QA Backend Interview Plan',
  estimatedDurationMinutes: 45,
  sections: [
    {
      title: 'API and data design',
      objective: 'Probe API and data modelling depth',
      durationMinutes: 30,
      category: 'technical',
      competencies: ['API Design', 'Data Modelling'],
      skills: ['TypeScript', 'MongoDB', 'REST'],
      questionPlan: [
        { intent: 'Explore how the candidate versions a public REST API', difficulty: 'medium', evidenceExpected: ['versioning'], followUpFocus: ['breaking changes'] },
        { intent: 'Explore how the candidate models one-to-many data in a document store', difficulty: 'hard', evidenceExpected: ['embedding vs referencing'], followUpFocus: ['indexes'] },
      ],
    },
    {
      title: 'Collaboration',
      objective: 'Probe communication in design reviews',
      durationMinutes: 15,
      category: 'behavioral',
      competencies: ['Team Communication'],
      skills: [],
      questionPlan: [{ intent: 'Explore a disagreement resolved in a design review', difficulty: 'easy', evidenceExpected: ['concrete example'], followUpFocus: ['outcome'] }],
    },
  ],
  focusAreas: ['Data modelling depth'],
  avoidAreas: [],
};

export const QUESTION_TEXTS = [
  'How would you version a public REST API without breaking existing clients?',
  'How would you model a one-to-many relationship in MongoDB, and when would you embed instead of reference?',
  'Tell me about a time you resolved a disagreement during a design review.',
];

export const MATERIALIZATION_REPLY = {
  questions: QUESTION_TEXTS.map((questionText, index) => ({
    index,
    questionText,
    difficulty: ['medium', 'hard', 'easy'][index],
    competencyNames: index < 2 ? [index === 0 ? 'API Design' : 'Data Modelling'] : ['Team Communication'],
    skillNames: index === 0 ? ['REST'] : index === 1 ? ['MongoDB'] : [],
    evaluationIntent: 'Reveal applied reasoning',
    evidenceExpected: ['specific example'],
    followUpFocus: ['trade-offs'],
  })),
};

/** Scores per question (1-5). Question 1 (Data Modelling) is weak, so the evidence matrix flags a follow-up. */
export const EVALUATION_SCORES = [5, 2, 4];
export const EVALUATION_REPLY = {
  evaluations: EVALUATION_SCORES.map((overallScore, index) => ({
    index,
    overallScore,
    competencyScores: [
      {
        competencyName: ['API Design', 'Data Modelling', 'Team Communication'][index],
        score: overallScore,
        evidence: ['Grounded in the answer'],
        missingEvidence: overallScore < 3 ? ['No indexing strategy described'] : [],
      },
    ],
    strengths: ['Clear structure'],
    concerns: overallScore < 3 ? ['Shallow on trade-offs'] : [],
    evidenceSummary: `Evidence summary for question ${index + 1}`,
  })),
};

export const FOLLOW_UP_REPLY = {
  competencies: COMPETENCIES.map((competencyName) => ({
    competencyName,
    questions: [
      { question: `Follow-up probe for ${competencyName}: walk me through a concrete trade-off you made.`, objective: 'Validate missing evidence', evidenceToValidate: ['trade-off'], difficulty: 'medium' },
    ],
  })),
};

export const REPORT_REPLY = {
  executiveSummary: 'QA executive summary: strong API design evidence, weaker data-modelling evidence.',
  competencySummaries: COMPETENCIES.map((competencyName) => ({ competencyName, summary: `Summary for ${competencyName}` })),
  demonstratedStrengths: ['API versioning'],
  evidenceGaps: ['Indexing strategy'],
  followUpPriorities: ['Data Modelling'],
  interviewerNotes: ['Probe schema migrations'],
};

/** Starts this file's own mock and points the backend's (lazily created) OpenAI client at it. Call in beforeAll. */
export async function startHiringAIMock(): Promise<{ mock: OpenAIMock; restore: () => Promise<void> }> {
  const mock: OpenAIMock = await startOpenAIMock({ port: 0 });
  const previous = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = mock.baseURL;
  installHappyFixtures(mock);
  return {
    mock,
    restore: async () => {
      process.env.OPENAI_BASE_URL = previous;
      await mock.close();
    },
  };
}

export function installHappyFixtures(mock: OpenAIMock): void {
  mock.addFixture({ match: PROMPT.screening, content: SCREENING_REPLY });
  mock.addFixture({ match: PROMPT.blueprint, content: BLUEPRINT_REPLY });
  mock.addFixture({ match: PROMPT.materialization, content: MATERIALIZATION_REPLY });
  mock.addFixture({ match: PROMPT.evaluation, content: EVALUATION_REPLY });
  mock.addFixture({ match: PROMPT.followUp, content: FOLLOW_UP_REPLY });
  mock.addFixture({ match: PROMPT.report, content: REPORT_REPLY });
}

/** Number of chat-completion calls whose prompt matches `stage`. */
export function aiCallsFor(mock: OpenAIMock, stage: RegExp): number {
  return mock.calls.filter((c) => c.path === '/v1/chat/completions' && (c.body?.messages ?? []).some((m) => stage.test(m.content))).length;
}

/** A finalized JD intelligence snapshot (17E) for the job, as JD finalization leaves it. */
export async function seedFinalizedJd(organization: IOrganization, jobId: Types.ObjectId, member: IOrganizationMember): Promise<Types.ObjectId> {
  const source = await EmployerJobDescriptionSource.create({
    organizationId: organization._id,
    jobId,
    rawText: 'QA job description: build and operate TypeScript REST APIs backed by MongoDB, and communicate designs clearly.',
    sourceType: EmployerJobDescriptionSourceType.PASTED,
    version: 1,
    isCurrent: true,
    createdByMembershipId: member._id,
  });
  const skill = (name: string, importance: string) => ({
    name,
    normalizedName: name.toLowerCase(),
    category: 'technical',
    requirement: 'mandatory',
    proficiency: 'advanced',
    importance,
    evidence: [],
    aliases: [],
    confidence: 0.9,
  });
  const competency = (name: string, importance: string, weight: number, skillNames: string[]) => ({
    name,
    description: `${name} competency`,
    category: 'technical',
    importance,
    weight,
    skillNames,
    evidence: [],
    interviewSignals: [],
    confidence: 0.9,
  });
  const snapshot = await EmployerJobIntelligenceSnapshot.create({
    organizationId: organization._id,
    jobId,
    jdSourceId: source._id,
    jdVersion: 1,
    analysisId: new Types.ObjectId(),
    skillsId: new Types.ObjectId(),
    competenciesId: new Types.ObjectId(),
    snapshot: {
      role: { jobTitle: 'QA Backend Engineer', summary: 'Backend role', experience: { minYears: 3 }, education: [], domainKnowledge: [] },
      skills: [skill('TypeScript', 'critical'), skill('MongoDB', 'high'), skill('REST', 'high')],
      competencies: [
        competency('API Design', 'critical', 40, ['TypeScript', 'REST']),
        competency('Data Modelling', 'critical', 35, ['MongoDB']),
        competency('Team Communication', 'medium', 25, []),
      ],
      metadata: { sourceVersion: 1, analysisConfidence: 0.9, skillCount: 3, competencyCount: 3, totalCompetencyWeight: 100 },
    },
    finalizedByMembershipId: member._id,
  } as unknown as Partial<IEmployerJobIntelligenceSnapshot>);
  return snapshot._id as Types.ObjectId;
}

/** A completed, structured resume analysis (18C) for the candidate's current resume version. */
export async function seedResumeAnalysis(organization: IOrganization, candidate: IEmployerCandidate, member: IOrganizationMember): Promise<void> {
  const source = await EmployerCandidateResumeSource.create({
    organizationId: organization._id,
    candidateId: candidate._id,
    version: 1,
    isCurrent: true,
    originalFileName: 'qa-resume.pdf',
    storedFileName: `qa-${crypto.randomBytes(6).toString('hex')}.pdf`,
    storageProvider: 'local',
    mimeType: 'application/pdf',
    fileSize: 1024,
    fileExtension: 'pdf',
    sourceType: EmployerCandidateResumeSourceType.UPLOAD,
    uploadedByMembershipId: member._id,
  });
  await EmployerCandidateResumeAnalysis.create({
    organizationId: organization._id,
    candidateId: candidate._id,
    resumeSourceId: source._id,
    resumeVersion: 1,
    status: EmployerCandidateResumeAnalysisStatus.COMPLETED,
    profile: {
      headline: 'Backend engineer',
      summary: 'Builds TypeScript services',
      totalExperienceYears: 5,
      experience: [{ company: 'QA Corp', title: 'Engineer', technologies: ['TypeScript', 'MongoDB'], responsibilities: ['APIs'], achievements: [] }],
      education: [],
      skills: ['TypeScript', 'REST'],
      toolsTechnologies: ['MongoDB'],
      certifications: [],
      projects: [],
      languages: [],
      confidence: { overall: 0.9, ambiguousSections: [] },
    },
    createdByMembershipId: member._id,
  });
}

export interface Employer {
  organization: IOrganization;
  owner: IUser;
  ownerMember: IOrganizationMember;
  ownerToken: string;
  base: string;
}

export async function createEmployer(name = 'QA Hiring Employer'): Promise<Employer> {
  const { organization, owner, ownerMember } = await createOrganization({ type: OrganizationType.COMPANY, name });
  return { organization, owner, ownerMember, ownerToken: await tokenFor(owner), base: `/api/v1/organizations/${organization._id}` };
}

/** A staff member of `employer` with `role`, plus their token. */
export async function staff(employer: Employer, role: OrganizationMemberRole): Promise<{ user: IUser; member: IOrganizationMember; token: string }> {
  const user = await createUser({ label: `staff-${role}` });
  const member = await addMember(employer.organization, user, role);
  return { user, member, token: await tokenFor(user) };
}

export async function createJob(employer: Employer, title = 'QA Backend Engineer', status: EmployerJobStatus = EmployerJobStatus.OPEN): Promise<Types.ObjectId> {
  const job = await EmployerJob.create({ organizationId: employer.organization._id, title, status, createdByMembershipId: employer.ownerMember._id });
  return job._id as Types.ObjectId;
}

export interface PreparedApplication {
  jobId: string;
  candidate: IEmployerCandidate;
  applicationId: string;
  appBase: string;
}

/** A job with a finalized JD, a candidate with an analyzed resume, and an APPLIED application created over HTTP. */
export async function preparedApplication(
  employer: Employer,
  options: { email?: string; jobTitle?: string; firstName?: string; token?: string; candidate?: PreparedApplication['candidate'] } = {}
): Promise<PreparedApplication> {
  const jobId = await createJob(employer, options.jobTitle);
  await seedFinalizedJd(employer.organization, jobId, employer.ownerMember);
  // Reuse an existing candidate record when given (an org holds one candidate per email).
  const candidate =
    options.candidate ?? (await createCandidate(employer.organization, employer.ownerMember, { email: options.email ?? testEmail('applicant'), firstName: options.firstName }));
  if (!options.candidate) await seedResumeAnalysis(employer.organization, candidate, employer.ownerMember);
  const res = await api()
    .post(`${employer.base}/applications`)
    .set(authHeader(options.token ?? employer.ownerToken))
    .send({ jobId: jobId.toString(), candidateId: candidate._id.toString(), source: 'referral', notes: 'QA referral' });
  if (res.status !== 201) throw new Error(`create application failed: ${res.status} ${JSON.stringify(res.body)}`);
  const applicationId = res.body.data.application.id as string;
  return { jobId: jobId.toString(), candidate, applicationId, appBase: `${employer.base}/applications/${applicationId}` };
}

async function expectOk(label: string, req: Promise<{ status: number; body: unknown }>, statuses: number[] = [200, 201]): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = (await req) as { status: number; body: Record<string, unknown> };
  if (!statuses.includes(res.status)) throw new Error(`${label} failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

/** Drives an APPLIED application through screening (AI), score, gaps, shortlist, blueprint (AI) and rubric over HTTP. */
export async function shortlistWithBlueprint(employer: Employer, app: PreparedApplication, token = employer.ownerToken): Promise<void> {
  const h = authHeader(token);
  await expectOk('status->screening', api().post(`${app.appBase}/status`).set(h).send({ status: 'screening' }));
  await expectOk('screening', api().post(`${app.appBase}/screening`).set(h).send({}));
  await expectOk('score', api().post(`${app.appBase}/screening/score`).set(h).send({}));
  await expectOk('gaps', api().post(`${app.appBase}/screening/gaps`).set(h).send({}));
  await expectOk('shortlist', api().post(`${app.appBase}/shortlist`).set(h).send({}));
  await expectOk('blueprint', api().post(`${app.appBase}/interview-blueprint`).set(h).send({}));
  await expectOk('rubric', api().post(`${app.appBase}/interview-blueprint/rubric`).set(h).send({}));
}

/** Creates the invitation over HTTP and returns the raw token from the captured email. */
export async function inviteCandidate(employer: Employer, app: PreparedApplication, mail: EmailSink, body: Record<string, unknown> = {}): Promise<string> {
  await expectOk('invite', api().post(`${app.appBase}/interview-invitation`).set(authHeader(employer.ownerToken)).send(body), [201]);
  return extractLinkToken(mail.latestTo(app.candidate.email as string), 'interview-invite');
}

export const pub = (token: string, suffix = '') => `/api/v1/public/employer-interview-invitations/${token}${suffix}`;

/** Accept, consent, create the session and materialize the questions with the candidate's token. */
export async function startAssessment(token: string): Promise<void> {
  await expectOk('accept', api().post(pub(token, '/accept')).send({}));
  await expectOk('consent', api().post(pub(token, '/consent')).send({}));
  await expectOk('session', api().post(pub(token, '/session')).send({}));
  await expectOk('questions', api().post(pub(token, '/session/questions')).send({}));
}

export const ANSWERS = [
  'I add a version segment to the path and keep the old version running until clients migrate, with deprecation headers.',
  'I would reference by id with an index on the parent key; I embed only when the child set is small and bounded.',
  'In a review we disagreed on pagination; I wrote a short comparison and we agreed on cursor pagination.',
];

export async function answerAll(token: string): Promise<void> {
  for (let i = 0; i < ANSWERS.length; i++) {
    await expectOk(`answer ${i}`, api().post(pub(token, '/session/answers')).send({ questionIndex: i, answerText: ANSWERS[i], duration: 30 + i }));
  }
}

/** Evaluate, result, evidence, follow-up plan and report — the employer side after the candidate submits. */
export async function buildReport(employer: Employer, app: PreparedApplication, token = employer.ownerToken): Promise<void> {
  const h = authHeader(token);
  await expectOk('evaluate', api().post(`${app.appBase}/interview-session/evaluate`).set(h).send({}));
  await expectOk('result', api().post(`${app.appBase}/interview-session/result`).set(h).send({}));
  await expectOk('evidence', api().post(`${app.appBase}/interview-session/evidence`).set(h).send({}));
  await expectOk('follow-up', api().post(`${app.appBase}/interview-session/follow-up-plan`).set(h).send({}));
  await expectOk('report', api().post(`${app.appBase}/interview-session/report`).set(h).send({}));
}

/** A shortlisted application with blueprint + rubric and an emailed invitation token. */
export async function invitedApplication(
  employer: Employer,
  mail: EmailSink,
  options: { email?: string; jobTitle?: string; firstName?: string; candidate?: PreparedApplication['candidate'] } = {}
): Promise<PreparedApplication & { token: string }> {
  const app = await preparedApplication(employer, options);
  await shortlistWithBlueprint(employer, app);
  const token = await inviteCandidate(employer, app, mail);
  return { ...app, token };
}
