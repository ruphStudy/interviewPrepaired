/**
 * QA Phase 5, workstream E6: connected page-health smoke (P0-12), full stack, desktop only, one pass.
 *
 * For every role, the routes the frontend inventory (qa/catalog/frontend-inventory.json) assigns to it are opened
 * against the real backend with realistic data behind them. A page fails the smoke on any console error, uncaught
 * page error, failed request, 5xx response, or 4xx response the page did not intend (QA-4 covers visuals). Routes
 * the permission matrix denies a role are skipped here (they are P0-09's "No access" checks), and routes needing an
 * id the fixtures do not have (an interview, a receipt, a token) are left to the journeys that create them.
 */
import { test, expect, signIn } from '../support/e2e';
import {
  actAs,
  activateStudent,
  addInvitedMember,
  can,
  companyWithData,
  healthMonitor,
  instituteWithData,
  oid,
  short,
  superAdmin,
  type OrgRole,
} from '../support/security';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const INVENTORY: { routes: Array<{ path: string; roles: string[]; guard: string }> } = require('../../../catalog/frontend-inventory.json');

/** Permission each organization page needs to be opened (the rest need only membership), per roles.json. */
const ROUTE_NEEDS: Array<[RegExp, string | 'trainer-role']> = [
  [/\/members$/, 'members:view'],
  [/\/employer\/candidates/, 'candidates:view'],
  [/\/employer\/applications\//, 'candidates:view'],
  [/\/employer\/recruiters$/, 'members:view'],
  [/\/employer\/talent-skills$/, 'candidates:view'],
  [/\/employer\/talent-intelligence$/, 'analytics:view'],
  [/\/employer\/knowledge-base/, 'question-sets:view'],
  [/\/employer\/jobs\/new$/, 'interviews:manage'],
  [/\/employer\/candidates\/new$/, 'interviews:manage'],
  [/\/institute\/trainers/, 'members:view'],
  [/\/institute\/templates$/, 'question-sets:view'],
  // QA-BL-434 (QA-6C): student and assignment records need candidates:view.
  [/\/institute\/students/, 'candidates:view'],
  [/\/institute\/interview-assignments$/, 'candidates:view'],
  [/\/institute\/readiness$/, 'analytics:view'],
  [/\/trainer(\/|$)/, 'trainer-role'],
];

function allowedFor(role: OrgRole, path: string): boolean {
  for (const [re, needs] of ROUTE_NEEDS) if (re.test(path)) return needs === 'trainer-role' ? role === 'trainer' : can(role, needs);
  return true;
}

function routesFor(roleCode: string, ids: Record<string, string>, orgRole?: OrgRole): string[] {
  const out: string[] = [];
  for (const r of INVENTORY.routes) {
    if (!r.roles.includes(roleCode) || r.path === '*' || r.path === '/') continue;
    let path = r.path;
    let missing = false;
    path = path.replace(/:([A-Za-z]+)/g, (_m, name: string) => {
      if (ids[name]) return ids[name];
      missing = true;
      return _m;
    });
    if (missing) continue;
    if (orgRole && !allowedFor(orgRole, r.path)) continue;
    out.push(path);
  }
  return out;
}

test.describe('Connected page-health smoke (E6)', () => {
  test('[TC-E2E-P0-12] Every role\'s main pages load against the real backend with no console errors, page errors, failed requests or unintended HTTP errors', async ({ page, api, db }) => {
    test.setTimeout(420_000);
    const C = await companyWithData(api, 'p012c', { ownerName: 'Vivek Chauhan', orgName: `Northstar Robotics ${short()}`, jobTitle: 'Embedded Firmware Engineer', candidate: ['Ishita', 'Bose'] });
    const I = await instituteWithData(api, 'p012i', {
      ownerName: 'Dr. Sangeeta Mishra',
      orgName: `Lucknow Institute of Management ${short()}`,
      branch: 'Gomti Nagar Campus',
      course: 'MBA Marketing',
      batch: 'MBA-MKT 2026',
      student: ['Ayush', 'Srivastava'],
      template: 'Marketing Case Interview',
    });
    const sa = await superAdmin(api, 'Gopal Krishnan (Platform Admin)');
    const individual = await api.registerVerified('p012ind', { name: 'Neha Saini' });
    const cAdmin = await addInvitedMember(api, C.owner, C.orgId, 'admin', 'Company Admin');
    const recruiter = await addInvitedMember(api, C.owner, C.orgId, 'recruiter', 'Recruiter');
    const cMember = await addInvitedMember(api, C.owner, C.orgId, 'member', 'Company Member');
    const iAdmin = await addInvitedMember(api, I.owner, I.orgId, 'admin', 'Institute Admin');
    const trainer = await addInvitedMember(api, I.owner, I.orgId, 'trainer', 'Trainer');
    const iMember = await addInvitedMember(api, I.owner, I.orgId, 'member', 'Institute Member');
    const trainerMember = await db.collection('organization_members').findOne({ organizationId: oid(I.orgId), userId: oid(trainer.id) });
    await api.call('POST', `/organizations/${I.orgId}/trainers/${trainerMember!._id}/assignments`, { token: I.owner.token, data: { batchId: I.batchId }, expected: [200, 201] });
    const studentToken = await activateStudent(api, I.studentEmail);
    const candidate = await api.registerVerified('p012cand', { email: C.candidateEmail, name: 'Ishita Bose' });

    const companyIds = { organizationId: C.orgId, jobId: C.jobId, candidateId: C.candidateId, applicationId: C.applicationId };
    const instituteIds = { organizationId: I.orgId, studentId: I.studentId, batchId: I.batchId, membershipId: String(trainerMember!._id) };
    type Run = { role: string; token: string; org?: string; routes: string[]; allow?: Array<{ status: number; url: RegExp }> };
    const personal = routesFor('INDIVIDUAL_USER', {});
    const org = (roleCode: string, ids: Record<string, string>, r: OrgRole) => routesFor(roleCode, ids, r);
    const runs: Run[] = [
      { role: 'SUPER_ADMIN', token: sa.token, routes: ['/dashboard', ...routesFor('SUPER_ADMIN', {})] },
      { role: 'INDIVIDUAL_USER', token: individual.token, routes: personal },
      { role: 'COMPANY_OWNER', token: C.owner.token, org: C.orgId, routes: ['/dashboard', ...org('COMPANY_OWNER', companyIds, 'owner').filter((p) => !p.includes('/institute/') && !p.includes('/trainer'))] },
      { role: 'COMPANY_ADMIN', token: cAdmin.token, org: C.orgId, routes: org('COMPANY_ADMIN', companyIds, 'admin').filter((p) => p.includes('/employer/')) },
      { role: 'RECRUITER', token: recruiter.token, org: C.orgId, routes: ['/dashboard', ...org('RECRUITER', companyIds, 'recruiter').filter((p) => !p.includes('/institute/'))] },
      { role: 'ORG_MEMBER', token: cMember.token, org: C.orgId, routes: org('ORG_MEMBER', companyIds, 'member').filter((p) => !p.includes('/institute/')) },
      { role: 'INSTITUTE_OWNER', token: I.owner.token, org: I.orgId, routes: ['/dashboard', ...org('INSTITUTE_OWNER', instituteIds, 'owner').filter((p) => !p.includes('/employer/'))] },
      { role: 'INSTITUTE_ADMIN', token: iAdmin.token, org: I.orgId, routes: org('INSTITUTE_ADMIN', instituteIds, 'admin').filter((p) => p.includes('/institute/')) },
      { role: 'TRAINER', token: trainer.token, org: I.orgId, routes: ['/dashboard', ...org('TRAINER', instituteIds, 'trainer').filter((p) => !p.includes('/employer/'))] },
      { role: 'ORG_MEMBER (institute)', token: iMember.token, org: I.orgId, routes: org('ORG_MEMBER', instituteIds, 'member').filter((p) => p.includes('/institute/')) },
      {
        role: 'STUDENT',
        token: studentToken,
        // QA-BL-351 fixed (QA-5B): activation through the set-up link verifies the email, so the app shell's
        // candidate-portal probe is no longer refused with 403 EMAIL_NOT_VERIFIED; no allowance is needed.
        routes: ['/dashboard', ...routesFor('STUDENT', { assignmentId: I.assignmentId }).filter((p) => !p.endsWith('/result'))],
      },
      { role: 'CANDIDATE', token: candidate.token, routes: ['/dashboard', ...routesFor('CANDIDATE', {})] },
    ];

    const health = healthMonitor(page);
    const visited: string[] = [];
    await signIn(page, runs[0].token);
    await page.goto('/login'); // establishes the origin for storage swaps
    for (const run of runs) {
      expect(run.routes.length, `${run.role} has routes`).toBeGreaterThan(0);
      await actAs(page, run.token, run.org);
      for (const path of run.routes) {
        health.at(`${run.role} ${path}`, run.allow);
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        await expect(page.getByText('Loading organization...')).toHaveCount(0);
        await expect(page.locator('#root')).not.toBeEmpty();
        visited.push(`${run.role} ${path}`);
      }
    }
    // GUEST: public pages without a session.
    await page.evaluate(() => localStorage.clear());
    for (const path of routesFor('GUEST', {})) {
      health.at(`GUEST ${path}`);
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      visited.push(`GUEST ${path}`);
    }
    test.info().annotations.push({ type: 'pages-visited', description: `${visited.length}: ${visited.join(' | ')}` });
    expect(health.problems, `page health problems on ${visited.length} pages`).toEqual([]);
  });
});

