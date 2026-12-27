/**
 * QA Phase 2, group D — regression tests for OPEN defects found in question sets, question file import, interview
 * start from uploaded/saved questions, and code execution. Each test asserts the CORRECT behaviour and is expected to
 * FAIL until its defect is fixed. Placeholder ids QA-BL-P2-D<n> are renumbered centrally. Do not weaken them.
 */
import { api } from '../api/helpers/app';
import { authHeader, createUserWithToken } from '../api/helpers/factories';
import QuestionSet from '../../src/models/QuestionSet.model';
import Interview from '../../src/models/interview.model';
import EmployerCodingExecution from '../../src/models/EmployerCodingExecution.model';
import { interviewCreditService } from '../../src/services/InterviewCreditService';
import { OrganizationType } from '../../src/constants/organization';
import {
  hiringChain,
  orgWithStaff,
  pdfWithText,
  sampleQuestions,
  seedCodingQuestion,
  seedQuestionSet,
  setCreditBalance,
  startedCodingSession,
  submittedAttempt,
} from '../api/questions/fixtures';
import { installFakeProvider } from '../api/questions/fakeExecutionProvider';
import { raceBarrier, restoreRaceBarriers, sameId } from './helpers/raceBarrier';

const PARSE = '/api/v1/interview/parse-question-file';
const START = '/api/v1/interview/start';

afterEach(() => {
  restoreRaceBarriers();
  jest.restoreAllMocks();
});

describe('QA-BL-087: concurrent updates of one question set', () => {
  it('[TC-QSET-048] QA-BL-087: two parallel PUTs of a personal set never return 5xx (the loser gets 409 or both succeed)', async () => {
    const { user, token } = await createUserWithToken({ label: 'd1-personal' });
    const set = await seedQuestionSet(user._id);
    // Deterministic interleaving: both updates must load the set before either saves it.
    raceBarrier({ model: 'QuestionSet', op: 'save', where: (d) => sameId(d._id, set._id) });
    const responses = await Promise.all([
      api().put(`/api/v1/question-sets/${set._id}`).set(authHeader(token)).send({ questions: [{ questionText: 'Alpha?' }] }),
      api().put(`/api/v1/question-sets/${set._id}`).set(authHeader(token)).send({ questions: [{ questionText: 'Beta?' }] }),
    ]);
    expect(responses.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
  });

  it('[TC-QSET-049] QA-BL-087: two parallel PUTs of an organization set never return 5xx', async () => {
    const org = await orgWithStaff(OrganizationType.INSTITUTE);
    const set = await seedQuestionSet(org.owner.user._id, { organizationId: org.organization._id });
    const url = `/api/v1/organizations/${org.orgId}/question-sets/${set._id}`;
    // Deterministic interleaving: both updates must load the set before either saves it.
    raceBarrier({ model: 'QuestionSet', op: 'save', where: (d) => sameId(d._id, set._id) });
    const responses = await Promise.all([
      api().put(url).set(authHeader(org.owner.token)).send({ questions: [{ questionText: 'Alpha?' }] }),
      api().put(url).set(authHeader(org.admin.token)).send({ questions: [{ questionText: 'Beta?' }] }),
    ]);
    expect(responses.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
  });
});

describe('QA-BL-064: rejected question-file uploads return 500', () => {
  it.each([
    ['an .xlsx spreadsheet', 'bank.xlsx'],
    ['a .json file', 'bank.json'],
    ['a file without an extension', 'bank'],
    ['a double extension ending in .exe', 'bank.txt.exe'],
  ])('[TC-QIMP-017] QA-BL-064: %s is rejected with 400 (unsupported type), not 500', async (_label, filename) => {
    const { token } = await createUserWithToken({ label: 'd2-type' });
    const res = await api().post(PARSE).set(authHeader(token)).attach('file', Buffer.from('question,answer\nWhy?,Because\n'), filename);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Unsupported file type/);
  });

  it('[TC-QIMP-018] QA-BL-064: a file over the 5 MB limit is rejected with 413, not 500', async () => {
    const { token } = await createUserWithToken({ label: 'd2-size' });
    const res = await api().post(PARSE).set(authHeader(token)).attach('file', Buffer.alloc(5 * 1024 * 1024 + 1, 'a'), 'big.txt');
    expect(res.status).toBe(413);
  });

  it('[TC-QIMP-019] QA-BL-064: a file sent under the wrong multipart field name is a 400 client error, not 500', async () => {
    const { token } = await createUserWithToken({ label: 'd2-field' });
    const res = await api().post(PARSE).set(authHeader(token)).attach('document', Buffer.from('Q: Why?'), 'bank.txt');
    expect(res.status).toBe(400);
  });
});

describe('QA-BL-088: corrupted documents return 500 with parser internals', () => {
  it.each([
    ['DOCX', 'broken.docx'],
    ['PDF', 'broken.pdf'],
  ])('[TC-QIMP-020] QA-BL-088: a corrupted %s is rejected with 400 and a user-facing message (no library error text)', async (_label, filename) => {
    const { token } = await createUserWithToken({ label: 'd3-corrupt' });
    const res = await api().post(PARSE).set(authHeader(token)).attach('file', Buffer.from('this is not really a document'), filename);
    expect(res.status).toBe(400);
    expect(res.body.message).not.toMatch(/central directory|PDF structure|XRef|jszip/i);
  });
});

describe('QA-BL-075: small valid PDFs cannot be imported', () => {
  it('[TC-QIMP-021] QA-BL-075: valid text PDFs smaller than 4 KB are parsed (200) on every upload, not intermittently rejected with 500 "bad XRef entry"', async () => {
    const { token } = await createUserWithToken({ label: 'd4-pdf' });
    // The failure depends on Node's shared Buffer pool state, so upload several small PDFs and require all to parse.
    const results: string[] = [];
    for (let i = 0; i < 8; i++) {
      const pdf = pdfWithText([`Q: What is deadlock case ${i}?`, 'Answer: Two waits on each other.'], 0);
      expect(pdf.length).toBeLessThan(4096);
      const res = await api().post(PARSE).set(authHeader(token)).attach('file', pdf, `small-${i}.pdf`);
      results.push(`${res.status}:${res.body.message}`);
    }
    expect(results).toEqual(Array(8).fill('200:File parsed successfully'));
  });
});

describe('QA-BL-063: "use all questions" uploaded starts are capped at 5', () => {
  const UPLOADED = { interviewMode: 'uploaded', topic: 'Uploaded Question Set', difficulty: 'intermediate', experienceYears: 0, interviewStyle: 'general' };

  it('[TC-QSET-050] QA-BL-063: starting from 3 inline questions without totalQuestions (the web client\'s "use all") uses all 3', async () => {
    const { user, token } = await createUserWithToken({ label: 'd5-three' });
    await setCreditBalance(user._id.toString(), 1);
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questions: sampleQuestions });
    expect(res.status).toBe(201);
    expect(res.body.data.interview.totalQuestions).toBe(3);
  });

  it('[TC-QSET-051] QA-BL-063: starting from a 7-question saved set without totalQuestions snapshots all 7, not the first 5', async () => {
    const { user, token } = await createUserWithToken({ label: 'd5-seven' });
    const questions = Array.from({ length: 7 }, (_, i) => ({ questionText: `Seven ${i + 1}?` }));
    const set = await seedQuestionSet(user._id, { questions });
    await setCreditBalance(user._id.toString(), 1);
    const res = await api().post(START).set(authHeader(token)).send({ ...UPLOADED, questionSetId: set._id.toString() });
    expect(res.status).toBe(201);
    const interview = await Interview.findById(res.body.data.interview.id).lean();
    expect(interview!.questions.map((q) => q.questionText)).toEqual(questions.map((q) => q.questionText));
  });
});

describe('QA-BL-107: uploaded start without a topic crashes', () => {
  it('[TC-QSET-052] QA-BL-107: an uploaded-mode start without topic (optional per the route validator) is never a 5xx, and debits nothing unless it succeeds', async () => {
    const { user, token } = await createUserWithToken({ label: 'd6-topic' });
    await setCreditBalance(user._id.toString(), 1);
    const res = await api().post(START).set(authHeader(token)).send({ interviewMode: 'uploaded', questions: sampleQuestions, totalQuestions: 3 });
    expect(res.status).toBeLessThan(500);
    const created = await Interview.countDocuments({ userId: user._id });
    expect(await interviewCreditService.getBalance(user._id.toString())).toBe(1 - created);
  });
});

describe('QA-BL-089: partial sandbox results inflate the pass rate', () => {
  it('[TC-CODE-068] QA-BL-089: when the provider returns no result for the hidden test, the execution does not report 100% over the sample alone', async () => {
    const org = await orgWithStaff(OrganizationType.COMPANY);
    const chain = await hiringChain(org.organization, org.owner.member);
    const { question, testCases } = await seedCodingQuestion(org.organization, org.owner.member, chain.jobId);
    const session = await startedCodingSession(org.organization, chain, [question._id]);
    const submission = await submittedAttempt(org.organization, chain, session, question._id);
    const fake = installFakeProvider();
    fake.behaviour = () => ({ available: true, results: [{ testCaseId: testCases[0]._id.toString(), status: 'passed', actualOutput: '3' }] });

    const res = await api().post(`/api/v1/public/employer-interview-invitations/${chain.token}/session/coding/${question._id}/submissions/${submission._id}/run`);
    expect(res.status).toBe(200);
    const execution = await EmployerCodingExecution.findOne({ submissionId: submission._id }).lean();
    expect(execution!.summary!.totalTests).toBe(2);
    expect(execution!.summary!.passPercent).toBeLessThan(100);
  });
});

describe('QA-BL-108: question text has no length limit', () => {
  it('[TC-QSET-053] QA-BL-108: a single 100,000-character question is rejected with 400 and not stored', async () => {
    const { user, token } = await createUserWithToken({ label: 'd8-long' });
    const res = await api()
      .post('/api/v1/question-sets')
      .set(authHeader(token))
      .send({ name: 'Huge', questions: [{ questionText: `${'Explain this in depth '.repeat(4600)}?` }] });
    expect(res.status).toBe(400);
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(0);
  });
});

describe('QA-BL-090: malformed and oversized JSON bodies return 500', () => {
  it('[TC-QSET-054] QA-BL-090: a truncated JSON body is a 400 client error, not 500', async () => {
    const { token } = await createUserWithToken({ label: 'd9-json' });
    const res = await api().post('/api/v1/question-sets').set(authHeader(token)).set('Content-Type', 'application/json').send('{"name": "x", "questions": [');
    expect(res.status).toBe(400);
  });

  it('[TC-QSET-055] QA-BL-090: a JSON body over the 10 MB limit is rejected with 413, not 500', async () => {
    const { token } = await createUserWithToken({ label: 'd9-size' });
    const res = await api().post('/api/v1/question-sets').set(authHeader(token)).send({ name: 'x', questions: [{ questionText: 'q'.repeat(11 * 1024 * 1024) }] });
    expect(res.status).toBe(413);
  });
});
