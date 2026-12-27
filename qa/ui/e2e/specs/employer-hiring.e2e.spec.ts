/**
 * QA Phase 5, workstream E4: the hiring assessment journey, full stack.
 *
 * A recruiter creates a job (JD analysed and finalized), a candidate with a résumé uploaded through the real file
 * input, adds the candidate to the job, screens and shortlists them, generates the interview plan and rubric,
 * and sends the interview invitation. The candidate opens the emailed public link in a separate browser (no
 * login), consents, prepares and answers the assessment by typing, and submits. The recruiter evaluates, builds
 * the result, evidence, follow-up plan and hiring report, downloads the PDF, reviews, finalizes and records a
 * decision. Every step is verified in this run's QA database. AI output is the stack's deterministic OpenAI
 * fixtures (E2E_HIRING); email is captured.
 */
import { test, expect, signIn, qaEmail, mailbox } from '../support/e2e';
import { secondDevice } from '../support/auth';
import {
  ASSESSMENT_ANSWERS,
  acceptNextConfirm,
  HIRING,
  JD_TEXT,
  RESUME_LINES,
  addInvitedMember,
  applicationById,
  candidateByEmail,
  clickAndWait,
  companyOwner,
  hiringInterviewOf,
  invitationOf,
  isApi,
  membership,
  oid,
  pdfWithText,
  publicTokenOf,
} from '../support/employer';
import fs from 'fs';
import path from 'path';

test.describe('Hiring assessment journey (E4)', () => {
  test('[TC-E2E-P0-05] A recruiter creates a job and a candidate, sends an interview invitation; the candidate completes it through the public link; the recruiter reviews the report', async ({
    page,
    api,
    db,
    browser,
    baseURL,
    stack,
  }) => {
    test.setTimeout(480_000);
    const { owner, orgId } = await companyOwner(api, 'p005owner', 'Meera Iyer', `Orbit Payments ${Date.now().toString(36)}`);
    const recruiter = await addInvitedMember(api, owner, orgId, 'recruiter', 'Rohan Kapoor');
    // The recruiter's display name is set on activation from the invitation; read the stored one for UI checks.
    const recruiterUser = await db.collection('users').findOne({ _id: oid(recruiter.id) });
    const recruiterName = String(recruiterUser!.name);
    const recruiterMember = await membership(db, orgId, recruiter.id);
    expect(recruiterMember).toMatchObject({ role: 'recruiter', status: 'active' });
    const base = `/organizations/${orgId}`;

    await signIn(page, recruiter.token, { activeOrganizationId: orgId });

    // 1. Job: create through the form, then open it. Status history names the recruiter (never a membership id).
    await page.goto(`${base}/employer/jobs/new`);
    await page.getByLabel('Title').fill('Senior Backend Engineer');
    await page.getByLabel('Department (optional)').fill('Engineering');
    await page.getByLabel('Location (optional)').fill('Pune');
    const jobCreated = await clickAndWait(page, 'Create Job', `${base}/jobs`, 'POST', 201);
    const jobId = String((await jobCreated.json()).data.job.id);
    await expect(page).toHaveURL(new RegExp(`/employer/jobs/${jobId}$`));
    const job = await db.collection('employer_jobs').findOne({ _id: oid(jobId) });
    expect(job).toMatchObject({ title: 'Senior Backend Engineer', department: 'Engineering', location: 'Pune', status: 'draft' });
    expect(String(job!.organizationId)).toBe(orgId);
    expect(String(job!.createdByMembershipId)).toBe(String(recruiterMember!._id));

    await clickAndWait(page, 'Open', `${base}/jobs/${jobId}/status`, 'POST', 200);
    await expect(page.getByText('Status updated to Open.')).toBeVisible();
    const historyCard = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Status History' }) });
    await expect(historyCard).toContainText(`by ${recruiterName}`);
    await expect(historyCard).not.toContainText(String(recruiterMember!._id));
    const statusRows = await db.collection('employer_job_status_history').find({ jobId: oid(jobId) }).toArray();
    expect(statusRows.map((r) => [r.fromStatus, r.toStatus])).toEqual([['draft', 'open']]);
    expect(String(statusRows[0].changedByMembershipId)).toBe(String(recruiterMember!._id));

    // 2. Job description: paste, analyse, extract skills, generate competencies, finalize.
    const jdLoaded = page.waitForResponse(isApi(`${base}/jobs/${jobId}/jd`, 'GET'));
    await page.goto(`${base}/employer/jobs/${jobId}/jd`);
    await jdLoaded;
    await page.getByLabel('Raw Job Description').fill(JD_TEXT);
    await clickAndWait(page, 'Save New Version', `${base}/jobs/${jobId}/jd`, 'POST', 201);
    await clickAndWait(page, 'Analyze Job Description', `${base}/jobs/${jobId}/jd/analyze`, 'POST', 200);
    await clickAndWait(page, 'Extract Skills', `${base}/jobs/${jobId}/jd/skills/extract`, 'POST', 200);
    await clickAndWait(page, 'Generate Competencies', `${base}/jobs/${jobId}/jd/competencies/generate`, 'POST', 200);
    await clickAndWait(page, 'Finalize JD Intelligence', `${base}/jobs/${jobId}/jd/intelligence/finalize`, 'POST', 200);
    for (const name of HIRING.competencies) await expect(page.getByText(name).first()).toBeVisible();
    const snapshot = await db.collection('employer_job_intelligence_snapshots').findOne({ jobId: oid(jobId) });
    expect(snapshot).toBeTruthy();
    expect(String(snapshot!.finalizedByMembershipId)).toBe(String(recruiterMember!._id));
    expect(snapshot!.snapshot.competencies.map((c: { name: string }) => c.name)).toEqual(HIRING.competencies);

    // 3. Candidate: create through the form, upload a PDF résumé through the real file input, analyse it.
    const candidateEmail = qaEmail('p005cand');
    await page.goto(`${base}/employer/candidates/new`);
    await page.getByLabel('First Name').fill('Aarav');
    await page.getByLabel('Last Name').fill('Mehta');
    await page.getByLabel('Email').fill(candidateEmail);
    const candCreated = await clickAndWait(page, 'Create Candidate', `${base}/candidates`, 'POST', 201);
    const candidateId = String((await candCreated.json()).data.candidate.id);
    await expect(page).toHaveURL(new RegExp(`/employer/candidates/${candidateId}$`));
    const resumePdf = pdfWithText(RESUME_LINES('Aarav Mehta', candidateEmail));
    await page.locator('#candidate-detail-resume-file').setInputFiles({ name: 'Aarav-Mehta-Resume.pdf', mimeType: 'application/pdf', buffer: resumePdf });
    await clickAndWait(page, page.locator('button', { hasText: 'Upload Resume' }), `${base}/candidates/${candidateId}/resumes`, 'POST', 201);
    await expect(page.getByText('Aarav-Mehta-Resume.pdf').first()).toBeVisible();
    const resume = await db.collection('employer_candidate_resume_sources').findOne({ candidateId: oid(candidateId), isCurrent: true });
    expect(resume).toMatchObject({ originalFileName: 'Aarav-Mehta-Resume.pdf', mimeType: 'application/pdf', fileSize: resumePdf.length, version: 1 });
    // The exact uploaded bytes are in this run's storage under the stored object key.
    expect(fs.readFileSync(path.join(stack.storage, String(resume!.storedFileName))).equals(resumePdf)).toBe(true);
    await clickAndWait(page, 'Analyze Resume', `${base}/candidates/${candidateId}/resumes/analyze`, 'POST', 200);
    await expect.poll(async () => (await db.collection('employer_candidate_resume_analyses').findOne({ candidateId: oid(candidateId) }))?.status).toBe('completed');

    // 4. Add the candidate to the job from the job page.
    await page.goto(`${base}/employer/jobs/${jobId}`);
    await page.getByRole('button', { name: 'Add Candidate' }).click();
    await page.getByPlaceholder('Search candidates by name or email...').fill('Aarav');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const added = await clickAndWait(page, 'Add', `${base}/applications`, 'POST', 201);
    const applicationId = String((await added.json()).data.application.id);
    expect(await applicationById(db, applicationId)).toMatchObject({ status: 'applied', source: 'manual' });
    // The new application row opens the application.
    await page.locator('div.cursor-pointer').filter({ hasText: 'Aarav Mehta' }).getByText('Applied', { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/employer/applications/${applicationId}$`));

    // 5. Screen, score, gaps, shortlist, interview plan and rubric.
    const app = `${base}/applications/${applicationId}`;
    await clickAndWait(page, 'Start Screening', `${app}/status`, 'POST', 200);
    await clickAndWait(page, 'Run Screening', `${app}/screening`, 'POST', [200, 201]);
    await expect(page.getByText(String(HIRING.screeningScore)).first()).toBeVisible();
    await clickAndWait(page, 'Calculate Explainable Score', `${app}/screening/score`, 'POST', [200, 201]);
    await clickAndWait(page, 'Generate Gap Analysis', `${app}/screening/gaps`, 'POST', [200, 201]);
    await clickAndWait(page, 'Shortlist', `${app}/shortlist`, 'POST', [200, 201]);
    await expect.poll(async () => (await applicationById(db, applicationId))?.status).toBe('shortlisted');
    await clickAndWait(page, 'Generate Interview Blueprint', `${app}/interview-blueprint`, 'POST', [200, 201]);
    await expect(page.getByText(HIRING.blueprintTitle).first()).toBeVisible();
    await clickAndWait(page, 'Generate Evaluation Rubric', `${app}/interview-blueprint/rubric`, 'POST', [200, 201]);
    const shortlist = await db.collection('employer_candidate_shortlist_decisions').findOne({ applicationId: oid(applicationId) });
    expect(String(shortlist!.decidedByMembershipId)).toBe(String(recruiterMember!._id));
    expect(await db.collection('employer_interview_blueprints').countDocuments({ applicationId: oid(applicationId), status: 'completed' })).toBe(1);

    // 6. Interview invitation: created from the application, emailed with the public link.
    const since = new Date().toISOString();
    await page.getByLabel('Message (optional)').fill('Looking forward to hearing how you design payment APIs.');
    // QA-6B (QA-BL-046, design 13.1.5): the recruiter confirms the candidate's address before the invitation is sent.
    const recipientConfirm = acceptNextConfirm(page);
    await clickAndWait(page, 'Create Invitation', `${app}/interview-invitation`, 'POST', 201);
    expect(recipientConfirm[0]).toContain(`The invitation link will be emailed to: ${candidateEmail}`);
    const inviteMail = await mailbox.waitFor(candidateEmail, /interview invitation/i, { since });
    expect(inviteMail.subject).toContain('Orbit Payments');
    const link = mailbox.linkIn(inviteMail, '/candidate/interview-invite/');
    expect(link.startsWith(`${baseURL}/candidate/interview-invite/`)).toBe(true);
    const invitation = await invitationOf(db, applicationId);
    expect(invitation).toMatchObject({ status: 'active', invitedEmail: candidateEmail, invitedName: 'Aarav Mehta' });
    expect(String(invitation!.createdByMembershipId)).toBe(String(recruiterMember!._id));
    // Only a hash of the token is stored.
    expect(JSON.stringify(invitation)).not.toContain(publicTokenOf(link));

    // 7. The candidate opens the link in a separate browser with no account, consents and completes the assessment.
    const candidate = await secondDevice(browser, baseURL!);
    const cp = candidate.page;
    const token = publicTokenOf(link);
    const pub = (s = '') => `/public/employer-interview-invitations/${token}${s}`;
    await cp.goto(link);
    await expect(cp.getByRole('heading', { name: "Hi Aarav, you've been invited to interview" })).toBeVisible();
    await expect(cp.getByText('Senior Backend Engineer').first()).toBeVisible();
    await clickAndWait(cp, 'Accept Interview Invitation', pub('/accept'), 'POST', 200);
    await cp.getByRole('checkbox', { name: /consent to proceed/ }).check();
    await clickAndWait(cp, 'I Acknowledge & Continue', pub('/consent'), 'POST', [200, 201]);
    await clickAndWait(cp, 'Prepare Interview', pub('/session'), 'POST', [200, 201]);
    await clickAndWait(cp, 'Prepare Assessment Questions', pub('/session/questions'), 'POST', [200, 201]);
    for (let i = 0; i < HIRING.questionTexts.length; i++) {
      await expect(cp.getByText(HIRING.questionTexts[i])).toBeVisible();
      await cp.getByPlaceholder('Type your answer...').fill(ASSESSMENT_ANSWERS[i]);
      await clickAndWait(cp, 'Save & Next', pub('/session/answers'), 'POST', [200, 201]);
      if (i < HIRING.questionTexts.length - 1 && (await cp.getByText(HIRING.questionTexts[i + 1]).count()) === 0) {
        await cp.getByRole('button', { name: 'Next', exact: true }).click();
      }
    }
    await expect(cp.getByText('All answers saved.')).toBeVisible();
    // The product asks for confirmation before the irreversible submission.
    const confirmMessages = acceptNextConfirm(cp);
    await clickAndWait(cp, 'Submit Assessment', pub('/session/complete'), 'POST', [200, 201]);
    expect(confirmMessages).toEqual(['After submission, answers cannot be changed.']);
    await expect(cp.getByText('Assessment submitted successfully.')).toBeVisible();
    expect(candidate.blocked).toEqual([]);
    await candidate.context.close();

    const consentInvitation = await invitationOf(db, applicationId);
    expect(consentInvitation!.status).toBe('accepted');
    const interview = await hiringInterviewOf(db, applicationId);
    expect(interview).toMatchObject({ purpose: 'hiring_assessment', status: 'completed' });
    expect(String(interview!.organizationId)).toBe(orgId);
    const savedAnswers = (interview!.questions as Array<{ answerText?: string }>).map((q) => q.answerText);
    expect(savedAnswers).toEqual(ASSESSMENT_ANSWERS);

    // 8. The recruiter evaluates and builds the result, evidence, follow-up plan and hiring report.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Interview Session' })).toBeVisible();
    await clickAndWait(page, 'Evaluate Assessment', `${app}/interview-session/evaluate`, 'POST', [200, 201]);
    await clickAndWait(page, 'Generate Assessment Result', `${app}/interview-session/result`, 'POST', [200, 201]);
    await clickAndWait(page, 'Generate Evidence Analysis', `${app}/interview-session/evidence`, 'POST', [200, 201]);
    await clickAndWait(page, 'Generate Follow-up Questions', `${app}/interview-session/follow-up-plan`, 'POST', [200, 201]);
    await clickAndWait(page, 'Generate Hiring Report', `${app}/interview-session/report`, 'POST', [200, 201]);
    await expect(page.getByText(HIRING.executiveSummary)).toBeVisible();
    const result = await db.collection('employer_hiring_assessment_results').findOne({ applicationId: oid(applicationId) });
    expect(result).toBeTruthy();
    const report = await db.collection('employer_hiring_assessment_reports').findOne({ applicationId: oid(applicationId) });
    expect(report).toMatchObject({ status: 'completed' });
    expect(JSON.stringify(report)).toContain(HIRING.executiveSummary);

    // The hiring report downloads as a real PDF.
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download Report' }).click();
    const download = await downloadPromise;
    const pdf = fs.readFileSync(await download.path());
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);

    // 9. Review, finalize, record a decision (decision log names the recruiter).
    await page.getByLabel('Your review notes (internal only)').fill('Strong API design; probe indexing in the next round.');
    await clickAndWait(page, 'Mark as Reviewed', /\/interview-session\/report\/reviews$/, 'POST', [200, 201]);
    const finalizeConfirm = acceptNextConfirm(page);
    await clickAndWait(page, 'Finalize Assessment Package', `${app}/interview-session/finalization`, 'POST', [200, 201]);
    expect(finalizeConfirm[0]).toMatch(/^Finalization locks this assessment package/);
    await expect(page.getByText(/^Finalized \d/)).toBeVisible();
    const finalization = await db.collection('employer_hiring_assessment_finalizations').findOne({ applicationId: oid(applicationId) });
    expect(finalization).toBeTruthy();
    expect(String(finalization!.finalizedByMembershipId)).toBe(String(recruiterMember!._id));

    await page.getByRole('button', { name: 'Record Decision' }).click();
    await page.getByLabel('Internal notes').fill('Proceed to the system design round.');
    await clickAndWait(page, 'Save Decision', `${app}/decisions`, 'POST', [200, 201]);
    const decisionCard = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Decision Log' }) });
    await expect(decisionCard).toContainText(recruiterName);
    await expect(decisionCard).toContainText('Proceed to the system design round.');
    const decision = await db.collection('employer_job_application_decisions').findOne({ applicationId: oid(applicationId) });
    expect(decision).toBeTruthy();
    expect(String(decision!.createdByMembershipId)).toBe(String(recruiterMember!._id));

    // The candidate record and application stayed in this organization only.
    const cand = await candidateByEmail(db, orgId, candidateEmail);
    expect(String(cand!._id)).toBe(candidateId);
    expect(await db.collection('employer_candidates').countDocuments({ email: candidateEmail })).toBe(1);
  });
});
