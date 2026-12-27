/**
 * QA Phase 5, workstream E4: the candidate side, full stack.
 *
 * Candidate portal: a candidate invited by two companies signs in through the real login form and sees one block per
 * company with only that company's assessment, never another candidate's; completing an assessment through the
 * public link moves it to Completed. Invitation lifecycle: a recruiter revokes and regenerates the link from the
 * application page; the old link stops working and the new emailed link opens. Coding: a coding question created
 * and marked ready in the UI is attached to the candidate's session from the application page; the candidate
 * submits code in the browser, and Run Tests reports honestly that no execution sandbox exists locally.
 * Setup of the hiring pipeline that is not the subject of a test goes through the real API (support/employer.ts).
 */
import { test, expect, signIn, qaEmail, mailbox } from '../support/e2e';
import { loginViaUi, secondDevice } from '../support/auth';
import {
  ASSESSMENT_ANSWERS,
  acceptNextConfirm,
  clickAndWait,
  companyOwner,
  invitationOf,
  invitedCandidate,
  hiringInterviewOf,
  isApi,
  oid,
  publicTokenOf,
} from '../support/employer';

const pubPath = (token: string, suffix = '') => `/public/employer-interview-invitations/${token}${suffix}`;

test.describe('Candidate journeys (E4)', () => {
  test('[TC-E2E-CAND-001] Candidate portal: one block per inviting company with only its own assessment, nothing of another candidate; completing through the public link shows Completed', async ({ page, api, db, request }) => {
    test.setTimeout(240_000);
    const a = await companyOwner(api, 'cand001a', 'Ira Banerjee', `Quartz Labs ${Date.now().toString(36)}`);
    const b = await companyOwner(api, 'cand001b', 'Omar Sheikh', `Delta Freight ${Date.now().toString(36)}`);
    const candidateEmail = qaEmail('cand001zoya');
    const otherEmail = qaEmail('cand001other');
    // QA-6B (QA-BL-046/047): Zoya's account exists and is verified before both companies invite her (register-then-invite),
    // so both records are visible without a claim. Invite-then-register needs a claim: TC-E2E-QA6B-LNK-001.
    const zoya = await api.registerVerified('cand001zoya', { email: candidateEmail, name: 'Zoya Khan' });
    const inA = await invitedCandidate(api, request, a.owner.token, a.orgId, { firstName: 'Zoya', lastName: 'Khan', email: candidateEmail, jobTitle: 'Platform Engineer' });
    await invitedCandidate(api, request, b.owner.token, b.orgId, { firstName: 'Zoya', lastName: 'Khan', email: candidateEmail, jobTitle: 'Logistics Data Analyst' });
    // Another candidate of company A: must never appear in Zoya's portal.
    await invitedCandidate(api, request, a.owner.token, a.orgId, { firstName: 'Kabir', lastName: 'Sethi', email: otherEmail, jobTitle: 'Security Engineer' });

    // Zoya signs in through the login form.
    const login = await loginViaUi(page, zoya.email, zoya.password);
    expect(login.status()).toBe(200);
    await page.goto('/candidate-portal');
    const dashboard = page.waitForResponse(isApi('/candidate-portal/dashboard', 'GET'));
    await page.reload();
    const body = await (await dashboard).json();
    const orgNames = body.data.dashboards.map((d: { organization: { name: string } }) => d.organization.name).sort();
    expect(orgNames).toEqual([(await db.collection('organizations').findOne({ _id: oid(a.orgId) }))!.name, (await db.collection('organizations').findOne({ _id: oid(b.orgId) }))!.name].sort());
    expect(JSON.stringify(body)).not.toContain('Security Engineer');
    expect(JSON.stringify(body)).not.toContain(otherEmail);

    const blockA = page.locator('.card').filter({ has: page.getByRole('heading', { name: /Quartz Labs/ }) });
    const blockB = page.locator('.card').filter({ has: page.getByRole('heading', { name: /Delta Freight/ }) });
    await expect(blockA).toContainText('Platform Engineer');
    await expect(blockA).toContainText('Invited');
    await expect(blockA).not.toContainText('Logistics Data Analyst');
    await expect(blockB).toContainText('Logistics Data Analyst');
    await expect(blockB).not.toContainText('Platform Engineer');
    await expect(page.getByText('Security Engineer')).toHaveCount(0);
    // Read-only portal: no way to open or start an assessment from here (the emailed link is the only entry).
    await expect(blockA.getByRole('button')).toHaveCount(0);

    // Zoya completes company A's assessment through the emailed public link (API: the public flow is covered by P0-05).
    const token = publicTokenOf(inA.link);
    for (const step of ['/accept', '/consent', '/session', '/session/questions']) {
      await api.call('POST', pubPath(token, step), { data: {}, expected: [200, 201] });
    }
    for (let i = 0; i < ASSESSMENT_ANSWERS.length; i++) {
      await api.call('POST', pubPath(token, '/session/answers'), { data: { questionIndex: i, answerText: ASSESSMENT_ANSWERS[i], duration: 40 }, expected: [200, 201] });
    }
    await api.call('POST', pubPath(token, '/session/complete'), { data: {}, expected: [200, 201] });
    expect((await hiringInterviewOf(db, inA.applicationId))!.status).toBe('completed');

    await page.reload();
    await expect(blockA).toContainText('Completed');
    await expect(blockB).toContainText('Invited');
  });

  test('[TC-E2E-CAND-002] Recruiter revokes the interview link from the application page, then regenerates it: the old link is unavailable, the new emailed link opens', async ({ page, api, db, request, browser, baseURL }) => {
    const { owner, orgId } = await companyOwner(api, 'cand002owner', 'Neha Gupta', `Vertex Insurance ${Date.now().toString(36)}`);
    const email = qaEmail('cand002arjun');
    const inv = await invitedCandidate(api, request, owner.token, orgId, { firstName: 'Arjun', lastName: 'Pillai', email, jobTitle: 'Claims Platform Engineer' });
    const app = `/organizations/${orgId}/applications/${inv.applicationId}`;
    const first = await invitationOf(db, inv.applicationId);
    expect(first!.status).toBe('active');

    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`/organizations/${orgId}/employer/applications/${inv.applicationId}`);
    const revokeConfirm = acceptNextConfirm(page);
    await clickAndWait(page, 'Revoke', `${app}/interview-invitation/revoke`, 'POST', 200);
    expect(revokeConfirm[0]).toMatch(/^Revoke this interview invitation\?/);
    await expect.poll(async () => (await db.collection('employer_interview_invitations').findOne({ _id: first!._id }))!.status).toBe('revoked');

    const cand = await secondDevice(browser, baseURL!);
    await cand.page.goto(inv.link);
    await expect(cand.page.getByRole('heading', { name: 'Invitation unavailable' })).toBeVisible();
    await expect(cand.page.getByRole('button', { name: 'Accept Interview Invitation' })).toHaveCount(0);

    const since = new Date().toISOString();
    const regenConfirm = acceptNextConfirm(page);
    await clickAndWait(page, 'Regenerate Invitation', `${app}/interview-invitation/regenerate`, 'POST', [200, 201]);
    expect(regenConfirm[0]).toMatch(/^Regenerate the interview invitation\?/);
    expect(regenConfirm[0]).toContain(`The invitation link will be emailed to: ${email}`); // QA-6B (QA-BL-046)
    const mail = await mailbox.waitFor(email, /interview invitation/i, { since });
    const newLink = mailbox.linkIn(mail, '/candidate/interview-invite/');
    expect(newLink).not.toBe(inv.link);
    const current = await invitationOf(db, inv.applicationId);
    expect(current!.status).toBe('active');
    expect(String(current!._id) === String(first!._id) ? current!.tokenHash !== first!.tokenHash : true).toBe(true);

    await cand.page.goto(inv.link);
    await expect(cand.page.getByRole('heading', { name: 'Invitation unavailable' })).toBeVisible();
    await cand.page.goto(newLink);
    await expect(cand.page.getByRole('heading', { name: "Hi Arjun, you've been invited to interview" })).toBeVisible();
    await expect(cand.page.getByText('Claims Platform Engineer').first()).toBeVisible();
    expect(cand.blocked).toEqual([]);
    await cand.context.close();
  });

  test('[TC-E2E-CAND-003] Coding section: a coding question made ready in the UI is attached from the application page; the candidate submits code in the browser and Run Tests reports that execution is unavailable locally', async ({ page, api, db, request, browser, baseURL }) => {
    const { owner, orgId } = await companyOwner(api, 'cand003owner', 'Ritika Das', `Nimbus Data ${Date.now().toString(36)}`);
    const email = qaEmail('cand003yash');
    const inv = await invitedCandidate(api, request, owner.token, orgId, { firstName: 'Yash', lastName: 'Malhotra', email, jobTitle: 'Data Platform Engineer' });
    const base = `/organizations/${orgId}`;

    // The owner creates a coding question for the job, adds a test case and marks it ready (UI).
    await signIn(page, owner.token, { activeOrganizationId: orgId });
    await page.goto(`${base}/employer/coding-questions`);
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await page.getByLabel('Job').selectOption(inv.jobId);
    await page.getByLabel('Title').fill('Merge overlapping intervals');
    await page.getByLabel('Description').fill('Given a list of [start, end] intervals, merge all overlapping intervals and print them sorted by start.');
    await page.getByRole('checkbox', { name: /javascript/i }).check();
    const createdQ = await clickAndWait(page, 'Create Draft', `${base}/coding-questions`, 'POST', 201);
    const questionId = String((await createdQ.json()).data.id);
    await expect(page).toHaveURL(new RegExp(`/employer/coding-questions/${questionId}$`));
    // A candidate-visible sample and an employer-only hidden case (the product requires a hidden one to be ready).
    for (const [type, input, output] of [
      ['sample', '[[1,3],[2,6],[8,10]]', '[[1,6],[8,10]]'],
      ['hidden', '[[1,4],[4,5]]', '[[1,5]]'],
    ]) {
      await page.getByLabel('Test case type').selectOption(type);
      await page.getByPlaceholder('Input', { exact: true }).fill(input);
      await page.getByPlaceholder('Expected Output').fill(output);
      await clickAndWait(page, 'Add Test Case', `${base}/coding-questions/${questionId}/test-cases`, 'POST', [200, 201]);
      await expect(page.getByText(input).first()).toBeVisible();
    }
    await clickAndWait(page, 'Mark Ready', `${base}/coding-questions/${questionId}/ready`, 'POST', [200, 201]);
    expect((await db.collection('employer_coding_questions').findOne({ _id: oid(questionId) }))!.status).toBe('ready');
    expect(await db.collection('employer_coding_test_cases').countDocuments({ codingQuestionId: oid(questionId) })).toBe(2);

    // The candidate accepts and prepares the interview in the browser.
    const cand = await secondDevice(browser, baseURL!);
    const cp = cand.page;
    const token = publicTokenOf(inv.link);
    await cp.goto(inv.link);
    await clickAndWait(cp, 'Accept Interview Invitation', pubPath(token, '/accept'), 'POST', 200);
    await cp.getByRole('checkbox', { name: /consent to proceed/ }).check();
    await clickAndWait(cp, 'I Acknowledge & Continue', pubPath(token, '/consent'), 'POST', [200, 201]);
    await clickAndWait(cp, 'Prepare Interview', pubPath(token, '/session'), 'POST', [200, 201]);
    const interview = await hiringInterviewOf(db, inv.applicationId);
    expect(interview).toBeTruthy();

    // The owner attaches the ready coding question to this candidate's interview from the application page.
    await page.goto(`${base}/employer/applications/${inv.applicationId}`);
    const codingCard = page.locator('.card').filter({ has: page.getByRole('heading', { name: 'Coding Assessment', exact: true }) });
    await codingCard.getByRole('checkbox', { name: /Merge overlapping intervals/ }).check();
    await clickAndWait(page, codingCard.getByRole('button', { name: 'Create Coding Assessment' }), `${base}/interviews/${interview!._id}/coding-session`, 'POST', [200, 201]);
    await expect(codingCard).toContainText('No submissions yet.');
    const codingSession = await db.collection('employer_coding_assessment_sessions').findOne({ interviewId: interview!._id });
    expect(codingSession).toMatchObject({ status: 'not_started' });
    expect(codingSession!.questionIds.map(String)).toEqual([questionId]);

    await cp.reload();
    await expect(cp.getByRole('heading', { name: 'Coding Assessment' })).toBeVisible();
    await expect(cp.getByText('Merge overlapping intervals').first()).toBeVisible();
    const code = 'const merge = (xs) => xs.sort((a, b) => a[0] - b[0]).reduce((out, [s, e]) => { const last = out[out.length - 1]; if (last && s <= last[1]) last[1] = Math.max(last[1], e); else out.push([s, e]); return out; }, []);\nconsole.log(JSON.stringify(merge(JSON.parse(require("fs").readFileSync(0, "utf8")))));';
    await cp.getByPlaceholder('Write your code here...').fill(code);
    const submitConfirm = acceptNextConfirm(cp);
    await clickAndWait(cp, 'Submit Code', new RegExp(`/session/coding/${questionId}/submit$`), 'POST', [200, 201]);
    expect(submitConfirm).toEqual(['Submit this code? You will have a limited number of attempts.']);
    await expect(cp.getByText(/Attempt 1 · javascript/)).toBeVisible();
    await clickAndWait(cp, 'Run Tests', /\/session\/coding\/[a-f0-9]{24}\/submissions\/[a-f0-9]{24}\/run$/, 'POST', [200, 201, 202]);
    await expect(cp.getByText('Execution unavailable right now — please try again later.')).toBeVisible();

    const submission = await db.collection('employer_coding_submissions').findOne({ codingQuestionId: oid(questionId) });
    expect(submission).toMatchObject({ language: 'javascript', sourceCode: code, attemptNumber: 1 });
    const execution = await db.collection('employer_coding_executions').findOne({ submissionId: submission!._id });
    // Honest local limitation: the only provider is UnavailableCodeExecutionProvider; no pass/fail is invented.
    expect(execution).toMatchObject({ status: 'executor_unavailable' });
    expect(execution!.results ?? []).toEqual([]);
    expect(cand.blocked).toEqual([]);
    await cand.context.close();
  });
});
