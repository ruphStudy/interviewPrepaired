/**
 * WS6 (QA-3) helpers: institute sessions with the real role matrix, request
 * capture, network-settle waiting, label-to-field lookup and realistic
 * institute / trainer / student-portal fixtures typed with the app's own types.
 */
import { afterEach, beforeEach, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import type { OrganizationDetail, OrganizationMemberRole } from '../../api/organizationApi';
import type {
  InstituteBatch,
  InstituteBranch,
  InstituteCourse,
  InstituteInterviewTemplate,
  InstituteStudent,
  OrgQuestionSetSummary,
  Pagination,
  StudentInterviewAssignment,
  Trainer,
  TrainerInvitation,
} from '../../api/instituteApi';
import type { InterviewReport } from '../../api/interviewApi';
import { INSTITUTE, USERS, makeOrganization, server, signedInSession, type TestUser } from '../../test/fakeBackend';

export const INST = INSTITUTE.id;
export const instPath = (suffix: string, id = INST) => `/organizations/${id}${suffix}`;
export const TS = '2026-11-20T09:30:00.000Z';

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export type InstituteRole = Extract<OrganizationMemberRole, 'owner' | 'admin' | 'trainer' | 'member'>;

const USER_FOR: Record<InstituteRole, TestUser> = {
  owner: USERS.instituteOwner,
  admin: USERS.instituteOwner,
  trainer: USERS.trainer,
  member: USERS.member,
};

/** Signs in as a member of the Sunrise institute with `role` (real permission matrix). */
export function instituteSession(role: InstituteRole, opts: { organization?: OrganizationDetail; user?: TestUser } = {}) {
  return signedInSession({
    user: opts.user ?? USER_FOR[role],
    memberships: [{ organization: opts.organization ?? INSTITUTE, role, membershipId: `mem-${role}` }],
  });
}

export const ARCHIVED_INSTITUTE = makeOrganization('institute', { status: 'archived' as OrganizationDetail['status'] });

// ---------------------------------------------------------------------------
// Request capture and settling
// ---------------------------------------------------------------------------

export interface Captured {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

/** Records requests; call `record(request)` inside an MSW resolver. */
export function recorder() {
  const calls: Captured[] = [];
  const record = async (request: Request) => {
    const url = new URL(request.url);
    let body: unknown = undefined;
    const type = request.headers.get('content-type') || '';
    if (request.method !== 'GET' && request.method !== 'DELETE') {
      if (type.includes('multipart/form-data')) body = await request.clone().formData();
      else {
        const text = await request.clone().text();
        body = text ? JSON.parse(text) : undefined;
      }
    }
    const entry: Captured = {
      method: request.method,
      path: url.pathname.replace('/api/v1', ''),
      query: Object.fromEntries(url.searchParams.entries()),
      body,
    };
    calls.push(entry);
    return entry;
  };
  const find = (method: string, path: string | RegExp) =>
    calls.filter((c) => c.method === method && (typeof path === 'string' ? c.path === path : path.test(c.path)));
  return { calls, record, find };
}

let inflight = 0;
const onStart = () => {
  inflight += 1;
};
const onEnd = () => {
  inflight = Math.max(0, inflight - 1);
};

/** Install in a test file (top level) so `settle()` can track in-flight requests. */
export function trackNetwork() {
  beforeEach(() => {
    inflight = 0;
    server.events.on('request:start', onStart);
    server.events.on('request:end', onEnd);
  });
  afterEach(() => {
    server.events.removeListener('request:start', onStart);
    server.events.removeListener('request:end', onEnd);
  });
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until no request is in flight for several consecutive checks. The
 * organization context and the page both activate the organization on mount,
 * so a page legitimately loads its data twice; assertions run after that.
 */
export async function settle() {
  // ~100 ms of quiet: under parallel load React can take tens of ms between
  // one response and the effect that fires the next request.
  let quiet = 0;
  for (let i = 0; i < 600 && quiet < 10; i += 1) {
    await tick(10);
    quiet = inflight === 0 ? quiet + 1 : 0;
  }
  await waitFor(() => expect(inflight).toBe(0));
}

// ---------------------------------------------------------------------------
// DOM lookup
// ---------------------------------------------------------------------------

/** The page's own <main> (AppShell also renders one around it). */
export function page() {
  const mains = screen.getAllByRole('main');
  return within(mains[mains.length - 1]);
}

/**
 * The input/select/textarea that belongs to a visual label (these forms use
 * sibling <label class="label"> elements without htmlFor).
 */
export function field<T extends HTMLElement = HTMLInputElement>(label: string | RegExp, root: HTMLElement = document.body): T {
  const matches = (text: string) => (typeof label === 'string' ? text.trim() === label : label.test(text.trim()));
  const labels = Array.from(root.querySelectorAll('label')).filter((l) => matches(l.textContent || ''));
  if (labels.length !== 1) throw new Error(`Expected one label ${String(label)}, found ${labels.length}`);
  let node: HTMLElement | null = labels[0].parentElement;
  while (node) {
    const control = node.querySelector('input, select, textarea');
    if (control) return control as T;
    node = node.parentElement;
  }
  throw new Error(`No control for label ${String(label)}`);
}

export const pagination = (total: number, page = 1, limit = 20): Pagination => ({
  page,
  limit,
  total,
  pages: Math.max(1, Math.ceil(total / limit)),
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export const makeBranch = (o: Partial<InstituteBranch> = {}): InstituteBranch => ({
  id: 'br-1',
  organizationId: INST,
  name: 'Pune Campus',
  code: 'PUN',
  city: 'Pune',
  state: 'Maharashtra',
  contactEmail: 'pune@sunrise.qa.example.com',
  status: 'active',
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeCourse = (o: Partial<InstituteCourse> = {}): InstituteCourse => ({
  id: 'co-1',
  organizationId: INST,
  name: 'Full Stack Development',
  code: 'FSD',
  durationMonths: 6,
  status: 'active',
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeBatch = (o: Partial<InstituteBatch> = {}): InstituteBatch => ({
  id: 'ba-1',
  organizationId: INST,
  courseId: 'co-1',
  name: 'FSD Jan 2027',
  code: 'FSD-J27',
  academicYear: '2026-27',
  capacity: 40,
  status: 'active',
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeStudent = (o: Partial<InstituteStudent> = {}): InstituteStudent => ({
  id: 'st-1',
  organizationId: INST,
  accountLinked: false,
  firstName: 'Asha',
  lastName: 'Student',
  email: 'asha.student@sunrise.qa.example.com',
  enrollmentNumber: 'ENR-001',
  graduationYear: 2027,
  status: 'active',
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeTrainer = (o: Partial<Trainer> = {}): Trainer => ({
  membershipId: 'mem-tr-1',
  organizationId: INST,
  user: { id: 'u-trainer', name: 'Tara Trainer', email: 'trainer@sunrise.qa.example.com' },
  status: 'active',
  joinedAt: TS,
  profile: {
    employeeCode: 'EMP-7',
    designation: 'Senior Trainer',
    department: 'Engineering',
    specialization: ['React', 'System Design'],
    bio: 'Ten years of frontend training.',
    status: 'active',
    updatedAt: TS,
  },
  ...o,
});

export const makeInvitation = (o: Partial<TrainerInvitation> = {}): TrainerInvitation => ({
  id: 'inv-1',
  organizationId: INST,
  email: 'new.trainer@sunrise.qa.example.com',
  status: 'pending',
  expiresAt: '2026-12-30T00:00:00.000Z',
  createdAt: TS,
  ...o,
});

export const makeQuestionSet = (o: Partial<OrgQuestionSetSummary> = {}): OrgQuestionSetSummary => ({
  id: 'qs-1',
  name: 'JavaScript Basics',
  source: 'manual',
  totalQuestions: 8,
  questionsWithAnswers: 5,
  questionsWithoutAnswers: 3,
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeTemplate = (o: Partial<InstituteInterviewTemplate> = {}): InstituteInterviewTemplate => ({
  id: 'tp-1',
  organizationId: INST,
  name: 'Frontend Mock Round',
  description: 'Thirty minute React round',
  questionSetId: 'qs-1',
  questionSet: { id: 'qs-1', name: 'JavaScript Basics', questionCount: 8 },
  interviewConfig: { difficulty: 'intermediate', language: 'en-IN', questionLimit: 5 },
  status: 'active',
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeAssignment = (o: Partial<StudentInterviewAssignment> = {}): StudentInterviewAssignment => ({
  assignmentId: 'as-1',
  organizationId: INST,
  studentId: 'st-1',
  templateId: 'tp-1',
  assignedByMembershipId: 'mem-owner',
  status: 'assigned',
  createdAt: TS,
  updatedAt: TS,
  ...o,
});

export const makeReport = (o: Partial<InterviewReport> = {}): InterviewReport => ({
  interview: {
    id: 'iv-9',
    topic: 'Frontend Mock Round',
    difficulty: 'intermediate',
    experienceYears: 0,
    status: 'completed',
    createdAt: TS,
    completedAt: '2026-11-21T10:00:00.000Z',
    totalQuestions: 5,
    answeredQuestions: 4,
  },
  questions: [
    {
      questionText: 'Explain the virtual DOM.',
      answerText: 'A lightweight copy of the DOM.',
      evaluation: {
        overallScore: 7.5,
        strengths: [],
        weaknesses: [],
        suggestions: [],
        missingPoints: [],
        dimensions: [{ name: 'clarity', label: 'Clarity', score: 8, description: 'Clear' }],
      },
    },
    { questionText: 'What is a closure?' },
  ],
  finalReport: {
    overallScore: 7.2,
    summary: 'Solid fundamentals with room to deepen state management.',
    recommendations: [],
    strengthsOverview: ['Clear explanations'],
    weaknessesOverview: ['Shallow on hooks'],
    nextSteps: ['Practice useReducer'],
    generatedAt: TS,
  },
  statistics: { averageScore: 6.84, completionRate: 80, totalDuration: 1500, strengthsCount: 1, weaknessesCount: 1 },
  aiCost: null,
  ...o,
});
