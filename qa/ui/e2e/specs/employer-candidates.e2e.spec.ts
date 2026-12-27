/**
 * QA Phase 5, workstream E4: candidates, full stack.
 *
 * A recruiter creates and edits a candidate, uploads a DOCX résumé and then a PDF as version 2 through the real
 * file input (multipart, QA-BL-160), downloads both versions (real bytes), and analyses the current one. The
 * owner imports people from a CSV through the real file input: preview, then commit, with an invalid row and an
 * in-file duplicate. Saved candidates, résumé records, stored files, invitations and emails are checked.
 */
import fs from 'fs';
import path from 'path';
import { test, expect, signIn, qaEmail, mailbox } from '../support/e2e';
import {
  RESUME_LINES,
  addInvitedMember,
  candidateByEmail,
  clickAndWait,
  companyOwner,
  docxWithParagraphs,
  membership,
  oid,
  pdfWithText,
} from '../support/employer';

test.describe('Candidates (E4)', () => {
  test('[TC-E2E-EMP-020] Recruiter creates and edits a candidate, uploads DOCX then PDF résumés through the file input, downloads both versions and analyses the current one', async ({ page, api, db, stack }) => {
    const { owner, orgId } = await companyOwner(api, 'emp020owner', 'Leela Thomas', `Harbor Health ${Date.now().toString(36)}`);
    const recruiter = await addInvitedMember(api, owner, orgId, 'recruiter', 'Manav Arora');
    const recruiterMember = await membership(db, orgId, recruiter.id);
    const base = `/organizations/${orgId}`;
    const email = qaEmail('emp020cand');
    await signIn(page, recruiter.token, { activeOrganizationId: orgId });

    // Create.
    await page.goto(`${base}/employer/candidates`);
    await page.getByRole('button', { name: /Add Candidate|New Candidate/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`${base}/employer/candidates/new$`));
    await page.getByLabel('First Name').fill('Diya');
    await page.getByLabel('Last Name').fill('Raghavan');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Phone (optional)').fill('+91 99887 66554');
    await page.getByLabel('Current Company (optional)').fill('Initech Health');
    await page.getByLabel('Current Title (optional)').fill('Backend Developer');
    await page.getByLabel('Location (optional)').fill('Chennai');
    await page.getByLabel('Total Experience (years)').fill('4');
    const created = await clickAndWait(page, 'Create Candidate', `${base}/candidates`, 'POST', 201);
    const candidateId = String((await created.json()).data.candidate.id);
    await expect(page).toHaveURL(new RegExp(`/employer/candidates/${candidateId}$`));
    const saved = await candidateByEmail(db, orgId, email);
    expect(saved).toMatchObject({ firstName: 'Diya', lastName: 'Raghavan', phone: '+91 99887 66554', currentCompany: 'Initech Health', currentTitle: 'Backend Developer', location: 'Chennai', totalExperienceYears: 4, status: 'active' });
    expect(String(saved!.createdByMembershipId)).toBe(String(recruiterMember!._id));

    // Edit.
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.locator('#candidate-detail-current-title').fill('Senior Backend Developer');
    await page.locator('#candidate-detail-headline').fill('Healthcare APIs, FHIR, TypeScript');
    await page.locator('#candidate-detail-tags-text').fill('fhir, typescript');
    await clickAndWait(page, 'Save Changes', `${base}/candidates/${candidateId}`, 'PUT', 200);
    await expect(page.getByText('Senior Backend Developer').first()).toBeVisible();
    const edited = await db.collection('employer_candidates').findOne({ _id: oid(candidateId) });
    expect(edited).toMatchObject({ currentTitle: 'Senior Backend Developer', headline: 'Healthcare APIs, FHIR, TypeScript', tags: ['fhir', 'typescript'], firstName: 'Diya' });

    // Version 1: DOCX through the real file input.
    const docx = await docxWithParagraphs(RESUME_LINES('Diya Raghavan', email));
    await page.locator('#candidate-detail-resume-file').setInputFiles({ name: 'Diya_Raghavan_CV.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docx });
    await clickAndWait(page, page.locator('button', { hasText: 'Upload Resume' }), `${base}/candidates/${candidateId}/resumes`, 'POST', 201);
    await expect(page.getByText('Diya_Raghavan_CV.docx').first()).toBeVisible();
    // Version 2: PDF.
    const pdf = pdfWithText(RESUME_LINES('Diya Raghavan', email));
    await page.locator('#candidate-detail-resume-file').setInputFiles({ name: 'Diya_Raghavan_CV_2027.pdf', mimeType: 'application/pdf', buffer: pdf });
    await clickAndWait(page, page.locator('button', { hasText: 'Upload New Version' }), `${base}/candidates/${candidateId}/resumes`, 'POST', 201);
    await expect(page.getByText('Diya_Raghavan_CV_2027.pdf').first()).toBeVisible();

    const resumes = await db.collection('employer_candidate_resume_sources').find({ candidateId: oid(candidateId) }).sort({ version: 1 }).toArray();
    expect(resumes.map((r) => [r.version, r.originalFileName, r.isCurrent, r.fileSize])).toEqual([
      [1, 'Diya_Raghavan_CV.docx', false, docx.length],
      [2, 'Diya_Raghavan_CV_2027.pdf', true, pdf.length],
    ]);
    expect(resumes.every((r) => String(r.uploadedByMembershipId) === String(recruiterMember!._id))).toBe(true);
    expect(fs.readFileSync(path.join(stack.storage, String(resumes[0].storedFileName))).equals(docx)).toBe(true);
    expect(fs.readFileSync(path.join(stack.storage, String(resumes[1].storedFileName))).equals(pdf)).toBe(true);

    // Download the current version and the older one: the exact uploaded bytes come back.
    const current = page.waitForEvent('download');
    await page.getByRole('button', { name: 'View / Download' }).click();
    const d2 = await current;
    expect(d2.suggestedFilename()).toBe('Diya_Raghavan_CV_2027.pdf');
    expect(fs.readFileSync(await d2.path()).equals(pdf)).toBe(true);
    const older = page.waitForEvent('download');
    const v1Row = page.locator('div.py-3').filter({ hasText: 'Diya_Raghavan_CV.docx' }).filter({ hasText: 'v1' });
    await v1Row.getByRole('button', { name: 'Download' }).click();
    const d1 = await older;
    expect(d1.suggestedFilename()).toBe('Diya_Raghavan_CV.docx');
    expect(fs.readFileSync(await d1.path()).equals(docx)).toBe(true);

    // Analyse the current (PDF) version.
    await clickAndWait(page, 'Analyze Resume', `${base}/candidates/${candidateId}/resumes/analyze`, 'POST', 200);
    await expect(page.getByText('Backend engineer, payments platform').first()).toBeVisible();
    const analysis = await db.collection('employer_candidate_resume_analyses').findOne({ candidateId: oid(candidateId) });
    expect(analysis).toMatchObject({ status: 'completed', resumeVersion: 2 });
    expect(String(analysis!.resumeSourceId)).toBe(String(resumes[1]._id));
    // Analysis never rewrites the recruiter-entered candidate fields.
    expect((await db.collection('employer_candidates').findOne({ _id: oid(candidateId) }))).toMatchObject({ firstName: 'Diya', currentTitle: 'Senior Backend Developer' });
  });

  test('[TC-E2E-EMP-021] Owner imports recruiters and candidates from a CSV through the file input: preview flags invalid and duplicate rows, commit saves only valid rows', async ({ page, api, db }) => {
    const { owner, orgId } = await companyOwner(api, 'emp021owner', 'Gaurav Saxena', `Peak Retail ${Date.now().toString(36)}`);
    const base = `/organizations/${orgId}`;
    const c1 = qaEmail('emp021ishaan');
    const c2 = qaEmail('emp021pooja');
    const rec = qaEmail('emp021nikhil');
    const csv = ['name,email,userType', `Ishaan Verma,${c1},CANDIDATE`, `Pooja Desai,${c2},CANDIDATE`, `Nikhil Joshi,${rec},RECRUITER`, `Mira Kapoor,${qaEmail('emp021mira')},MANAGER`, `Ishaan Verma,${c1},CANDIDATE`].join('\n') + '\n';

    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`${base}/employer/candidates`);
    await page.getByRole('button', { name: 'Import File (CSV/XLSX)' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Import Recruiters & Candidates' })).toBeVisible();

    // The template downloads as a CSV with the documented header.
    const templateDl = page.waitForEvent('download');
    await dialog.getByRole('button', { name: /template/i }).click();
    const template = fs.readFileSync(await (await templateDl).path(), 'utf8');
    expect(template.split(/\r?\n/)[0]).toBe('name,email,userType');

    await dialog.getByLabel('Import file (CSV or XLSX)').setInputFiles({ name: 'peak-retail-people.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await clickAndWait(page, dialog.getByRole('button', { name: 'Preview' }), `${base}/employer-people/import/preview`, 'POST', 200);
    const tile = (label: string) => dialog.locator('div.rounded-lg.px-2').filter({ has: page.getByText(label, { exact: true }) });
    await expect(tile('Total')).toContainText('5');
    await expect(tile('Valid')).toContainText('3');
    await expect(tile('Invalid')).toContainText('1');
    await expect(tile('Duplicates')).toContainText('1');
    await expect(dialog.getByRole('region', { name: 'Scrollable content' })).toContainText('Duplicate in file');
    // Preview saves nothing.
    expect(await db.collection('employer_candidates').countDocuments({ organizationId: oid(orgId) })).toBe(0);

    const since = new Date().toISOString();
    await clickAndWait(page, dialog.getByRole('button', { name: 'Confirm Import (3 rows)' }), `${base}/employer-people/import/commit`, 'POST', 200);
    await expect(tile('Created')).toContainText('2');
    await expect(tile('Invited')).toContainText('1');
    await expect(tile('Failed')).toContainText('2');
    await dialog.getByRole('button', { name: 'Done' }).click();

    // Only the two valid candidates are saved (once each), with names split as the product does.
    const cands = await db.collection('employer_candidates').find({ organizationId: oid(orgId) }).sort({ email: 1 }).toArray();
    expect(cands.map((c) => [c.firstName, c.lastName, c.email]).sort()).toEqual([
      ['Ishaan', 'Verma', c1],
      ['Pooja', 'Desai', c2],
    ].sort());
    // The recruiter row became a recruiter invitation with an email.
    const invite = await db.collection('organization_invitations').findOne({ organizationId: oid(orgId), email: rec });
    expect(invite).toMatchObject({ role: 'recruiter', status: 'pending' });
    await mailbox.waitFor(rec, /invited to join/i, { since });
    const audit = await db.collection('organization_provisioning_audits').findOne({ organizationId: oid(orgId), action: 'people_import_completed' });
    expect(audit!.metadata).toMatchObject({ total: 5, created: 2, invited: 1, failed: 2 });
    // The list shows the imported candidates.
    await page.reload();
    await expect(page.getByText(c1, { exact: true }).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByText(c2, { exact: true }).filter({ visible: true })).toHaveCount(1);
  });
});
