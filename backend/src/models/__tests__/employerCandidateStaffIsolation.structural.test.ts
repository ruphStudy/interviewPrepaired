/**
 * PR-PEOPLE-2 §17 — Employer Candidate must never gain Employer staff
 * access. Structural/characterization tests (source-string assertions,
 * same convention as participantSafety.structural.test.ts from the
 * Institute foundation prompt) proving this is architecturally true, not
 * merely convention: `EmployerCandidate` is not, and cannot become, an
 * `OrganizationMember` — it has no `userId`/role/permission field at all,
 * and candidates never authenticate (no `protect` on their interview
 * flow). Category: CANDIDATE [9-10], CANDIDATE STAFF ISOLATION [17],
 * SECURITY [19], PRIVACY [48].
 */

import fs from 'fs';
import path from 'path';

function readSource(...segments: string[]): string {
  return fs.readFileSync(path.join(__dirname, '..', '..', ...segments), 'utf8');
}

describe('EmployerCandidate model has no account/membership surface at all', () => {
  const modelSource = readSource('models', 'EmployerCandidate.model.ts');

  it('has no userId field — a Candidate is never, and cannot become, an authenticated User account', () => {
    expect(modelSource).not.toMatch(/userId/);
  });

  it('has no role/permission field of any kind', () => {
    expect(modelSource).not.toMatch(/\brole\s*:/);
    expect(modelSource).not.toMatch(/OrganizationMemberRole/);
  });

  it('the ONLY OrganizationMember reference is `createdByMembershipId` (which staff member created this record) — never a field granting the CANDIDATE row itself any membership/identity', () => {
    const refs = [...modelSource.matchAll(/(\w+):\s*\{[^}]*ref:\s*['"]OrganizationMember['"][^}]*\}/g)];
    expect(refs).toHaveLength(1);
    expect(refs[0][1]).toBe('createdByMembershipId');
  });
});

describe('EmployerCandidateService never creates/touches an OrganizationMember row', () => {
  const serviceSource = readSource('services', 'EmployerCandidateService.ts');

  it('does not import the OrganizationMember model at all (only ever writes createdByMembershipId as a plain ObjectId, never queries/creates a membership)', () => {
    expect(serviceSource).not.toMatch(/import\s+OrganizationMember\b/);
  });

  it('createCandidate never accepts a role/permission field from the request', () => {
    // CandidateFields interface — enumerated explicitly, no role/permission key.
    expect(serviceSource).not.toMatch(/interface CandidateFields[\s\S]{0,600}\brole\s*:/);
  });
});

describe('The Candidate-facing interview flow (PublicEmployerInterviewInvitationService) never authenticates as staff', () => {
  const controllerSource = readSource('services', 'PublicEmployerInterviewInvitationService.ts');

  it('has no `protect`/organization-RBAC import — a candidate never holds a staff JWT or organization membership context', () => {
    expect(controllerSource).not.toMatch(/from '\.\.\/middleware\/auth'/);
    expect(controllerSource).not.toMatch(/from '\.\.\/middleware\/organizationAccess'/);
  });
});

describe('The public interview-invitation ROUTES require no protect/RBAC middleware (token possession is the only credential)', () => {
  const routesSource = readSource('routes', 'publicEmployerInterviewInvitation.routes.ts');

  it('never imports the protect/requireOrganizationPermission middleware used by every staff route', () => {
    expect(routesSource).not.toMatch(/requireOrganizationPermission/);
    expect(routesSource).not.toMatch(/\bprotect\b/);
  });
});

describe('EmployerPeopleImportService never grants a CANDIDATE row org membership/staff permissions', () => {
  const importServiceSource = readSource('services', 'EmployerPeopleImportService.ts');

  it('CANDIDATE rows only ever call employerCandidateService.createCandidate — never organizationMemberService/organizationInvitationService', () => {
    // Isolate the CANDIDATE dispatch branch (the `else` of the RECRUITER check) and assert it only calls createCandidate.
    const branchMatch = importServiceSource.match(/if \(row\.userType === EmployerPeopleImportUserType\.RECRUITER\) \{[\s\S]*?\} else \{([\s\S]*?)\n {6}\}/);
    expect(branchMatch).not.toBeNull();
    const candidateBranch = branchMatch![1];
    expect(candidateBranch).toMatch(/employerCandidateService\.createCandidate/);
    expect(candidateBranch).not.toMatch(/organizationMemberService|organizationInvitationService|OrganizationMember\.create/);
  });
});
