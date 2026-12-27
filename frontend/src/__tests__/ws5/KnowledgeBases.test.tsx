/**
 * QA-3 WS5: Organization knowledge bases (M13 knowledge base).
 * Pages: pages/employer/EmployerKnowledgeBasesPage.tsx, pages/employer/EmployerKnowledgeBaseDetailPage.tsx
 */
import { describe, expect, it, vi } from 'vitest';
import { File as NodeFile } from 'node:buffer';
import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import EmployerKnowledgeBasesPage from '../../pages/employer/EmployerKnowledgeBasesPage';
import EmployerKnowledgeBaseDetailPage from '../../pages/employer/EmployerKnowledgeBaseDetailPage';
import type {
  OrganizationKnowledgeBase,
  OrganizationKnowledgeDocument,
  OrganizationKnowledgeRetrievalResultItem,
} from '../../api/employerApi';
import { renderWithProviders } from '../../test/render';
import { fail } from '../../test/fakeBackend';
import {
  API,
  ARCHIVED_COMPANY,
  INSTITUTE,
  NOW,
  ORG,
  answerConfirm,
  captureRequests,
  ok,
  server,
  settle,
  sidebarNotificationsHandler,
  signInAs,
  signInInstituteOwner,
} from './helpers';

const kb = (overrides: Partial<OrganizationKnowledgeBase> = {}): OrganizationKnowledgeBase => ({
  id: 'kb-1',
  name: 'Engineering Standards',
  description: 'How we build services',
  status: 'active',
  knowledgeVersion: 'v1',
  documentCount: 2,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const doc = (overrides: Partial<OrganizationKnowledgeDocument> = {}): OrganizationKnowledgeDocument => ({
  id: 'doc-1',
  title: 'API Guidelines',
  sourceType: 'file',
  originalFileName: 'api-guidelines.pdf',
  mimeType: 'application/pdf',
  fileSizeBytes: 2048,
  status: 'ready',
  wordCount: 1200,
  createdAt: NOW,
  updatedAt: NOW,
  indexStatus: 'not_indexed',
  ...overrides,
});

// ---------------------------------------------------------------------------
// List page
// ---------------------------------------------------------------------------

let kbStore: OrganizationKnowledgeBase[] = [];
function kbList(list: OrganizationKnowledgeBase[]) {
  kbStore = list;
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/knowledge-bases`, () => ok({ knowledgeBases: kbStore }))
  );
}

async function renderList(org = ORG) {
  const r = renderWithProviders(<EmployerKnowledgeBasesPage />, {
    path: `/organizations/${org}/employer/knowledge-base`,
    route: '/organizations/:organizationId/employer/knowledge-base',
  });
  await settle();
  return r;
}

const kbCard = (name: string) => screen.getByRole('link', { name }).closest('.card') as HTMLElement;

describe('EmployerKnowledgeBasesPage', () => {
  it('[TC-FE-KB-001] lists knowledge bases with status, description, document count (singular/plural) and a detail link', async () => {
    signInAs('COMPANY_OWNER');
    kbList([kb(), kb({ id: 'kb-2', name: 'Interview Playbook', description: undefined, documentCount: 1, status: 'archived' })]);
    await renderList();
    expect(screen.getByRole('link', { name: 'Engineering Standards' })).toHaveAttribute('href', `/organizations/${ORG}/employer/knowledge-base/kb-1`);
    expect(within(kbCard('Engineering Standards')).getByText(/2 documents/)).toBeInTheDocument();
    expect(within(kbCard('Interview Playbook')).getByText(/1 document ·/)).toBeInTheDocument();
    expect(within(kbCard('Interview Playbook')).getByText('archived')).toBeInTheDocument();
  });

  it('[TC-FE-KB-002] empty list shows "No knowledge bases yet."', async () => {
    signInAs('COMPANY_OWNER');
    kbList([]);
    await renderList();
    expect(screen.getByText('No knowledge bases yet.')).toBeInTheDocument();
  });

  it.each([
    ['TC-FE-KB-003', 'COMPANY_OWNER', true],
    ['TC-FE-KB-004', 'COMPANY_ADMIN', true],
    ['TC-FE-KB-005', 'COMPANY_TRAINER', true],
    ['TC-FE-KB-006', 'RECRUITER', false],
  ] as const)('[%s] %s can list; create/edit/archive follow question-sets:manage (allowed=%s)', async (_id, role, allowed) => {
    signInAs(role);
    kbList([kb()]);
    await renderList();
    expect(screen.getByRole('link', { name: 'Engineering Standards' })).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Create Knowledge Base' })).toBe(allowed);
    expect(!!screen.queryByRole('button', { name: 'Archive' })).toBe(allowed);
    expect(!!screen.queryByRole('button', { name: 'Edit' })).toBe(allowed);
  });

  it('[TC-FE-KB-007] ORG_MEMBER (no question-sets:view) gets "No access" and no list request', async () => {
    signInAs('ORG_MEMBER');
    kbList([kb()]);
    const cap = captureRequests();
    await renderList();
    expect(screen.getByText("You don't have permission to view the knowledge base.")).toBeInTheDocument();
    expect(cap.find('GET', '/knowledge-bases')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-KB-008] create: blank name keeps Create disabled; valid input posts name+description and reloads', async () => {
    signInAs('COMPANY_OWNER');
    kbList([]);
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases`, async ({ request }) => {
        sent = await request.json();
        kbStore = [kb({ id: 'kb-new', name: 'Security Policies', description: 'OWASP notes', documentCount: 0 })];
        return ok(kbStore[0], 201);
      })
    );
    const { user } = await renderList();
    await user.click(screen.getByRole('button', { name: 'Create Knowledge Base' }));
    const submit = screen.getByRole('button', { name: 'Create' });
    expect(submit).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Engineering Standards'), '  ');
    expect(submit).toBeDisabled();
    await user.clear(screen.getByPlaceholderText('Engineering Standards'));
    await user.type(screen.getByPlaceholderText('Engineering Standards'), 'Security Policies');
    await user.type(screen.getByPlaceholderText('Optional description'), 'OWASP notes');
    await user.click(submit);
    await settle();
    expect(sent).toEqual({ name: 'Security Policies', description: 'OWASP notes' });
    expect(screen.getByRole('link', { name: 'Security Policies' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Create Knowledge Base' })).not.toBeInTheDocument();
  });

  it('[TC-FE-KB-009] name and description inputs enforce 200 / 1000 character limits', async () => {
    signInAs('COMPANY_OWNER');
    kbList([]);
    const { user } = await renderList();
    await user.click(screen.getByRole('button', { name: 'Create Knowledge Base' }));
    expect(screen.getByPlaceholderText('Engineering Standards')).toHaveAttribute('maxLength', '200');
    expect(screen.getByPlaceholderText('Optional description')).toHaveAttribute('maxLength', '1000');
  });

  it('[TC-FE-KB-010] create failure (duplicate name) shows the backend message and keeps the draft', async () => {
    signInAs('COMPANY_OWNER');
    kbList([kb()]);
    server.use(http.post(`${API}/organizations/:organizationId/knowledge-bases`, () => fail(409, 'A knowledge base with this name already exists')));
    const { user } = await renderList();
    await user.click(screen.getByRole('button', { name: 'Create Knowledge Base' }));
    await user.type(screen.getByPlaceholderText('Engineering Standards'), 'Engineering Standards');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await settle();
    expect(screen.getByText('A knowledge base with this name already exists')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Engineering Standards')).toHaveValue('Engineering Standards');
  });

  it('[TC-FE-KB-011] edit pre-fills the form and PATCHes the knowledge base', async () => {
    signInAs('COMPANY_OWNER');
    kbList([kb()]);
    let patched: { id: string; body: unknown } | null = null;
    server.use(
      http.patch(`${API}/organizations/:organizationId/knowledge-bases/:kbId`, async ({ params, request }) => {
        patched = { id: String(params.kbId), body: await request.json() };
        kbStore = [kb({ name: 'Engineering Standards v2' })];
        return ok(kbStore[0]);
      })
    );
    const { user } = await renderList();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('heading', { name: 'Edit Knowledge Base' })).toBeInTheDocument();
    const name = screen.getByPlaceholderText('Engineering Standards');
    expect(name).toHaveValue('Engineering Standards');
    await user.type(name, ' v2');
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await settle();
    expect(patched).toEqual({ id: 'kb-1', body: { name: 'Engineering Standards v2', description: 'How we build services' } });
    expect(screen.getByRole('link', { name: 'Engineering Standards v2' })).toBeInTheDocument();
  });

  it('[TC-FE-KB-012] archive needs confirmation; cancel sends nothing, confirm archives and hides Edit/Archive', async () => {
    signInAs('COMPANY_OWNER');
    kbList([kb()]);
    const confirm = answerConfirm(false);
    let archived = 0;
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/archive`, () => {
        archived += 1;
        kbStore = [kb({ status: 'archived' })];
        return ok(kbStore[0]);
      })
    );
    const { user } = await renderList();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await settle();
    expect(confirm).toHaveBeenCalledWith('Archive this knowledge base? It will become read-only.');
    expect(archived).toBe(0);
    confirm.mockImplementation(() => true);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await settle();
    expect(archived).toBe(1);
    expect(within(kbCard('Engineering Standards')).getByText('archived')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('[TC-FE-KB-013] archive failure is shown on that card', async () => {
    signInAs('COMPANY_OWNER');
    kbList([kb()]);
    answerConfirm(true);
    server.use(http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/archive`, () => fail(409, 'Knowledge base is in use by an active interview')));
    const { user } = await renderList();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await settle();
    expect(within(kbCard('Engineering Standards')).getByText('Knowledge base is in use by an active interview')).toBeInTheDocument();
  });

  it('[TC-FE-KB-014] list failure shows the error and Try Again reloads', async () => {
    signInAs('COMPANY_OWNER');
    server.use(sidebarNotificationsHandler(), http.get(`${API}/organizations/:organizationId/knowledge-bases`, () => fail(500, 'Knowledge service down')));
    const { user } = await renderList();
    expect(screen.getByText('Knowledge service down')).toBeInTheDocument();
    kbList([kb()]);
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(screen.getByRole('link', { name: 'Engineering Standards' })).toBeInTheDocument();
  });

  it('[TC-FE-KB-015] archived organization: list is read-only for the owner', async () => {
    signInAs('COMPANY_OWNER', ARCHIVED_COMPANY);
    kbList([kb()]);
    await renderList();
    expect(screen.getByRole('link', { name: 'Engineering Standards' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create Knowledge Base' })).not.toBeInTheDocument();
  });

  it('[TC-FE-KB-016] institute organizations are told Knowledge Base is company-only', async () => {
    signInInstituteOwner();
    server.use(sidebarNotificationsHandler());
    await renderList(INSTITUTE.id);
    expect(screen.getByText('Knowledge Base is only available for company organizations.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Detail page
// ---------------------------------------------------------------------------

let docStore: OrganizationKnowledgeDocument[] = [];
function kbDetail(base: OrganizationKnowledgeBase | null, docs: OrganizationKnowledgeDocument[]) {
  docStore = docs;
  server.use(
    sidebarNotificationsHandler(),
    http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId`, () => (base ? ok(base) : fail(404, 'Knowledge base not found'))),
    http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents`, () => ok({ documents: docStore }))
  );
}

async function renderDetail() {
  const r = renderWithProviders(<EmployerKnowledgeBaseDetailPage />, {
    path: `/organizations/${ORG}/employer/knowledge-base/kb-1`,
    route: '/organizations/:organizationId/employer/knowledge-base/:knowledgeBaseId',
  });
  await settle();
  return r;
}

/**
 * Harness note (same as WS2): a jsdom File inside FormData never finishes
 * streaming through MSW, so uploads use a Node File, the fields the app
 * appends to its FormData are recorded, and the handler checks the request is
 * multipart without reading the body. Byte-level multipart content is a gap.
 */
const nodeFile = (text: string, name: string, type: string) => new NodeFile([text], name, { type }) as unknown as File;
function recordFormAppends() {
  const appended: Array<{ field: string; value: string }> = [];
  const append = FormData.prototype.append;
  vi.spyOn(FormData.prototype, 'append').mockImplementation(function (this: FormData, field: string, value: string | Blob, filename?: string) {
    appended.push({ field, value: typeof value === 'string' ? value : `${(value as File).name}|${value.type}|${value.size}` });
    Reflect.apply(append, this, filename === undefined ? [field, value] : [field, value, filename]);
  });
  return appended;
}

const row = (title: string) => screen.getByText(title).closest('tr') as HTMLElement;
const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;

describe('EmployerKnowledgeBaseDetailPage', () => {
  it('[TC-FE-KB-017] shows the knowledge base header and a documents table with status, indexing, size and words', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), [
      doc(),
      doc({ id: 'doc-2', title: 'Coding Rubric', sourceType: 'text', originalFileName: undefined, fileSizeBytes: undefined, wordCount: undefined, status: 'processing', indexStatus: 'processing' }),
      doc({ id: 'doc-3', title: 'Big Handbook', fileSizeBytes: 3 * 1024 * 1024, indexStatus: 'partial', chunkCount: 10, indexedChunkCount: 7 }),
    ]);
    await renderDetail();
    expect(screen.getByRole('heading', { name: 'Engineering Standards' })).toBeInTheDocument();
    expect(within(row('API Guidelines')).getByText('api-guidelines.pdf')).toBeInTheDocument();
    expect(within(row('API Guidelines')).getByText('2.0 KB')).toBeInTheDocument();
    expect(within(row('API Guidelines')).getByText('1200')).toBeInTheDocument();
    expect(within(row('API Guidelines')).getByText('Not indexed')).toBeInTheDocument();
    expect(within(row('Coding Rubric')).getAllByText('Processing', { selector: '.badge' })).toHaveLength(2);
    expect(within(row('Coding Rubric')).getAllByText('—')).toHaveLength(2);
    expect(within(row('Big Handbook')).getByText('3.0 MB')).toBeInTheDocument();
    expect(within(row('Big Handbook')).getByText('7/10 chunks indexed')).toBeInTheDocument();
  });

  it('[TC-FE-KB-018] failed documents show the parse error and offer Reprocess (file sources only)', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), [
      doc({ id: 'doc-f', title: 'Scanned PDF', status: 'failed', parseError: 'No extractable text (scanned image?)' }),
      doc({ id: 'doc-t', title: 'Pasted Text', sourceType: 'text', status: 'failed', parseError: 'Empty text' }),
    ]);
    let reprocessed = '';
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/:docId/reprocess`, ({ params }) => {
        reprocessed = String(params.docId);
        docStore = [doc({ id: 'doc-f', title: 'Scanned PDF', status: 'processing' }), docStore[1]];
        return ok(docStore[0]);
      })
    );
    const { user } = await renderDetail();
    expect(within(row('Scanned PDF')).getByText('No extractable text (scanned image?)')).toBeInTheDocument();
    expect(within(row('Pasted Text')).queryByRole('button', { name: 'Reprocess' })).not.toBeInTheDocument();
    await user.click(within(row('Scanned PDF')).getByRole('button', { name: 'Reprocess' }));
    await settle();
    expect(reprocessed).toBe('doc-f');
    expect(within(row('Scanned PDF')).getByText('Processing', { selector: '.badge' })).toBeInTheDocument();
  });

  it('[TC-FE-KB-019] upload restricts the picker to PDF/DOCX/TXT and posts multipart with the file and title', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), []);
    const appended = recordFormAppends();
    let contentType: string | null = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/upload`, ({ request }) => {
        contentType = request.headers.get('content-type');
        docStore = [doc({ title: 'Onboarding', status: 'processing', originalFileName: 'onboarding.txt' })];
        return ok(docStore[0], 201);
      })
    );
    const { user } = await renderDetail();
    expect(fileInput()).toHaveAttribute('accept', '.pdf,.docx,.txt');
    await user.type(screen.getByPlaceholderText('Title (optional)'), 'Onboarding');
    await user.upload(fileInput(), nodeFile('hello world', 'onboarding.txt', 'text/plain'));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await settle();
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(appended).toEqual([
      { field: 'file', value: 'onboarding.txt|text/plain|11' },
      { field: 'title', value: 'Onboarding' },
    ]);
    expect(within(row('Onboarding')).getByText('Processing', { selector: '.badge' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Title (optional)')).toHaveValue('');
  });

  it('[TC-FE-KB-020] Upload with no file selected sends no request', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), []);
    const cap = captureRequests();
    const { user } = await renderDetail();
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await settle();
    expect(cap.find('POST', '/documents/upload')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-KB-021] a server-side type/size rejection (e.g. 413/415) is shown as the upload error', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), []);
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/upload`, () =>
        fail(415, 'Unsupported file type. Upload a PDF, DOCX or TXT file up to 10 MB.')
      )
    );
    const { user } = await renderDetail();
    await user.upload(fileInput(), nodeFile('x', 'photo.txt', 'text/plain'));
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await settle();
    expect(screen.getByText('Unsupported file type. Upload a PDF, DOCX or TXT file up to 10 MB.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload' })).toBeEnabled();
  });

  it('[TC-FE-KB-022] text document: Save needs title and body; posts title/description/text and closes', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), []);
    let sent: unknown = null;
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/text`, async ({ request }) => {
        sent = await request.json();
        docStore = [doc({ title: 'Values', sourceType: 'text', status: 'ready' })];
        return ok(docStore[0], 201);
      })
    );
    const { user } = await renderDetail();
    await user.click(screen.getByRole('button', { name: 'Add Text Document' }));
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Title'), 'Values');
    expect(save).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Paste or type the text content...'), 'Ownership and candour.');
    expect(save).toBeEnabled();
    await user.click(save);
    await settle();
    expect(sent).toEqual({ title: 'Values', text: 'Ownership and candour.' });
    expect(screen.getByRole('button', { name: 'Add Text Document' })).toBeInTheDocument();
    expect(row('Values')).toBeInTheDocument();
  });

  it('[TC-FE-KB-023] View Parsed Text (ready docs only) opens a dialog with the extracted text; errors shown inside it', async () => {
    signInAs('RECRUITER');
    kbDetail(kb(), [doc(), doc({ id: 'doc-2', title: 'Still Parsing', status: 'processing' })]);
    server.use(
      http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/:docId/content`, () =>
        ok({ id: 'doc-1', rawText: 'Use idempotent PUTs.\nVersion every API.' })
      )
    );
    const { user } = await renderDetail();
    expect(within(row('Still Parsing')).queryByRole('button', { name: 'View Parsed Text' })).not.toBeInTheDocument();
    await user.click(within(row('API Guidelines')).getByRole('button', { name: 'View Parsed Text' }));
    await settle();
    expect(screen.getByRole('heading', { name: 'Parsed Content' })).toBeInTheDocument();
    expect(screen.getByText(/Use idempotent PUTs\./)).toBeInTheDocument();
    server.use(http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/:docId/content`, () => fail(403, 'Not allowed')));
    const heading = screen.getByRole('heading', { name: 'Parsed Content' });
    await user.click(within(heading.parentElement as HTMLElement).getByRole('button'));
    expect(screen.queryByRole('heading', { name: 'Parsed Content' })).not.toBeInTheDocument();
    await user.click(within(row('API Guidelines')).getByRole('button', { name: 'View Parsed Text' }));
    await settle();
    expect(screen.getByText('Not allowed')).toBeInTheDocument();
  });

  it('[TC-FE-KB-024] Index Document / Re-index label follows indexStatus and posts the index request', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), [doc(), doc({ id: 'doc-2', title: 'Indexed Doc', indexStatus: 'ready', chunkCount: 4, indexedChunkCount: 4 })]);
    let indexed = '';
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/:docId/index`, ({ params }) => {
        indexed = String(params.docId);
        return fail(502, 'Embedding provider unavailable');
      })
    );
    const { user } = await renderDetail();
    expect(within(row('Indexed Doc')).getByRole('button', { name: 'Re-index' })).toBeInTheDocument();
    await user.click(within(row('API Guidelines')).getByRole('button', { name: 'Index Document' }));
    await settle();
    expect(indexed).toBe('doc-1');
    expect(within(row('API Guidelines')).getByText('Embedding provider unavailable')).toBeInTheDocument();
  });

  it('[TC-FE-KB-025] archived knowledge base is read-only: no upload/text forms, no index/reprocess', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb({ status: 'archived' }), [doc()]);
    await renderDetail();
    expect(screen.getByText('This knowledge base is archived and read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Text Document' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Index Document' })).not.toBeInTheDocument();
    expect(within(row('API Guidelines')).getByRole('button', { name: 'View Parsed Text' })).toBeInTheDocument();
  });

  it('[TC-FE-KB-026] RECRUITER (view only) sees documents but no upload, text, index or archive controls', async () => {
    signInAs('RECRUITER');
    kbDetail(kb(), [doc()]);
    await renderDetail();
    expect(row('API Guidelines')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Index Document' })).not.toBeInTheDocument();
  });

  it('[TC-FE-KB-027] document archive requires confirmation and reloads the list', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), [doc()]);
    const confirm = answerConfirm(true);
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/:docId/archive`, () => {
        docStore = [doc({ status: 'archived' })];
        return ok(docStore[0]);
      })
    );
    const { user } = await renderDetail();
    await user.click(within(row('API Guidelines')).getByRole('button', { name: 'Archive' }));
    await settle();
    expect(confirm).toHaveBeenCalledWith('Archive this document? It will no longer be eligible for future knowledge features.');
    expect(within(row('API Guidelines')).getByText('Archived')).toBeInTheDocument();
    expect(within(row('API Guidelines')).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });

  it('[TC-FE-KB-028] Test Retrieval: Search disabled for blank query; results scoped to this KB with 3-decimal scores; empty result message', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), []);
    let sent: unknown = null;
    let results: OrganizationKnowledgeRetrievalResultItem[] = [
      { knowledgeBaseId: 'kb-1', documentId: 'doc-1', documentTitle: 'API Guidelines', chunkId: 'ch-1', chunkIndex: 2, text: 'Version every API.', score: 0.87654 },
    ];
    server.use(
      http.post(`${API}/organizations/:organizationId/knowledge-retrieval/search`, async ({ request }) => {
        sent = await request.json();
        return ok({ query: 'versioning', results });
      })
    );
    const { user } = await renderDetail();
    const search = screen.getByRole('button', { name: 'Search' });
    expect(search).toBeDisabled();
    await user.type(screen.getByPlaceholderText('Search this knowledge base...'), '  versioning  ');
    await user.click(search);
    await settle();
    expect(sent).toEqual({ query: 'versioning', knowledgeBaseIds: ['kb-1'] });
    expect(screen.getByText('score 0.877')).toBeInTheDocument();
    expect(screen.getByText(/chunk 2/)).toBeInTheDocument();
    results = [];
    await user.click(search);
    await settle();
    expect(screen.getByText('No matching indexed content found.')).toBeInTheDocument();
  });

  it('[TC-FE-KB-029] knowledge base load error (404) shows the message with Try Again', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(null, []);
    server.use(http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents`, () => fail(500, 'Documents unavailable')));
    await renderDetail();
    expect(screen.getByText('Knowledge base not found')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeInTheDocument();
  });

  it('[TC-FE-KB-031] ORG_MEMBER is refused on the detail page with no knowledge base request', async () => {
    signInAs('ORG_MEMBER');
    kbDetail(kb(), [doc()]);
    const cap = captureRequests();
    await renderDetail();
    expect(screen.getByText("You don't have access to this knowledge base.")).toBeInTheDocument();
    expect(cap.find('GET', '/knowledge-bases/kb-1')).toHaveLength(0);
    cap.stop();
  });

  it('[TC-FE-KB-032] documents list failure shows its own error and Try Again recovers', async () => {
    signInAs('COMPANY_OWNER');
    kbDetail(kb(), []);
    server.use(http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents`, () => fail(500, 'Documents unavailable')));
    const { user } = await renderDetail();
    expect(screen.getByText('Documents unavailable')).toBeInTheDocument();
    kbDetail(kb(), [doc()]);
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    await settle();
    expect(row('API Guidelines')).toBeInTheDocument();
  });
});

describe('QA-5 shared Modal adoption — parsed content viewer', () => {
  it('[TC-QA5A-SHELL-035] Parsed Content is now a named modal dialog with a labelled Close button (QA-BL-285); Escape returns focus to View Parsed Text', async () => {
    signInAs('RECRUITER');
    kbDetail(kb(), [doc()]);
    server.use(
      http.get(`${API}/organizations/:organizationId/knowledge-bases/:kbId/documents/:docId/content`, () =>
        ok({ id: 'doc-1', rawText: 'Use idempotent PUTs.' })
      )
    );
    const { user } = await renderDetail();
    const opener = within(row('API Guidelines')).getByRole('button', { name: 'View Parsed Text' });
    await user.click(opener);
    const dialog = await screen.findByRole('dialog', { name: 'Parsed Content' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus();
    expect(await within(dialog).findByText('Use idempotent PUTs.')).toBeInTheDocument();
    await user.tab();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await vi.waitFor(() => expect(opener).toHaveFocus());
  });
});
