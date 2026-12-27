/**
 * QA Phase 2, group D — question file import: POST /api/v1/interview/parse-question-file (multipart field "file").
 *
 * The import is a preview: the file is parsed server-side (TXT, CSV, DOCX via mammoth, PDF via pdf-parse) and the
 * normalized questions are returned; nothing is persisted until the user saves a set or starts an interview. Every
 * document here is generated in the test (no binary fixtures). Rejections of unsupported, oversized and corrupted files
 * currently surface as HTTP 500 and are covered as defects in backend/test/defects/phase2-D.defect.test.ts.
 */
import { Types } from 'mongoose';
import { api } from '../helpers/app';
import { authHeader, createUserWithToken } from '../helpers/factories';
import QuestionSet from '../../../src/models/QuestionSet.model';
import Interview from '../../../src/models/interview.model';
import { docxWithParagraphs, pdfWithText } from './fixtures';

const PARSE = '/api/v1/interview/parse-question-file';

async function upload(token: string, content: Buffer | string, filename: string) {
  return api()
    .post(PARSE)
    .set(authHeader(token))
    .attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'), filename);
}

const questionsOf = (body: { data: { questions: Array<{ questionText: string; referenceAnswer?: string }> } }) =>
  body.data.questions.map((q) => (q.referenceAnswer === undefined ? { questionText: q.questionText } : { questionText: q.questionText, referenceAnswer: q.referenceAnswer }));

describe('Question file import — supported formats', () => {
  it('[TC-QIMP-001] TXT with Q:/Answer labels: preamble ignored, multi-line answers kept, the highest-priority answer label wins, summary counts are exact', async () => {
    const { token } = await createUserWithToken({ label: 'imp-txt' });
    const txt = [
      'Interview bank — frontend (preamble, ignored)',
      '',
      'Q1: What is a closure?',
      'Answer: A function plus its lexical scope.',
      'It keeps variables alive.',
      'Company answer: Closures capture scope.',
      '',
      'Question 2: Explain the event loop.',
      'Sample answer: It processes the task queue.',
      '',
      'Q: Why use TypeScript?',
    ].join('\r\n');
    const res = await upload(token, txt, 'bank.txt');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([
      { questionText: 'What is a closure?', referenceAnswer: 'Closures capture scope.' },
      { questionText: 'Explain the event loop.', referenceAnswer: 'It processes the task queue.' },
      { questionText: 'Why use TypeScript?' },
    ]);
    expect(res.body.data.questions.map((q: { hasAnswer: boolean }) => q.hasAnswer)).toEqual([true, true, false]);
    expect(res.body.data.summary).toEqual({ totalQuestions: 3, questionsWithAnswers: 2, questionsWithoutAnswers: 1 });
  });

  it('[TC-QIMP-002] TXT numbered questions: a numbered list inside an answer is not mistaken for new questions', async () => {
    const { token } = await createUserWithToken({ label: 'imp-num' });
    const txt = ['1. What are the SOLID principles?', 'Answer:', '1. Single responsibility', '2. Open/closed', '2. How do you design a cache?'].join('\n');
    const res = await upload(token, txt, 'numbered.txt');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([
      { questionText: 'What are the SOLID principles?', referenceAnswer: '1. Single responsibility\n2. Open/closed' },
      { questionText: 'How do you design a cache?' },
    ]);
  });

  it('[TC-QIMP-003] TXT without any markers falls back to one question per blank-line-separated paragraph, with no answers', async () => {
    const { token } = await createUserWithToken({ label: 'imp-para' });
    const res = await upload(token, 'Tell me about yourself\nin two minutes\n\nDescribe a conflict you resolved\n\n\n', 'plain.txt');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([{ questionText: 'Tell me about yourself in two minutes' }, { questionText: 'Describe a conflict you resolved' }]);
  });

  it('[TC-QIMP-004] CSV with a header row: BOM, CRLF, quoted commas, escaped quotes and blank rows are handled; Unicode text is kept', async () => {
    const { token } = await createUserWithToken({ label: 'imp-csv' });
    const csv = '\uFEFF"Question Text","Reference Answer"\r\n"What is REST, really?","Stateless, resource-oriented ""HTTP"" APIs"\r\n,\r\n"Explain CAP",\r\nक्लोजर क्या है?,एक फ़ंक्शन\r\n';
    const res = await upload(token, csv, 'bank.csv');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([
      { questionText: 'What is REST, really?', referenceAnswer: 'Stateless, resource-oriented "HTTP" APIs' },
      { questionText: 'Explain CAP' },
      { questionText: 'क्लोजर क्या है?', referenceAnswer: 'एक फ़ंक्शन' },
    ]);
  });

  it('[TC-QIMP-005] CSV without a header uses column 1 as the question and column 2 as the answer; an upper-case extension is accepted', async () => {
    const { token } = await createUserWithToken({ label: 'imp-csv2' });
    const res = await upload(token, 'What is Docker?,A container runtime\nWhat is Kubernetes?,\n', 'BANK.CSV');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([{ questionText: 'What is Docker?', referenceAnswer: 'A container runtime' }, { questionText: 'What is Kubernetes?' }]);
  });

  it('[TC-QIMP-006] DOCX (generated OOXML) is parsed with the same question/answer rules', async () => {
    const { token } = await createUserWithToken({ label: 'imp-docx' });
    const docx = await docxWithParagraphs(['Backend bank', 'Q: What is an index in MongoDB?', 'Expected answer: A B-tree over field values.', 'Q: What is sharding?']);
    const res = await upload(token, docx, 'bank.docx');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([{ questionText: 'What is an index in MongoDB?', referenceAnswer: 'A B-tree over field values.' }, { questionText: 'What is sharding?' }]);
  });

  it('[TC-QIMP-007] a text-based PDF (generated, above 4 KB) is parsed with the same rules', async () => {
    const { token } = await createUserWithToken({ label: 'imp-pdf' });
    const pdf = pdfWithText(['Q: What is a race condition?', 'Answer: Outcome depends on timing.', 'Q: What is a mutex?']);
    const res = await upload(token, pdf, 'bank.pdf');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([{ questionText: 'What is a race condition?', referenceAnswer: 'Outcome depends on timing.' }, { questionText: 'What is a mutex?' }]);
  });

  it('[TC-QIMP-008] a PDF with no extractable text (scanned/image-only) is rejected with 400 and a clear message', async () => {
    const { token } = await createUserWithToken({ label: 'imp-scan' });
    const res = await upload(token, pdfWithText([]), 'scan.pdf');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Scanned\/image-only PDF is not supported/);
  });
});

describe('Question file import — content rules', () => {
  it('[TC-QIMP-009] duplicate questions in a file are merged case-insensitively, keeping the first text and the first available answer', async () => {
    const { token } = await createUserWithToken({ label: 'imp-dup' });
    const csv = 'question,answer\nWhat is a closure?,\nWHAT IS A CLOSURE?,Scope capture\nwhat is a closure?,Later answer ignored\nWhat is hoisting?,Moving declarations\n';
    const res = await upload(token, csv, 'dups.csv');
    expect(res.status).toBe(200);
    expect(questionsOf(res.body)).toEqual([
      { questionText: 'What is a closure?', referenceAnswer: 'Scope capture' },
      { questionText: 'What is hoisting?', referenceAnswer: 'Moving declarations' },
    ]);
    expect(res.body.data.summary.totalQuestions).toBe(2);
  });

  it('[TC-QIMP-010] spreadsheet-formula and script payloads in cells come back verbatim as plain text (the backend never evaluates them)', async () => {
    const { token } = await createUserWithToken({ label: 'imp-formula' });
    const cells = ["=cmd|' /C calc'!A0", '+SUM(1;2)', '-2+3 why', '@SUM(A1:A2)', '<script>alert(1)</script>'];
    const csv = `question,answer\n${cells.map((c) => `"${c}","=1+1"`).join('\n')}\n`;
    const res = await upload(token, csv, 'formulas.csv');
    expect(res.status).toBe(200);
    expect(res.body.data.questions.map((q: { questionText: string }) => q.questionText)).toEqual(cells);
    expect(res.body.data.questions.every((q: { referenceAnswer: string }) => q.referenceAnswer === '=1+1')).toBe(true);
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });

  it('[TC-QIMP-011] a preview is not capped at 200 questions, but saving more than 200 as a set is rejected (400)', async () => {
    const { user, token } = await createUserWithToken({ label: 'imp-many' });
    const csv = `question\n${Array.from({ length: 250 }, (_, i) => `Distinct question number ${i + 1}?`).join('\n')}\n`;
    const res = await upload(token, csv, 'many.csv');
    expect(res.status).toBe(200);
    expect(res.body.data.summary.totalQuestions).toBe(250);
    const save = await api().post('/api/v1/question-sets').set(authHeader(token)).send({ name: 'Too big', questions: res.body.data.questions });
    expect(save.status).toBe(400);
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(0);
  });

  it.each([
    ['an empty (0-byte) TXT', Buffer.alloc(0), 'empty.txt'],
    ['a whitespace and punctuation only TXT', '\n  ---  \n\n ... \n', 'blank.txt'],
    ['a header-only CSV', 'question,answer\n', 'header.csv'],
    ['an empty-paragraph DOCX', 'DOCX:EMPTY', 'empty.docx'],
  ])('[TC-QIMP-012] %s is rejected with 400 "No valid questions found in the uploaded file"', async (_label, content, filename) => {
    const { token } = await createUserWithToken({ label: 'imp-empty' });
    const body = content === 'DOCX:EMPTY' ? await docxWithParagraphs(['', '   ']) : content;
    const res = await upload(token, body, filename);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('No valid questions found in the uploaded file');
  });

  it('[TC-QIMP-013] a request without a file is 400 "No file uploaded"', async () => {
    const { token } = await createUserWithToken({ label: 'imp-nofile' });
    const res = await api().post(PARSE).set(authHeader(token)).field('note', 'no file here');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('No file uploaded');
  });

  it('[TC-QIMP-014] parsing persists nothing: no question set and no interview is created', async () => {
    const { user, token } = await createUserWithToken({ label: 'imp-nopersist' });
    const res = await upload(token, 'Q: What is CI?\nAnswer: Continuous integration.', 'ci.txt');
    expect(res.status).toBe(200);
    expect(await QuestionSet.countDocuments({ userId: user._id })).toBe(0);
    expect(await Interview.countDocuments({ userId: user._id })).toBe(0);
  });

  it('[TC-QIMP-015] the import requires authentication (401) and never parses an anonymous upload', async () => {
    const res = await api().post(PARSE).attach('file', Buffer.from('Q: Anonymous?'), 'anon.txt');
    expect(res.status).toBe(401);
  });
});

describe('Question file import — workflow', () => {
  it('[TC-QIMP-016] import a CSV, save the preview as a personal set, read it back: the saved set equals the preview exactly', async () => {
    const { user, token } = await createUserWithToken({ label: 'imp-flow' });
    const csv = 'question,answer\nWhat is idempotency?,Same result on repeat\nWhat is a saga?,\n';
    const preview = await upload(token, csv, 'flow.csv');
    expect(preview.status).toBe(200);

    const save = await api()
      .post('/api/v1/question-sets')
      .set(authHeader(token))
      .send({ name: 'Imported bank', questions: preview.body.data.questions.map((q: { questionText: string; referenceAnswer?: string }) => ({ questionText: q.questionText, referenceAnswer: q.referenceAnswer })) });
    expect(save.status).toBe(201);
    const read = await api().get(`/api/v1/question-sets/${save.body.data.id}`).set(authHeader(token));
    expect(read.status).toBe(200);
    expect(read.body.data.questions).toEqual(questionsOf(preview.body));
    expect(read.body.data).toMatchObject({ totalQuestions: 2, questionsWithAnswers: 1 });

    const stored = await QuestionSet.findOne({ _id: new Types.ObjectId(save.body.data.id as string), userId: user._id }).lean();
    expect(stored!.questions).toEqual(questionsOf(preview.body));
  });
});
