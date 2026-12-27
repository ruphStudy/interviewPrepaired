/**
 * QA Phase 5, workstream E6: role coverage and restricted permissions, full stack.
 *
 * Every organization role's navigation and key actions are compared with the permission matrix in
 * qa/catalog/roles.json (the expectations are computed from the catalog, never read from the UI), and 2-3 writes
 * each role does not hold are probed over the real API (403, database unchanged) — P0-09. Students and candidates
 * (participants, not members) get only their portal. A role-coverage test signs every one of the 12 account/role
 * scenarios of the QA inventory in through the real login form (GUEST browses public pages) and checks that each
 * lands on its correct home. In-journey recruiter/member restrictions are TC-E2E-EMP-003/004 (E4) and trainer/member
 * owner-action refusals TC-E2E-INST-008 (E5); the probes here are different writes.
 */
import type { Page } from '@playwright/test';
import { test, expect, signIn, QA_PASSWORD, type Account, type Api } from '../support/e2e';
import { loginViaUi, secondDevice } from '../support/auth';
import {
  COMPANY_COLLECTIONS,
  INSTITUTE_COLLECTIONS,
  actAs,
  activateStudent,
  addInvitedMember,
  can,
  companyWithData,
  expectOrganizationUnavailable,
  expectedNav,
  instituteWithData,
  oid,
  orgFingerprint,
  qaEmail,
  short,
  sidebarLabels,
  superAdmin,
  type OrgRole,
} from '../support/security';

/** A page's key action: the button that must exist exactly when the role holds `needs` (per roles.json). */
interface KeyAction {
  page: string;
  /** Permission needed to open the screen at all (otherwise the product shows its "No access" card). */
  view?: string;
  button: string;
  needs: string;
  /** A tab to open first. */
  tab?: string;
}

const COMPANY_ACTIONS: KeyAction[] = [
  { page: 'employer/jobs', button: 'New Job', needs: 'interviews:manage' },
  { page: 'employer/candidates', view: 'candidates:view', button: 'New Candidate', needs: 'interviews:manage' },
  { page: 'employer/recruiters', view: 'members:view', button: 'Invite Recruiter', needs: 'members:manage' },
  { page: 'employer/knowledge-base', view: 'question-sets:view', button: 'Create Knowledge Base', needs: 'question-sets:manage' },
  { page: 'employer/profile', button: 'Edit', needs: 'organization:update' },
  { page: 'members', view: 'members:view', button: 'Invitations', needs: 'members:manage' },
];
const INSTITUTE_ACTIONS: KeyAction[] = [
  // QA-BL-434 (QA-6C): student and assignment records need candidates:view (every holder also has interviews:view).
  { page: 'institute/students', view: 'candidates:view', button: 'Add Student', needs: 'organization:update' },
  { page: 'institute/batches', button: 'Add Batch', needs: 'organization:update' },
  { page: 'institute/templates', view: 'question-sets:view', button: 'Add Template', needs: 'question-sets:manage' },
  { page: 'institute/interview-assignments', view: 'candidates:view', button: 'Assign Interview', needs: 'interviews:manage' },
  { page: 'institute/trainers', view: 'members:view', button: 'Invite Trainer', needs: 'members:manage' },
  { page: 'institute/profile', button: 'Edit', needs: 'organization:update' },
  { page: 'members', view: 'members:view', button: 'Invitations', needs: 'members:manage' },
];

async function checkRole(page: Page, orgId: string, role: OrgRole, type: 'company' | 'institute', actions: KeyAction[]) {
  await page.goto(`/organizations/${orgId}/dashboard`);
  const { shown, hidden } = expectedNav(role, type);
  await expect.poll(async () => { const now = await sidebarLabels(page); return shown.filter((l) => now.includes(l)).length; }, { message: `${role}: nav` }).toBe(shown.length);
  const labels = await sidebarLabels(page);
  for (const l of shown) expect(labels, `${role} (${type}) must see "${l}"`).toContain(l);
  for (const l of hidden) expect(labels, `${role} (${type}) must not see "${l}"`).not.toContain(l);
  expect(labels).not.toContain('Admin');

  for (const a of actions) {
    await page.goto(`/organizations/${orgId}/${a.page}`);
    await expect(page.getByText('Loading organization...')).toHaveCount(0);
    if (a.view && !can(role, a.view)) {
      await expect(page.getByRole('heading', { name: 'No access' }), `${role} opens ${a.page}: no-access screen`).toBeVisible();
      await expect(page.getByRole('button', { name: a.button, exact: true })).toHaveCount(0);
      continue;
    }
    await expect(page.locator('h1').first()).toBeVisible();
    const button = page.getByRole('button', { name: a.button, exact: true });
    if (can(role, a.needs)) await expect(button.first(), `${role} on ${a.page}: "${a.button}" (${a.needs})`).toBeVisible();
    else {
      // Wait for the page's data first, so an absent control is not just a page still loading.
      await page.waitForLoadState('networkidle');
      await expect(button, `${role} on ${a.page}: "${a.button}" must be hidden (${a.needs})`).toHaveCount(0);
    }
  }
}

/** Each call is refused with 403 (or, where given, another refusal status the product uses for that call). */
async function expectForbidden(api: Api, token: string, calls: Array<['POST' | 'PUT' | 'DELETE' | 'GET', string, unknown?, number[]?]>) {
  for (const [method, path, data, refused = [403]] of calls) {
    const res = await api.call(method, path, { token, data: method === 'DELETE' || method === 'GET' ? undefined : data ?? {} });
    expect(refused, `${method} ${path} -> ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`).toContain(res.status);
  }
}

/** Archiving is owner-only and answers a non-owner "Organization not found" (404), like an unknown organization. */
const OWNER_ONLY_ARCHIVE = [403, 404];
/** The owner's membership is protected by a service invariant ("Organization owner membership cannot be modified", 400). */
const OWNER_PROTECTED = [400, 403];

test.describe('Roles and restricted permissions (E6)', () => {
  test('[TC-E2E-P0-09] Company roles: owner, admin, recruiter and member see exactly the navigation and key actions roles.json grants, and the API refuses writes they do not hold (403, DB unchanged)', async ({ page, api, db }) => {
    test.setTimeout(240_000);
    const C = await companyWithData(api, 'p009', { ownerName: 'Swati Bhandari', orgName: `Tidewater Logistics ${short()}`, jobTitle: 'Route Optimisation Engineer', candidate: ['Manoj', 'Tiwari'] });
    const admin = await addInvitedMember(api, C.owner, C.orgId, 'admin', 'Arvind Swamy');
    const recruiter = await addInvitedMember(api, C.owner, C.orgId, 'recruiter', 'Pallavi Joshi');
    const member = await addInvitedMember(api, C.owner, C.orgId, 'member', 'Sameer Khanna');
    const o = `/organizations/${C.orgId}`;
    const ownerMembership = await db.collection('organization_members').findOne({ organizationId: oid(C.orgId), role: 'owner' });
    const memberMembership = await db.collection('organization_members').findOne({ organizationId: oid(C.orgId), userId: oid(member.id) });
    const before = await orgFingerprint(db, C.orgId, [...COMPANY_COLLECTIONS, 'organization_knowledge_bases']);

    const roles: Array<[OrgRole, Account]> = [['owner', C.owner], ['admin', admin], ['recruiter', recruiter], ['member', member]];
    for (const [role, account] of roles) {
      await test.step(`${role}: navigation and key actions`, async () => {
        if (role === 'owner') await signIn(page, account.token, { activeOrganizationId: C.orgId });
        else await actAs(page, account.token, C.orgId);
        await checkRole(page, C.orgId, role, 'company', COMPANY_ACTIONS);
      });
    }

    const sa = await superAdmin(api);
    void sa;
    await test.step('forbidden writes per role', async () => {
      // Owner: everything in the organization matrix, but no platform (Super Admin) operations.
      await expectForbidden(api, C.owner.token, [
        ['POST', `/admin/organizations/${C.orgId}/suspend`],
        ['POST', `/admin/organizations/${C.orgId}/interview-credits/adjust`, { amount: 50, reason: 'Self-granted credits', idempotencyKey: `qa-e6-p009-${Date.now()}` }],
      ]);
      // Admin: the same permissions as the owner, but archiving and the owner's own membership are owner-only.
      await expectForbidden(api, admin.token, [
        ['DELETE', o, undefined, OWNER_ONLY_ARCHIVE],
        ['PUT', `${o}/members/${ownerMembership!._id}`, { role: 'member' }, OWNER_PROTECTED],
        ['DELETE', `${o}/members/${ownerMembership!._id}`, undefined, OWNER_PROTECTED],
      ]);
      // Recruiter: no question-sets:manage, organization:update or members:manage.
      expect(can('recruiter', 'question-sets:manage') || can('recruiter', 'organization:update') || can('recruiter', 'members:manage')).toBe(false);
      await expectForbidden(api, recruiter.token, [
        ['POST', `${o}/knowledge-bases`, { name: 'Recruiter playbook', description: 'Interview guides for logistics roles' }],
        ['PUT', o, { name: 'Renamed by recruiter' }],
        ['PUT', `${o}/members/${memberMembership!._id}`, { role: 'admin' }],
      ]);
      // Member: no members:view/manage, organization:update or question-sets:manage.
      expect(can('member', 'members:view') || can('member', 'organization:update') || can('member', 'question-sets:manage')).toBe(false);
      await expectForbidden(api, member.token, [
        ['POST', `${o}/invitations`, { email: qaEmail('p009x'), role: 'admin' }],
        ['PUT', `${o}/settings`, { timezone: 'Asia/Dubai' }],
        ['POST', `${o}/knowledge-bases`, { name: 'Member notes' }],
        ['GET', `${o}/members`],
      ]);
    });
    expect(await orgFingerprint(db, C.orgId, [...COMPANY_COLLECTIONS, 'organization_knowledge_bases']), 'no refused write changed anything').toBe(before);
    expect((await db.collection('organizations').findOne({ _id: oid(C.orgId) }))!.status).toBe('active');
    expect(await db.collection('organization_interview_credit_ledgers').countDocuments({ organizationId: oid(C.orgId) })).toBe(0);
  });

  test('[TC-E2E-ROLE-002] Institute roles: owner, admin, trainer and member see exactly the navigation and key actions roles.json grants, and the API refuses writes they do not hold (403, DB unchanged)', async ({ page, api, db }) => {
    test.setTimeout(240_000);
    const I = await instituteWithData(api, 'role002', {
      ownerName: 'Dr. Farida Shaikh',
      orgName: `Aurangabad Skill Institute ${short()}`,
      branch: 'CIDCO Campus',
      course: 'Diploma in Web Development',
      batch: 'Web Dev Weekend 2026',
      student: ['Rohan', 'Kale'],
      template: 'JavaScript Basics Mock',
    });
    const admin = await addInvitedMember(api, I.owner, I.orgId, 'admin', 'Imtiaz Patel');
    const trainer = await addInvitedMember(api, I.owner, I.orgId, 'trainer', 'Sunil Gaikwad');
    const member = await addInvitedMember(api, I.owner, I.orgId, 'member', 'Asha More');
    const o = `/organizations/${I.orgId}`;
    const ownerMembership = await db.collection('organization_members').findOne({ organizationId: oid(I.orgId), role: 'owner' });
    const before = await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS);

    for (const [role, account] of [['owner', I.owner], ['admin', admin], ['trainer', trainer], ['member', member]] as Array<[OrgRole, Account]>) {
      await test.step(`${role}: navigation and key actions`, async () => {
        if (role === 'owner') await signIn(page, account.token, { activeOrganizationId: I.orgId });
        else await actAs(page, account.token, I.orgId);
        await checkRole(page, I.orgId, role, 'institute', INSTITUTE_ACTIONS);
        // The trainer portal is only for a TRAINER membership.
        await page.goto(`${o}/trainer`);
        if (role === 'trainer') await expect(page.locator('h1.page-title')).toHaveText('Trainer Dashboard');
        else await expect(page.getByText(/available only to trainers|No access/).first()).toBeVisible();
      });
    }

    await test.step('forbidden writes per role', async () => {
      await expectForbidden(api, I.owner.token, [
        ['POST', `/admin/organizations/${I.orgId}/interview-credits/adjust`, { amount: 500, reason: 'Self-granted credits', idempotencyKey: `qa-e6-role002-${Date.now()}` }],
        ['GET', '/admin/organizations'],
      ]);
      await expectForbidden(api, admin.token, [
        ['DELETE', o, undefined, OWNER_ONLY_ARCHIVE],
        ['PUT', `${o}/members/${ownerMembership!._id}`, { role: 'trainer' }, OWNER_PROTECTED],
      ]);
      expect(can('trainer', 'organization:update') || can('trainer', 'members:manage')).toBe(false);
      await expectForbidden(api, trainer.token, [
        ['PUT', `${o}/institute-profile`, { description: 'Edited by a trainer' }],
        ['POST', `${o}/invitations`, { email: qaEmail('role002x'), role: 'trainer' }],
        ['DELETE', `${o}/batches/${I.batchId}`],
      ]);
      expect(can('member', 'question-sets:manage') || can('member', 'interviews:manage') || can('member', 'members:view')).toBe(false);
      await expectForbidden(api, member.token, [
        ['POST', `${o}/interview-templates`, { name: 'Member template', questionSetId: String((await db.collection('questionsets').findOne({ organizationId: oid(I.orgId) }))!._id) }],
        ['POST', `${o}/interview-assignments`, { templateId: I.templateId, studentIds: [I.studentId] }],
        ['POST', `${o}/interview-assignments/${I.assignmentId}/cancel`],
        ['GET', `${o}/trainers`],
      ]);
    });
    expect(await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS), 'no refused write changed anything').toBe(before);
  });

  test('[TC-E2E-ROLE-003] Participants: a STUDENT sees only the Student Portal and a CANDIDATE only the Candidate Portal; organization screens and APIs are refused', async ({ page, api, db }) => {
    const I = await instituteWithData(api, 'role003i', {
      ownerName: 'Dr. Vandana Rao',
      orgName: `Mangaluru Institute of Technology ${short()}`,
      branch: 'Hampankatta Centre',
      course: 'BCA',
      batch: 'BCA 2026',
      student: ['Nikhil', 'Shetty'],
      template: 'C Programming Viva',
    });
    // QA-6B (QA-BL-046/047): the candidate account exists and is verified BEFORE the employer creates the record, so the
    // record is visible without a claim (register-then-invite). The claim journey is TC-E2E-QA6B-LNK-001.
    const candidate = await api.registerVerified('role003cand', { name: 'Divya Prabhu' });
    const C = await companyWithData(api, 'role003c', { ownerName: 'Kiran Hegde', orgName: `Coastal Fintech ${short()}`, jobTitle: 'QA Automation Engineer', candidate: ['Divya', 'Prabhu'], candidateEmail: candidate.email });
    const studentToken = await activateStudent(api, I.studentEmail);
    const instBefore = await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS);
    const coBefore = await orgFingerprint(db, C.orgId, COMPANY_COLLECTIONS);
    const orgOnly = ['Organization Profile', 'Members', 'Institute Profile', 'Students', 'Employer Profile', 'Jobs', 'Candidates', 'Admin'];

    await signIn(page, studentToken);
    await page.goto('/dashboard');
    await expect.poll(async () => (await sidebarLabels(page)).includes('Student Dashboard')).toBe(true);
    let labels = await sidebarLabels(page);
    for (const l of ['Student Dashboard', 'My Assignments', 'My History', 'Readiness']) expect(labels).toContain(l);
    for (const l of [...orgOnly, 'Candidate Portal']) expect(labels, `student must not see ${l}`).not.toContain(l);
    await page.goto('/student/assignments');
    await expect(page.getByRole('row').filter({ hasText: I.templateName })).toBeVisible();
    await page.goto(`/organizations/${I.orgId}/institute/students`);
    await expectOrganizationUnavailable(page);
    await expectForbidden(api, studentToken, [
      ['GET', `/organizations/${I.orgId}/students`],
      ['POST', `/organizations/${I.orgId}/interview-assignments`, { templateId: I.templateId, studentIds: [I.studentId] }],
      ['POST', `/organizations/${I.orgId}/interview-assignments/${I.assignmentId}/start`],
      ['GET', '/admin/users'],
    ]);

    await actAs(page, candidate.token);
    await page.goto('/dashboard');
    await expect.poll(async () => (await sidebarLabels(page)).includes('Candidate Portal')).toBe(true);
    labels = await sidebarLabels(page);
    for (const l of [...orgOnly, 'Student Dashboard']) expect(labels, `candidate must not see ${l}`).not.toContain(l);
    await page.goto('/candidate-portal');
    await expect(page.locator('.card').filter({ has: page.getByRole('heading', { name: C.orgName }) })).toBeVisible();
    await page.goto(`/organizations/${C.orgId}/employer/candidates/${C.candidateId}`);
    await expectOrganizationUnavailable(page);
    await expectForbidden(api, candidate.token, [
      ['GET', `/organizations/${C.orgId}/candidates/${C.candidateId}`],
      ['POST', `/organizations/${C.orgId}/jobs`, { title: 'Planted by a candidate' }],
      ['PUT', `/organizations/${C.orgId}/candidates/${C.candidateId}`, { firstName: 'Self-edited' }],
    ]);
    expect(await orgFingerprint(db, I.orgId, INSTITUTE_COLLECTIONS)).toBe(instBefore);
    expect(await orgFingerprint(db, C.orgId, COMPANY_COLLECTIONS)).toBe(coBefore);
  });

  test('[TC-E2E-ROLE-001] Role coverage: all 12 account/role scenarios sign in through the login form against the real backend and land on their correct home (GUEST browses public pages)', async ({ page, api, db, browser, baseURL }) => {
    test.setTimeout(240_000);
    // QA-6B (QA-BL-046/047): candidate account first (register-then-invite), so the Candidate Portal entry appears.
    const tara = await api.registerVerified('role001cand', { name: 'Tara Mehta' });
    const C = await companyWithData(api, 'role001c', { ownerName: 'Neeraj Saxena', orgName: `Peakline Software ${short()}`, jobTitle: 'Site Reliability Engineer', candidate: ['Tara', 'Mehta'], candidateEmail: tara.email });
    const I = await instituteWithData(api, 'role001i', {
      ownerName: 'Dr. Usha Pillai',
      orgName: `Thrissur Polytechnic Academy ${short()}`,
      branch: 'Round South Campus',
      course: 'Diploma in Computer Engineering',
      batch: 'DCE 2026',
      student: ['Akhil', 'Menon'],
      template: 'Networking Basics Mock',
    });
    const sa = await superAdmin(api, 'Rekha Iyer (Platform Admin)');
    const individual = await api.registerVerified('role001ind', { name: 'Farhan Ali' });
    const cAdmin = await addInvitedMember(api, C.owner, C.orgId, 'admin', 'Company Admin');
    const recruiter = await addInvitedMember(api, C.owner, C.orgId, 'recruiter', 'Recruiter');
    const member = await addInvitedMember(api, C.owner, C.orgId, 'member', 'Member');
    const iAdmin = await addInvitedMember(api, I.owner, I.orgId, 'admin', 'Institute Admin');
    const trainer = await addInvitedMember(api, I.owner, I.orgId, 'trainer', 'Trainer');
    await activateStudent(api, I.studentEmail);

    type Scenario = { role: string; email: string; org?: string; must: string[]; mustNot: string[] };
    const company = ['Employer Profile', 'Jobs'];
    const institute = ['Institute Profile', 'Students'];
    const scenarios: Scenario[] = [
      { role: 'SUPER_ADMIN', email: sa.email, must: ['Admin'], mustNot: [...company, ...institute, 'Student Dashboard', 'Candidate Portal'] },
      { role: 'INDIVIDUAL_USER', email: individual.email, must: ['New Interview', 'History', 'Pricing'], mustNot: ['Admin', ...company, ...institute, 'Student Dashboard', 'Candidate Portal'] },
      { role: 'COMPANY_OWNER', email: C.owner.email, org: C.orgName, must: [...company, 'Members', 'Candidates'], mustNot: ['Admin', ...institute] },
      { role: 'COMPANY_ADMIN', email: cAdmin.email, org: C.orgName, must: [...company, 'Members', 'Candidates'], mustNot: ['Admin', ...institute] },
      { role: 'RECRUITER', email: recruiter.email, org: C.orgName, must: [...company, 'Candidates'], mustNot: ['Admin', ...institute] },
      { role: 'ORG_MEMBER', email: member.email, org: C.orgName, must: company, mustNot: ['Admin', 'Candidates', 'Members', ...institute] },
      { role: 'INSTITUTE_OWNER', email: I.owner.email, org: I.orgName, must: [...institute, 'Trainers', 'Members'], mustNot: ['Admin', ...company, 'Trainer Dashboard'] },
      { role: 'INSTITUTE_ADMIN', email: iAdmin.email, org: I.orgName, must: [...institute, 'Trainers', 'Members'], mustNot: ['Admin', ...company, 'Trainer Dashboard'] },
      { role: 'TRAINER', email: trainer.email, org: I.orgName, must: [...institute, 'Trainer Dashboard'], mustNot: ['Admin', ...company] },
      { role: 'STUDENT', email: I.studentEmail, must: ['Student Dashboard', 'My Assignments'], mustNot: ['Admin', ...company, ...institute, 'Candidate Portal'] },
      { role: 'CANDIDATE', email: C.candidateEmail, must: ['Candidate Portal'], mustNot: ['Admin', ...company, ...institute, 'Student Dashboard'] },
    ];
    const table: Array<{ role: string; result: string }> = [];

    for (const s of scenarios) {
      await test.step(`${s.role} signs in`, async () => {
        // Each person signs in on their own, fresh browser.
        const device = await secondDevice(browser, baseURL!);
        const page = device.page;
        const res = await loginViaUi(page, s.email, QA_PASSWORD);
        expect(res.status(), `${s.role} login`).toBe(200);
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(page.getByRole('heading', { level: 1, name: /^Welcome back, / })).toBeVisible();
        await expect.poll(async () => { const now = await sidebarLabels(page); return s.must.filter((l) => now.includes(l)).length; }, { message: `${s.role} nav` }).toBe(s.must.length);
        const labels = await sidebarLabels(page);
        for (const l of s.mustNot) expect(labels, `${s.role} must not see ${l}`).not.toContain(l);
        if (s.org) await expect(page.locator('button[aria-expanded]:visible').filter({ hasText: s.org })).toBeVisible();
        else await expect(page.locator('button[aria-expanded]:visible').filter({ hasText: 'Personal' })).toBeVisible();
        const user = await db.collection('users').findOne({ email: s.email.toLowerCase() });
        expect(user!.role).toBe(s.role === 'SUPER_ADMIN' ? 'admin' : 'user');
        table.push({ role: s.role, result: `signed in -> /dashboard, nav: ${s.must.join(', ')}${s.org ? `, active org: ${s.org}` : ''}` });
        if (s.role === 'SUPER_ADMIN') {
          // The Super Admin's home also opens the admin console.
          await page.getByRole('link', { name: 'Admin' }).click();
          await expect(page).toHaveURL(/\/admin$/);
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        }
        expect(device.blocked).toEqual([]);
        await device.context.close();
      });
    }
    await test.step('GUEST browses public pages', async () => {
      await page.goto('/dashboard');
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      for (const [path, heading] of [['/register', /create|sign up|register/i], ['/terms', /terms/i], ['/privacy', /privacy/i], ['/forgot-password', /forgot|reset/i]] as const) {
        await page.goto(path);
        await expect(page.getByRole('heading').filter({ hasText: heading }).first(), path).toBeVisible();
      }
      await page.goto('/admin');
      await expect(page).toHaveURL(/\/login$/);
      table.push({ role: 'GUEST', result: 'public pages load; protected routes redirect to /login' });
    });
    expect(table.map((r) => r.role).sort()).toEqual(
      ['SUPER_ADMIN', 'INDIVIDUAL_USER', 'COMPANY_OWNER', 'COMPANY_ADMIN', 'RECRUITER', 'CANDIDATE', 'INSTITUTE_OWNER', 'INSTITUTE_ADMIN', 'TRAINER', 'STUDENT', 'ORG_MEMBER', 'GUEST'].sort()
    );
    test.info().annotations.push({ type: 'role-coverage', description: JSON.stringify(table) });
  });
});
